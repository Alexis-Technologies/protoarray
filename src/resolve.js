// Schema.resolve: reading what another version of a schema wrote, and writing
// for it. The writer's plan says where every value is on the wire, the
// reader's plan which key, type and default it has in the object. Resolving
// walks the two together into a third plan: the writer's positions under the
// reader's keys, which either backend compiles like any other plan, so the
// result is as fast as a schema of its own.
//
// A resolved struct keeps the writer's fields in wire order; each one has the
// reader's `key` (null for one the reader does not have, which decode skips
// and encode writes as null) and the reader's `isRequired` and `defaultValue` for
// decode. `order` is the reader's key order for the decoded object and
// `extras` the reader's fields the writer does not have, decoded as their
// default; a tuple's `isSkipped` items and `extras` play the part of a struct's
// skipped fields and extras. A resolved node whose own form is not the
// writer's wire (a bridge between two scalar types, a value the reader drops,
// a collection of another optionality) keeps the writer's node as `writer`:
// the text wire needs none of it, the binary wire (./binary.js), whose shape
// is the writer's, reads by it.
//
// The `@alexify/protoarray/resolve` subpath: kept out of the core, which does
// not need it; `register()` installs `Schema.resolve`.

const { SchemaDefinitionError, isOverflow, join, step } = require('./errors.js');
const { PLAN, canonical, isSchema, isJson, isNull, isResolved } = require('./plan.js');
const { bridge } = require('./types.js');
const { Schema, SETTINGS, SAME, INTERNAL, inherited, registrar } = require('./schema.js');

// What a slot falls back to when the writer's value has no reader value (an
// enum value the reader dropped): its default, null for an optional slot,
// undefined (an error) for a required one.
const fallbackOf = (isRequired, defaultValue) => {
  if (defaultValue !== null) return defaultValue;
  return isRequired ? undefined : null;
};

// A resolved node with the writer's node it reads the wire by (see above).
const over = (node, writer) => ({ ...node, writer });

// A schema reached through a slot (an entity, a nested layout) stands for
// its own plan, an alias for the plan of what it stands for.
const target = (node) => {
  let out = node;
  while (out.slot !== undefined) out = out.slot.schema[PLAN];
  return out;
};

// A root scalar compared as its type alone, without its optionality.
const typed = (node) => ({ ...node, isRequired: undefined });

const isStrings = (values) => {
  for (let i = 0; i < values.length; i++) if (typeof values[i] !== 'string') return false;
  return true;
};

// The first of the names that stands for a field of the writer no field of
// the reader took yet, or null.
const firstFree = (names, byKey, fields) => {
  for (let i = 0; i < names.length; i++) {
    const candidate = byKey.get(names[i]);
    if (candidate !== undefined && fields[candidate.index].key === null) return candidate;
  }
  return null;
};

// The writer's field a field of the reader reads: by its key, then the keys
// it had (`aliases` of the definition), then the `aliases` option.
const matchOf = (field, given, byKey, fields) => {
  const own = byKey.get(field.key);
  if (own !== undefined && fields[own.index].key === null) return own;
  const known = field.aliases === undefined ? null : firstFree(field.aliases, byKey, fields);
  if (known !== null || given === undefined) return known;
  return firstFree(given, byKey, fields);
};

// One walk: its helpers recurse into one another and share the pairs and codecs.
// oxlint-disable-next-line max-lines-per-function
const resolvePlan = (writerPlan, readerPlan, context) => {
  const error = (text, path) => {
    const message = path === '' ? text : `${text} at "${path}"`;
    return new SchemaDefinitionError(message, {
      code: 'ALX_ERR_INCOMPATIBLE',
      schema: context.name,
      field: path,
    });
  };

  // The reader paths of the `aliases` option a field of the reader was met at.
  const named = new Set();

  // Every pair of schemas met at a schema boundary (an embedded schema, a
  // reference, the roots) resolves once: a pair met again while it is being
  // resolved is a recursion, and calls a codec compiled for it.
  const pairs = new Map();
  const compiled = [];

  const scalar = (writer, reader, path, fallback) => {
    const from = canonical(writer);
    const to = canonical(reader);
    if (from === to) return reader;
    // The same type on another wire (an interned string, a number written as
    // differences): the writer's node reads its own wire.
    if (from.replace(/[*~]$/, '') === to.replace(/[*~]$/, '')) return writer;
    // Widening that needs no conversion: what the writer's node decodes to is
    // a value of the reader's type.
    const isInteger =
      writer.type === 'integer' || (writer.type === 'number' && writer.decimals === 0);
    if (reader.type === 'number' && (isInteger || writer.type === 'number')) {
      if (reader.decimals === undefined || isInteger) return writer;
      if (writer.decimals !== undefined && writer.decimals <= reader.decimals) return writer;
    }
    if (writer.type === 'integer' && reader.type === 'bigint') return over(bridge.bigint(), writer);
    if (writer.type === 'enum' && reader.type === 'enum') {
      return over(bridge.enumeration(writer, reader, fallback), writer);
    }
    if (writer.type === 'enum' && reader.type === 'string') {
      if (isStrings(writer.values)) {
        return over(bridge.enumeration(writer, reader, fallback), writer);
      }
    }
    if (writer.type === 'string' && reader.type === 'enum') {
      return over(bridge.choice(reader, fallback), writer);
    }
    if (writer.type === 'flags' && reader.type === 'flags') {
      return over(bridge.flags(writer, reader), writer);
    }
    throw error(`Cannot read ${from} as ${to}`, path);
  };

  // One slot of a struct, a collection or a tuple, with the reader's
  // optionality and default.
  const slot = (writerNode, readerNode, path, isRequired, defaultValue) => {
    const writer = target(writerNode);
    const reader = target(readerNode);
    // A json slot takes whatever the writer's node decodes to.
    if (isJson(reader)) return writerNode;
    if (isNull(writer)) {
      if (isRequired && defaultValue === null) {
        throw error('The writer always sends null where the reader requires a value', path);
      }
      return writer;
    }
    if (isNull(reader)) return over(bridge.ignore(), writerNode);
    // A list written as differences reads as a plain one, and a plain one as
    // a list the reader writes as differences.
    if (
      canonical(writer) === `~${canonical(reader)}` ||
      `~${canonical(writer)}` === canonical(reader)
    ) {
      return writer;
    }
    if (writer.kind === 'scalar' && reader.kind === 'scalar') {
      return scalar(writer, reader, path, fallbackOf(isRequired, defaultValue));
    }
    return resolve(writerNode, readerNode, path);
  };

  // A schema boundary or the roots: resolved once per pair. A collection
  // layout other than rows only exists at a root, so one met inside a record
  // gets a codec of its own, as an embedded schema has.
  const resolve = (writerNode, readerNode, path) => {
    const isBoundary =
      writerNode.slot !== undefined || readerNode.slot !== undefined || path === '';
    if (!isBoundary) return shape(writerNode, readerNode, path);
    const writer = target(writerNode);
    const reader = target(readerNode);
    if (!pairs.has(writer)) pairs.set(writer, new Map());
    const byReader = pairs.get(writer);
    const known = byReader.get(reader);
    if (known !== undefined) {
      if (known.node !== null) return known.node;
      if (known.slot === null) known.slot = { codec: null };
      return { kind: 'ref', name: context.name, slot: known.slot };
    }
    const entry = { node: null, slot: null, plan: null };
    byReader.set(reader, entry);
    entry.plan = shape(writer, reader, path);
    const isLayout = entry.plan.kind === 'array' && entry.plan.layout !== 'rows';
    if (isLayout && path !== '' && entry.slot === null) entry.slot = { codec: null };
    entry.node = entry.slot === null ? entry.plan : { ...entry.plan, slot: entry.slot };
    if (entry.slot !== null) compiled.push(entry);
    return entry.node;
  };

  const shape = (writer, reader, path) => {
    if (writer.kind !== reader.kind) {
      throw error(`Cannot read ${canonical(writer)} as ${canonical(reader)}`, path);
    }
    if (writer.kind === 'struct') return struct(writer, reader, path);
    if (writer.kind === 'union') return union(writer, reader, path);
    if (writer.kind === 'tuple') return tuple(writer, reader, path);
    const item = writer.kind === 'array' ? 'item' : 'value';
    const requiredKey = writer.kind === 'array' ? 'isItemRequired' : 'isValueRequired';
    if (writer.kind === 'map' && canonical(writer.key) !== canonical(reader.key)) {
      throw error(`Cannot read ${canonical(writer)} as ${canonical(reader)}`, path);
    }
    const at = writer.kind === 'array' ? `${path}[]` : `${path}{}`;
    const node = {
      ...reader,
      [item]: slot(writer[item], reader[item], at, reader[requiredKey], null),
      writer,
    };
    if (writer.kind === 'array') node.layout = writer.layout;
    return node;
  };

  const struct = (writer, reader, path) => {
    const byKey = new Map();
    const fields = [];
    for (let i = 0; i < writer.fields.length; i++) {
      const field = writer.fields[i];
      byKey.set(field.key, field);
      fields.push({
        key: null,
        wire: field.key,
        index: field.index,
        isRequired: false,
        defaultValue: null,
        node: field.node,
      });
    }
    const extras = [];
    for (let i = 0; i < reader.fields.length; i++) {
      const field = reader.fields[i];
      const at = join(path, step(field.key));
      const given = context.aliases[at];
      if (given !== undefined) named.add(at);
      const match = matchOf(field, given, byKey, fields);
      if (match === null) {
        if (field.isRequired) {
          throw error(`Field "${field.key}" is required and the writer does not have it`, at);
        }
        extras.push({ key: field.key, defaultValue: field.defaultValue });
        continue;
      }
      const resolved = fields[match.index];
      resolved.key = field.key;
      resolved.isRequired = field.isRequired;
      resolved.defaultValue = field.defaultValue;
      resolved.node = slot(match.node, field.node, at, field.isRequired, field.defaultValue);
    }
    const keys = reader.keys.slice();
    return {
      kind: 'struct',
      fields,
      keys,
      order: keys,
      extras,
      isSparse: writer.isSparse,
      tail: writer.tail,
    };
  };

  // Branches pair up by their discriminator values: the values of a writer
  // branch the reader has are in one reader branch, and the ones it dropped
  // are errors on decode, as is a writer branch the reader has no values of.
  // A branch split between two reader branches cannot be read.
  const union = (writer, readNode, path) => {
    if (writer.key !== readNode.key) {
      throw error(`Cannot read a union on "${writer.key}" as one on "${readNode.key}"`, path);
    }
    const tags = new Map();
    const owners = [];
    for (let i = 0; i < readNode.values.length; i++) tags.set(readNode.values[i], i);
    for (let b = 0; b < readNode.branches.length; b++) {
      for (let i = 0; i < readNode.branches[b].count; i++) owners.push(b);
    }
    const branches = [];
    for (let i = 0; i < writer.branches.length; i++) {
      const branch = writer.branches[i];
      // The reader branch of each value of the writer branch (-1: dropped),
      // the first one there is, and whether the values are split or dropped.
      const at = [];
      let index = -1;
      let isSplit = false;
      let isDropped = false;
      for (let k = 0; k < branch.count; k++) {
        const value = writer.values[branch.first + k];
        const b = tags.has(value) ? owners[tags.get(value)] : -1;
        at.push(b);
        if (b === -1) isDropped = true;
        else if (index === -1) index = b;
        else if (b !== index) isSplit = true;
      }
      if (index === -1) {
        branches.push({ ...branch, node: null });
        continue;
      }
      if (isSplit) {
        const values = writer.values.slice(branch.first, branch.first + branch.count);
        throw error(`The values ${values.join(', ')} are split between branches`, path);
      }
      const reader = readNode.branches[index].node;
      const node = struct(branch.node, reader, `${path}[${index}]`);
      node.tag = { ...reader.tag, values: writer.values };
      if (!isDropped) branches.push({ ...branch, node });
      else {
        // One entry a value: the ones the reader dropped have no branch.
        for (let k = 0; k < at.length; k++) {
          branches.push({
            ...branch,
            first: branch.first + k,
            count: 1,
            node: at[k] === -1 ? null : node,
          });
        }
      }
    }
    return { kind: 'union', key: writer.key, tag: writer.tag, values: writer.values, branches };
  };

  const tuple = (writer, reader, path) => {
    const items = [];
    for (let i = 0; i < writer.items.length; i++) {
      const item = writer.items[i];
      const other = reader.items[i];
      if (other === undefined) {
        items.push({ node: item.node, isRequired: false, defaultValue: null, isSkipped: true });
        continue;
      }
      const at = `${path}[${i}]`;
      const node = slot(item.node, other.node, at, other.isRequired, other.defaultValue);
      items.push({ node, isRequired: other.isRequired, defaultValue: other.defaultValue });
    }
    const extras = [];
    for (let i = writer.items.length; i < reader.items.length; i++) {
      const item = reader.items[i];
      if (item.isRequired && item.defaultValue === null) {
        throw error('A required element the writer does not have', `${path}[${i}]`);
      }
      extras.push({ defaultValue: item.defaultValue });
    }
    return { kind: 'tuple', items, extras };
  };

  // A root scalar keeps the reader's optionality, which is no part of the
  // type the two compare.
  const root = () => {
    if (writerPlan.kind === 'scalar' && readerPlan.kind === 'scalar') {
      const node = slot(typed(writerPlan), typed(readerPlan), '', readerPlan.isRequired, null);
      return { ...node, isRequired: readerPlan.isRequired };
    }
    return isJson(readerPlan) ? target(writerPlan) : resolve(writerPlan, readerPlan, '');
  };
  const plan = root();
  // A path no field of the reader is at would lose a value without a word.
  const paths = Object.keys(context.aliases);
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    if (named.has(path)) continue;
    const text = `Option "aliases" names no field of the reader at "${path}"`;
    throw new SchemaDefinitionError(text, {
      code: 'ALX_ERR_INVALID_OPTIONS',
      schema: context.name,
      field: path,
    });
  }
  return { plan, compiled };
};

// Keys of the writer, as the `aliases` option lists them: non-empty strings.
// A hole in a list written by hand names no key, and is passed over.
const isKeys = (list) => {
  if (!Array.isArray(list)) return false;
  for (let i = 0; i < list.length; i++) {
    if (!(i in list)) continue;
    if (typeof list[i] !== 'string' || list[i] === '') return false;
  }
  return true;
};

// The `aliases` option: reader paths, as the errors spell them
// (`address.city`, `orders[].sku`), to the writer's keys.
const readAliases = (options, name) => {
  const invalid = (text) => {
    const fields = { code: 'ALX_ERR_INVALID_OPTIONS', schema: name };
    return new SchemaDefinitionError(text, fields);
  };
  const aliases = Object.create(null);
  if (options === undefined || options === null) return aliases;
  if (typeof options !== 'object') throw invalid('Invalid options: expected an object');
  const keys = Object.keys(options);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] !== 'aliases') throw invalid(`Invalid option "${keys[i]}"`);
  }
  const source = options.aliases;
  if (source === undefined) return aliases;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw invalid('Invalid option "aliases"');
  }
  const paths = Object.keys(source);
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    const value = source[path];
    const list = typeof value === 'string' ? [value] : value;
    if (!isKeys(list)) throw invalid(`Invalid aliases for "${path}"`);
    aliases[path] = list;
  }
  return aliases;
};

// What `writer` wrote, read as `reader` objects, and `reader` objects written
// as `writer` writes them: the writer's wire and id under the reader's keys,
// types and defaults, matched by key, by the reader's aliases or by the
// `aliases` option. Compiled like any schema.
const resolve = (writer, reader, options) => {
  if (!isSchema(writer) || !isSchema(reader)) {
    throw new SchemaDefinitionError('Schema instance expected', {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
    });
  }
  // A resolved schema reads one version as another: it is no version itself.
  if (isResolved(writer) || isResolved(reader)) {
    const text = 'A resolved schema is no version to resolve: give its writer or its reader';
    throw new SchemaDefinitionError(text, { code: 'ALX_ERR_SCHEMA_EXPECTED' });
  }
  const aliases = readAliases(options, reader.name);
  // The same version, the entities it references included: nothing to bridge.
  if (writer[SAME](reader)) return reader;
  const text = writer.toString();
  const context = { name: reader.name, aliases };
  try {
    const { plan, compiled } = resolvePlan(writer[PLAN], reader[PLAN], context);
    return new Schema(reader.name, null, {
      ...inherited(reader[SETTINGS]),
      fingerprint: writer[SETTINGS].fingerprint,
      [INTERNAL]: { plan, compiled, text, writer, id: writer.id },
    });
  } catch (error) {
    // Two versions are walked together, a chain of references included: one
    // too long for the stack cannot be resolved, which is no RangeError.
    if (!isOverflow(error)) throw error;
    const message = 'The schemas are nested too deeply to resolve';
    throw new SchemaDefinitionError(message, {
      code: 'ALX_ERR_INCOMPATIBLE',
      schema: reader.name,
      cause: error,
    });
  }
};

// Installs `Schema.resolve`, non-enumerable, once.
const register = registrar(Schema, { resolve });

module.exports = { resolve, register };
