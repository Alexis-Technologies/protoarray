// Reads a schema out of metaschema's snapshot (format 1: `schema.toSnapshot()`,
// `model.toJSON()`) into a plan, the tree of nodes both backends compile. The
// snapshot is plain JSON with a written contract, so protoarray needs nothing
// of metaschema to read it, and a snapshot may come from anywhere: a server,
// a file, a build step. It is read as untrusted input.
//
// The options that shape the wire rather than the data name their places by
// path, as the errors do: `address.city`, `orders[].sku` (an item), `scores{}`
// (a dictionary's value), `pair[1]` (a tuple's element), `''` the root.

const { SchemaDefinitionError, join, step } = require('./errors.js');
const { SCALARS, enumeration, flags, decimal, interned, deltas } = require('./types.js');

const FORMAT = 1;
// Deeper than any schema a person writes, shallow enough for the stack.
const DEPTH_LEVELS = 64;
const LAYOUTS = /^(rows|flat|columns)$/;
// The types whose wire is an integer, or can be checked to be one: they travel
// as differences with `delta`.
const INTEGERS = /^(integer|number|date)$/;
// A default is the decoded value itself, so only primitive-valued types have one.
const DEFAULTABLE = /^(string|number|integer|boolean|json|enum)$/;
// Integer-like: a key or a flag name JavaScript may order before the others.
const INTEGER_KEY = /^\d+$/;
// The options that name places by path: one that names no place is an error.
const PLACED = ['intern', 'delta', 'sparse', 'layout'];

// The types of metaschema that open a structure rather than name a scalar.
const FORMS = /^(enum|flags|array|set|map|object|tuple|schema|union)$/;

// Whether a default is a value of its slot's type: one that is not stays
// metaschema's, never decoded where the field is missing as a value the
// schema has no wire for.
const fits = (node, value) => {
  if (node.type === 'enum') return node.values.includes(value);
  if (node.type === 'json') return true;
  if (node.type === 'integer') return Number.isInteger(value);
  if (node.type === 'string') return typeof value === 'string';
  if (node.type === 'boolean') return typeof value === 'boolean';
  return typeof value === 'number';
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A function of the definition (a calculated field, a validate, a default
// factory) has no JSON form: the snapshot writes it as `{ $function: true }`.
const isFunction = (value) => isObject(value) && value.$function === true;

const isPrimitive = (value) => {
  const type = typeof value;
  return type === 'string' || type === 'boolean' || (type === 'number' && Number.isFinite(value));
};

const isSnapshot = (value) => {
  if (!isObject(value)) return false;
  return value.format === FORMAT && isObject(value.entities);
};

// A list of unique names or values, as enum and flags take them: values are
// strings or numbers (an enum's only), never `__proto__`.
const listOf = (values, hasNumbers) => {
  if (!Array.isArray(values) || values.length === 0) return null;
  const seen = new Set();
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const type = typeof value;
    const isNumber = hasNumbers && type === 'number' && Number.isFinite(value);
    if (type !== 'string' && !isNumber) return null;
    const key = `${value}`;
    if (value === '__proto__' || seen.has(key)) return null;
    seen.add(key);
  }
  return values.slice();
};

// Where the trailing run of optional fields starts: the only part a wire may
// leave off.
const tailOf = (fields) => {
  let tail = fields.length;
  while (tail > 0 && !fields[tail - 1].isRequired) tail--;
  return tail;
};

// The place a key holds under its parent, as the errors name it.
const at = (path, key) => join(path, step(key));

// Whether a reference travels as the record itself (true) or as its id: the
// call's mode, then the field's `embed`, then the store of the target's kind;
// undefined where none of them says.
const embeds = (references, source, target) => {
  if (references !== 'kind') return references === 'embed';
  if (typeof source.embed === 'boolean') return source.embed;
  if (isObject(target)) return target.store !== 'persistent';
  return undefined;
};

const isIntegral = (node) => {
  if (node.kind !== 'scalar') return false;
  return INTEGERS.test(node.type) || node.decimals !== undefined;
};

// `context`: `name` (of the schema, for errors), `entity` (the entity read),
// `snapshot`, `selfSlot`, `slotOf(name)` (the slot of another entity, built on
// demand), `references` ('kind', 'embed' or 'id'), `types` (custom type names
// to wire types) and the options by path: `internAll`, `intern`, `delta`,
// `sparse` (Sets of paths) and `layout` (a Map of path to layout).
// One reader of mutually recursive parts that share the context and the
// places marked so far.
// oxlint-disable-next-line max-lines-per-function
const readSnapshot = (context) => {
  const { snapshot } = context;
  const used = new Set();

  const error = (code, text, path) => {
    const message = path === '' ? text : `${text} at "${path}"`;
    return new SchemaDefinitionError(message, { code, schema: context.name, field: path });
  };
  const broken = (text, path) => error('ALX_ERR_INVALID_SNAPSHOT', text, path);
  const misplaced = (option, text, path) => {
    const where = path === '' ? '' : ` at "${path}"`;
    const message = `Option "${option}" ${text}${where}`;
    return new SchemaDefinitionError(message, {
      code: 'ALX_ERR_INVALID_OPTIONS',
      schema: context.name,
      field: path,
    });
  };

  // Whether an option names this place; the ones that name no place are
  // reported once the whole schema has been read.
  const isMarked = (option, path) => {
    if (!context[option].has(path)) return false;
    used.add(`${option}\u0000${path}`);
    return true;
  };

  // A string slot is interned on request, everywhere or at its path.
  const scalar = (type, path) => {
    const intern = isMarked('intern', path);
    if (type === 'string' && (intern || context.isInternAll)) return interned();
    if (intern) throw misplaced('intern', 'takes a string', path);
    return SCALARS[type]();
  };

  // The built-in type a custom one stands for: an alias (`{ money: { js:
  // 'number' } }`) down its chain, or the wire type the `types` option gives a
  // type with a check of its own.
  const baseOf = (name, path) => {
    const types = isObject(snapshot.types) ? snapshot.types : {};
    let current = name;
    for (let hops = 0; hops < DEPTH_LEVELS; hops++) {
      if (SCALARS[current] !== undefined || FORMS.test(current)) return current;
      const entry = Object.hasOwn(types, current) ? types[current] : undefined;
      if (!isObject(entry)) break;
      if (typeof entry.js === 'string') {
        current = entry.js;
        continue;
      }
      const wire = Object.hasOwn(context.types, current) ? context.types[current] : undefined;
      if (wire !== undefined) return wire;
      const text = `Type "${current}" checks values of its own: give it a wire type in "types"`;
      throw error('ALX_ERR_UNKNOWN_TYPE', text, path);
    }
    throw error('ALX_ERR_UNKNOWN_TYPE', `Unknown type "${name}"`, path);
  };

  // A reference by the name of an entity: the record itself or its id, as
  // metaschema's check reads it (`embeds` there).
  const reference = (source, path) => {
    const isMany = source.many !== undefined;
    const name = isMany ? source.many : source.one;
    if (typeof name !== 'string' || name === '') throw broken('A reference needs a name', path);
    const target = Object.hasOwn(snapshot.entities, name) ? snapshot.entities[name] : undefined;
    const embed = embeds(context.references, source, target);
    if (embed === undefined || (embed && !isObject(target))) {
      throw error('ALX_ERR_UNKNOWN_REFERENCE', `Unknown reference "${name}"`, path);
    }
    let node = null;
    if (!embed) node = scalar('string', isMany ? `${path}[]` : path);
    else {
      const slot = name === context.entity ? context.selfSlot : context.slotOf(name, path);
      node = { kind: 'ref', name, slot };
    }
    if (!isMany) return node;
    return { kind: 'array', item: node, isItemRequired: true, layout: 'rows' };
  };

  // The differences of a list or a column, on request. A lone number outside
  // a collection laid out in columns has no neighbours to differ from: the
  // option marks its form (and the id) as 1.x marked it, not its wire.
  const differences = (node, path) => {
    if (!isMarked('delta', path)) return node;
    if (node.kind === 'array' && node.container === undefined && isIntegral(node.item)) {
      return deltas(node.item, node.isItemRequired);
    }
    if (!isIntegral(node)) {
      const text = 'takes an integer, a number, a date or decimals, or a list of them';
      throw misplaced('delta', text, path);
    }
    node.delta = true;
    return node;
  };

  // A struct as a sparse record, a collection of records in a layout: both on
  // request, by path.
  const shaped = (node, path) => {
    let out = node;
    if (isMarked('sparse', path)) {
      if (out.kind !== 'struct') throw misplaced('sparse', 'takes a struct', path);
      out = { ...out, isSparse: true };
    }
    if (isMarked('layout', path)) {
      const layout = context.layout.get(path);
      if (layout === 'rows' && out.kind !== 'array') {
        throw misplaced('layout', '"rows" takes an array', path);
      }
      if (layout !== 'rows') {
        if (out.kind !== 'array' || out.item.kind !== 'struct' || out.item.isSparse) {
          throw misplaced('layout', `"${layout}" takes an array of records`, path);
        }
        out = { ...out, layout };
        // The backends lay out a root collection: one inside a record is
        // compiled as a root of its own and called through its slot. The slot
        // goes on a copy, so the plan of that root has none of its own.
        if (path !== '') out = { ...out, slot: context.nested(out) };
      }
    }
    return out;
  };

  // A field of the snapshot: `{ node, required, def, aliases? }`.
  const field = (source, path, depth) => {
    if (depth > DEPTH_LEVELS) throw broken('The schema is nested too deeply', path);
    if (!isObject(source) || typeof source.type !== 'string') {
      throw broken('A field needs a type', path);
    }
    const parsed = typeOf(source, path, depth);
    // Only a string slot takes the intern option (scalar() marks it there).
    if (context.intern.has(path) && !used.has(`intern\u0000${path}`)) {
      throw misplaced('intern', 'takes a string', path);
    }
    const node = differences(shaped(parsed, path), path);
    let isRequired = source.required !== false && source.nullable !== true;
    // A schema of one type held as a field keeps its own optionality: metaschema
    // checks null against it.
    const inner = source.schema;
    if (isObject(inner) && typeof inner.type === 'string') {
      if (inner.required === false || inner.nullable === true) isRequired = false;
    }
    if (node.isNullable === true) isRequired = false;
    let defaultValue = null;
    const value = source.default;
    // A default the wire has no use for (a factory, a Date, a bigint) stays
    // metaschema's to apply; -0 has no JSON form and would tell the backends
    // apart.
    const isScalarDefault = value !== undefined && node.kind === 'scalar' && isPrimitive(value);
    if (isScalarDefault && DEFAULTABLE.test(node.type) && fits(node, value)) {
      defaultValue = value === 0 ? 0 : value;
      isRequired = false;
    }
    const out = { node, isRequired, defaultValue };
    if (source.aliases !== undefined) out.aliases = aliasesOf(source.aliases, path);
    return out;
  };

  // The keys a field was known by in older versions, read by Schema.resolve
  // only: they never reach the wire or the fingerprint.
  const aliasesOf = (keys, path) => {
    const text = 'aliases is a list of unique keys';
    if (!Array.isArray(keys)) throw broken(text, path);
    const list = [];
    const seen = new Set();
    for (let i = 0; i < keys.length; i++) {
      // A hole reads as undefined: no key.
      const key = keys[i];
      const isValid =
        typeof key === 'string' && key !== '' && key !== '__proto__' && !seen.has(key);
      if (!isValid) throw broken(text, path);
      seen.add(key);
      list.push(key);
    }
    return list;
  };

  const typeOf = (source, path, depth) => {
    const { type } = source;
    if (source.one !== undefined || source.many !== undefined) return reference(source, path);
    const base = baseOf(type, path);
    if (base === 'enum') {
      const values = listOf(source.enum, true);
      if (values === null) {
        throw error('ALX_ERR_INVALID_ENUM', 'Expected unique strings or numbers', path);
      }
      return enumeration(values);
    }
    if (base === 'flags') {
      const names = listOf(source.flags, false);
      if (names === null) throw error('ALX_ERR_INVALID_FLAGS', 'Expected unique names', path);
      // The names are the keys of the decoded object, in their order.
      for (let i = 0; i < names.length; i++) {
        if (!INTEGER_KEY.test(names[i])) continue;
        const text = `Integer-like flag name "${names[i]}": JavaScript orders it first`;
        throw error('ALX_ERR_INTEGER_KEY', text, path);
      }
      return flags(names);
    }
    if (base === 'array' || base === 'set') {
      const item = field(source.value, `${path}[]`, depth + 1);
      const node = {
        kind: 'array',
        item: item.node,
        isItemRequired: item.isRequired,
        layout: 'rows',
      };
      if (base === 'set') node.container = 'set';
      return node;
    }
    if (base === 'map' || base === 'object') {
      const key = source.key;
      const valid = base === 'map' ? key === 'string' || key === 'number' : key === 'string';
      if (!valid) throw broken(`${base === 'map' ? 'A map' : 'An object'} needs a key type`, path);
      const value = field(source.value, `${path}{}`, depth + 1);
      const node = { kind: base === 'map' ? 'map' : 'dict', value: value.node };
      node.isValueRequired = value.isRequired;
      if (base === 'map') node.key = SCALARS[key]();
      return node;
    }
    if (base === 'tuple') return tuple(source.value, path, depth);
    if (base === 'schema') {
      const inner = source.schema;
      // A schema of one type held as a field is that type's snapshot; the
      // field around it says whether it is required.
      if (isObject(inner) && typeof inner.type === 'string') {
        if (depth > DEPTH_LEVELS) throw broken('The schema is nested too deeply', path);
        return typeOf(inner, path, depth + 1);
      }
      return struct(inner, path, depth + 1);
    }
    if (base === 'union') return union(source, path, depth);
    if (source.decimals !== undefined) {
      const places = source.decimals;
      if (base !== 'number' || !Number.isInteger(places) || places < 0 || places > 15) {
        throw broken('decimals is an integer from 0 to 15 on a number', path);
      }
      return decimal(places);
    }
    return scalar(base, path);
  };

  const tuple = (elements, path, depth) => {
    if (!Array.isArray(elements) || elements.length === 0) {
      throw broken('A tuple needs a list of elements', path);
    }
    // A hole in the list is an element without a type, not one left out.
    const items = [];
    for (let i = 0; i < elements.length; i++) {
      const parsed = field(elements[i], `${path}[${i}]`, depth + 1);
      items.push({
        node: parsed.node,
        isRequired: parsed.isRequired,
        defaultValue: parsed.defaultValue,
      });
    }
    return { kind: 'tuple', items };
  };

  const struct = (source, path, depth) => {
    if (!isObject(source)) throw broken('A struct needs its fields', path);
    const fields = [];
    const keys = [];
    const names = Object.keys(source);
    for (let i = 0; i < names.length; i++) {
      const key = names[i];
      const raw = source[key];
      // A calculated field and the struct's own functions have no position.
      if (isFunction(raw)) continue;
      const place = at(path, key);
      if (key === '__proto__') {
        throw error('ALX_ERR_RESERVED_KEY', 'Reserved key "__proto__"', place);
      }
      if (INTEGER_KEY.test(key)) {
        const text = `Integer-like key "${key}": JavaScript orders it first`;
        throw error('ALX_ERR_INTEGER_KEY', text, place);
      }
      if (key === '') throw error('ALX_ERR_INVALID_DEFINITION', 'Invalid key ""', place);
      const parsed = field(raw, place, depth);
      const entry = {
        key,
        index: fields.length,
        isRequired: parsed.isRequired,
        defaultValue: parsed.defaultValue,
        node: parsed.node,
      };
      if (parsed.aliases !== undefined) entry.aliases = parsed.aliases;
      fields.push(entry);
      keys.push(key);
    }
    if (fields.length === 0) {
      throw error('ALX_ERR_INVALID_DEFINITION', 'A struct needs fields', path);
    }
    return { kind: 'struct', fields, keys, isSparse: false, tail: tailOf(fields) };
  };

  // A discriminated union: every branch is a struct whose discriminator field
  // is a required enum without a default. The wire is `[tag, ...the other
  // fields of the branch]`, the tag being the index of the discriminator value
  // among the values of all branches.
  const union = (source, path, depth) => {
    const key = source.discriminator;
    if (typeof key !== 'string' || key === '') {
      throw error('ALX_ERR_INVALID_UNION', 'A union needs a discriminator', path);
    }
    if (!Array.isArray(source.union) || source.union.length === 0) {
      throw error('ALX_ERR_INVALID_UNION', 'A union needs at least one branch', path);
    }
    const values = [];
    const branches = [];
    for (let i = 0; i < source.union.length; i++) {
      const place = `${path}[${i}]`;
      const node = field(source.union[i], place, depth + 1).node;
      // The tag leads a branch's wire: a mask cannot.
      if (node.kind === 'struct' && node.isSparse) {
        throw misplaced('sparse', 'takes no branch of a union', place);
      }
      const index = node.kind === 'struct' && !node.isSparse ? node.keys.indexOf(key) : -1;
      const tag = index === -1 ? null : node.fields[index];
      // The tag always travels, so the discriminator is neither optional nor defaulted.
      if (
        tag === null ||
        tag.node.type !== 'enum' ||
        !tag.isRequired ||
        tag.defaultValue !== null
      ) {
        throw error(
          'ALX_ERR_INVALID_UNION',
          `A branch must be a struct with the required enum "${key}" without a default`,
          place,
        );
      }
      const first = values.length;
      const own = tag.node.values;
      // One by one: a long enum is more arguments than a call takes.
      for (let j = 0; j < own.length; j++) values.push(own[j]);
      const fields = [];
      const keys = [];
      for (let j = 0; j < node.fields.length; j++) {
        const item = node.fields[j];
        if (item === tag) continue;
        fields.push({ ...item, index: fields.length });
        keys.push(item.key);
      }
      const shape = { kind: 'struct', fields, keys, isSparse: false, tail: tailOf(fields) };
      shape.tag = { key, position: index, keys: node.keys, values };
      branches.push({ node: shape, first, count: own.length, source: node });
    }
    const unique = listOf(values, true);
    if (unique === null) {
      throw error('ALX_ERR_INVALID_UNION', 'The values of the discriminator must be unique', path);
    }
    return { kind: 'union', key, tag: enumeration(unique), values, branches };
  };

  // The caller has told a snapshot by isSnapshot.
  const entities = snapshot.entities;
  const entity = Object.hasOwn(entities, context.entity) ? entities[context.entity] : undefined;
  if (entity === undefined) throw broken(`The snapshot has no entity "${context.entity}"`, '');
  if (!isObject(entity)) throw broken(`The entity "${context.entity}" is not an object`, '');
  let node = null;
  if (entity.fields !== undefined) node = shaped(struct(entity.fields, '', 0), '');
  else {
    const root = field(entity.type, '', 0);
    node = root.node;
    // A root scalar keeps its own optionality; every other root is required.
    if (node.kind === 'scalar') node = { ...node, isRequired: root.isRequired };
  }
  for (let i = 0; i < PLACED.length; i++) {
    const option = PLACED[i];
    const paths = option === 'layout' ? context.layout.keys() : context[option];
    for (const path of paths) {
      if (!used.has(`${option}\u0000${path}`)) {
        throw misplaced(option, 'names no place of the schema', path);
      }
    }
  }
  return node;
};

// The options by path, from what a caller gives: a boolean for the root (or,
// for intern, every string), a list of paths, a layout for the root or a
// record of paths to layouts.
const placesOf = (settings) => {
  const sparse = new Set(settings.sparse === true ? [''] : settings.sparse || []);
  const layout = new Map();
  const given = settings.layout;
  if (typeof given === 'string') {
    if (given !== 'rows') layout.set('', given);
  } else {
    const paths = Object.keys(given);
    for (let i = 0; i < paths.length; i++) layout.set(paths[i], given[paths[i]]);
  }
  return {
    isInternAll: settings.intern === true,
    intern: new Set(Array.isArray(settings.intern) ? settings.intern : []),
    delta: new Set(settings.delta),
    sparse,
    layout,
  };
};

const isPaths = (value) => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    // A hole is skipped: it names no path.
    if (i in value && typeof value[i] !== 'string') return false;
  }
  return true;
};

const isLayouts = (value) => {
  if (typeof value === 'string') return LAYOUTS.test(value);
  if (!isObject(value)) return false;
  const paths = Object.keys(value);
  for (let i = 0; i < paths.length; i++) {
    const layout = value[paths[i]];
    if (typeof layout !== 'string' || !LAYOUTS.test(layout)) return false;
  }
  return true;
};

module.exports = { isObject, isSnapshot, readSnapshot, placesOf, isPaths, isLayouts };
