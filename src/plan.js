// The plan: the tree of nodes both backends compile, read out of a metaschema
// snapshot by snapshot.js. A plan is immutable and can be shared, which is how
// a collection in a layout of its own and the list of a schema's records call
// a compiled codec through a slot. Its canonical form and fingerprint are the
// schema's `toString()` and `id`.

/**
 * The nodes of a plan, as both backends read them.
 *
 * @typedef {object} ScalarNode A type from types.js.
 * @property {'scalar'} kind
 * @property {string} type The type name; `expected` and `code` name it in errors.
 * @property {((wire: unknown) => boolean) | null} check The wire check of an identity type
 *   (null for `json`); an enum keeps one for a union's tag.
 * @property {((value: unknown) => unknown) | null} pack Null for an identity type.
 * @property {((wire: unknown) => unknown) | null} unpack Total: a stray value stays as it is.
 * @property {(value: unknown) => unknown} [checkedPack] Converts a value that must be looked up
 *   or measured (an enum for a union's tag, the items of a list of differences), undefined for
 *   one of the wrong type.
 * @property {(wire: unknown) => unknown} [checkedUnpack] Checks and converts the wire in one
 *   call; every converted type has one.
 * @property {true} [isEncodeChecked] A list of differences: its values are checked on encode.
 * @property {true} [delta] A column of a `columns` collection written as differences; the name
 *   a standalone module of 2.x passes to `R.nested` too, so it keeps it.
 * @property {true} [isInterned] A string of the message's table (`intern`).
 * @property {boolean} [isRequired] Only on a root scalar.
 * @property {boolean} [isNullable] A slot that holds null as a value (json, null): never
 *   required.
 * @property {Node} [writer] On a node from Schema.resolve whose own form is not the writer's
 *   wire (a bridge, a value the reader drops, a collection of another optionality): the
 *   writer's node, which the binary wire reads by.
 *
 * @typedef {object} Field
 * @property {string} key
 * @property {number} index The position on the wire.
 * @property {boolean} isRequired
 * @property {string | number | boolean | null} def The default, a decoded value.
 * @property {Node} node
 * @property {string[]} [aliases] Keys the field had in older versions (Schema.resolve).
 *
 * @typedef {object} StructNode
 * @property {'struct'} kind
 * @property {Field[]} fields
 * @property {string[]} keys
 * @property {boolean} isSparse
 * @property {number} tail Where the trailing run of optional fields starts.
 * @property {{ key: string, position: number, keys: string[], values: unknown[] }} [tag] On a
 *   union's branch: the discriminator it carries as the leading tag.
 * @property {Slot} [slot] On a compiled schema reached from this plan: the codec to call.
 *
 * @typedef {object} UnionNode
 * @property {'union'} kind
 * @property {string} key The discriminator.
 * @property {ScalarNode} tag An enum over the values of every branch, in order.
 * @property {unknown[]} values
 * @property {{ node: StructNode, first: number, count: number, source: StructNode }[]} branches
 *
 * @typedef {object} ArrayNode An array, or a Set travelling as one (`container: 'set'`).
 * @property {'array'} kind
 * @property {Node} item
 * @property {boolean} isItemRequired
 * @property {string} layout
 * @property {'set'} [container]
 *
 * @typedef {object} MapNode A Map: `[k0, v0, k1, v1, …]` on the wire.
 * @property {'map'} kind
 * @property {ScalarNode} key A string or a number.
 * @property {Node} value
 * @property {boolean} isValueRequired
 *
 * @typedef {{ kind: 'dict', value: Node, isValueRequired: boolean }} DictNode An object used as
 *   a dictionary: its keys travel, as JSON keys.
 * @typedef {{ node: Node, isRequired: boolean, def: Field['def'] }} TupleItem
 * @typedef {{ kind: 'tuple', items: TupleItem[] }} TupleNode
 * @typedef {{ kind: 'ref', name: string, slot: Slot }} RefNode A reference to an entity.
 * @typedef {{ codec: { encode: Function, decode: Function }, schema: object, isInterned?: boolean }}
 *   Slot A compiled schema: its codec, the schema itself, and whether its payload carries a
 *   string table.
 * @typedef {ScalarNode | StructNode | UnionNode | ArrayNode | MapNode | DictNode | TupleNode
 *   | RefNode} Node
 */

const BRAND = Symbol.for('alexify.protoarray.brand');
const PLAN = Symbol.for('alexify.protoarray.plan');
const CODEC = Symbol.for('alexify.protoarray.codec');
// The error that made the automatic backend choice fall back to closures.
const FALLBACK = Symbol.for('alexify.protoarray.fallback');

// metaschema's brand: its Schema, Model and field types carry it. protoarray
// tells them by it, never by requiring metaschema.
const FOREIGN = Symbol.for('alexify.metaschema.brand');

// Whether a compiled schema's payload carries a string table, its own or one
// of a schema it calls: read by the plans that call it through a slot.
const INTERNED = Symbol('interned');

// A name or a value prints as itself unless it could be read as part of the
// form around it (its punctuation, a leading quote, nothing at all), and a
// string among enum values unless it reads as a number: then it prints as a
// JSON string. Two schemas that print the same are the same schema.
const UNSAFE = /[:,{}[\]()|?=@;*~<>]|^"|^$/;

// The list of a struct, a union and a tuple: entries that each hold a node.
const ENTRIES = { struct: 'fields', union: 'branches', tuple: 'items' };

// FNV-1a over UTF-16 code units, 32-bit by default: enough to tell schema
// versions apart in a handshake, and cheap enough to compute on every page
// load. Both widths hash a text a piece at a time, so the id of a signature
// is computed without joining it.
const OFFSET = 0x811c9dc5;

// The 64-bit width, for a registry of many schemas, where 32 bits collide, on
// two 32-bit halves `[highHalf, lowHalf]`: a BigInt a code unit is eight times slower,
// and a BigInt literal is syntax the core would ask of every bundler's
// target. The prime is 2^40 + 0x1b3, so the product of the hash and the prime
// is lowHalf·0x1b3 (in 16-bit parts, for the carry into the high half), plus
// highHalf·0x1b3 and lowHalf·2^8 into the high half, everything above 2^64 dropped.
const OFFSET64 = [0xcbf29ce4, 0x84222325];
const PRIME64_LOW = 0x1b3;

const isSchema = (value) => value !== null && typeof value === 'object' && value[BRAND] === true;

// A compiled schema in a slot: the codec it runs, the schema itself, whose
// plan Schema.resolve reads, and whether it holds interned strings.
const slotOf = (schema) => ({ codec: schema[CODEC], schema, isInterned: schema[INTERNED] });

const print = (text) => (UNSAFE.test(text) ? JSON.stringify(text) : text);
const enumValue = (item) => {
  const isNumeric = typeof item === 'string' && `${Number(item)}` === item;
  return isNumeric ? JSON.stringify(item) : print(`${item}`);
};

// The texts of a list's items in their order, between separators.
const joined = (list, format, separator) => {
  let out = '';
  for (let i = 0; i < list.length; i++) {
    if (i > 0) out += separator;
    out += format(list[i]);
  }
  return out;
};

const printField = (field) => {
  const defaultValue = field.defaultValue === null ? '' : `=${JSON.stringify(field.defaultValue)}`;
  return `${print(field.key)}:${field.isRequired ? '' : '?'}${canonical(field.node)}${defaultValue}`;
};

const printItem = (item) => {
  const defaultValue = item.defaultValue === null ? '' : `=${JSON.stringify(item.defaultValue)}`;
  return (item.isRequired ? '' : '?') + canonical(item.node) + defaultValue;
};

const printBranch = (branch) => canonical(branch.source);

// The canonical form names every position and type, so two definitions that
// put the same values in the same slots print the same and share a fingerprint.
const canonical = (node) => {
  // A plan from Schema.resolve prints as its writer: the wire it reads.
  if (node.text !== undefined) return node.text;
  if (node.kind === 'struct') {
    return `${node.isSparse ? 'sparse' : ''}{${joined(node.fields, printField, ',')}}`;
  }
  if (node.kind === 'array') {
    const layout = node.layout === 'rows' ? '' : node.layout;
    const container = node.container === undefined ? '' : node.container;
    return `${layout}${container}[${node.isItemRequired ? '' : '?'}${canonical(node.item)}]`;
  }
  if (node.kind === 'map' || node.kind === 'dict') {
    const value = `${node.isValueRequired ? '' : '?'}${canonical(node.value)}`;
    return node.kind === 'map' ? `map<${node.key.type},${value}>` : `object<${value}>`;
  }
  if (node.kind === 'tuple') return `(${joined(node.items, printItem, ',')})`;
  if (node.kind === 'ref') return `@${print(node.name)}`;
  if (node.kind === 'union') {
    return `union(${print(node.key)})[${joined(node.branches, printBranch, '|')}]`;
  }
  if (node.type === 'deltas') {
    return `~[${node.isItemRequired ? '' : '?'}${canonical(node.item)}]`;
  }
  const values = node.values || node.names;
  let type = values === undefined ? node.type : `${node.type}(${joined(values, enumValue, '|')})`;
  if (node.decimals !== undefined) type = `${type}(${node.decimals})`;
  // An interned string and a number written as differences have their own wire.
  if (node.isInterned === true) type = `${type}*`;
  if (node.delta === true) type = `${type}~`;
  // Only a root scalar carries its own optionality; a field's is on the field.
  return node.isRequired === false ? `?${type}` : type;
};

// The nodes a node that is no scalar holds, in their order: what every walk
// over a plan visits. What a slot calls is its schema's plan, which each walk
// treats in its own way. A union's branch a resolved reader dropped is null.
const children = (node) => {
  if (node.kind === 'array') return [node.item];
  const key = ENTRIES[node.kind];
  // A map or a dictionary.
  if (key === undefined) return [node.value];
  const entries = node[key];
  const out = [];
  for (let i = 0; i < entries.length; i++) out.push(entries[i].node);
  return out;
};

// The other entities a plan reaches by reference, by name, sorted: what its
// id is computed from with its canonical form. A reference prints as the
// entity's name, so without them two versions whose referenced entity changed
// would share an id. The schemas in `selves` (the schema itself, the record of
// its list) are not other entities. A chain of references is walked as a list
// of pending plans, not as a recursion.
const referenced = (plan, selves) => {
  const entities = new Map();
  const pending = [plan];
  const walk = (node) => {
    if (node === null || node.kind === 'scalar') return;
    if (node.kind === 'ref') {
      const { schema } = node.slot;
      // A recursion inside a resolved plan calls a codec with no schema of its own.
      if (schema === undefined || selves.includes(schema) || entities.has(node.name)) return;
      entities.set(node.name, schema);
      return void pending.push(schema[PLAN]);
    }
    const nodes = children(node);
    for (let i = 0; i < nodes.length; i++) walk(nodes[i]);
  };
  while (pending.length > 0) walk(pending.pop());
  const names = Array.from(entities.keys());
  names.sort();
  const out = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    out.push([name, entities.get(name)]);
  }
  return out;
};

// The canonical form, then `;Name=<canonical form>` for every other entity
// reached. A schema that references no other entity (its own name included)
// signs with its canonical form alone.
const signature = (text, entities) => {
  let out = text;
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    out += `;${print(entity[0])}=${entity[1]}`;
  }
  return out;
};

const hashed = (hash, text) => {
  let out = hash;
  for (let i = 0; i < text.length; i++) {
    out ^= text.charCodeAt(i);
    out = Math.imul(out, 0x01000193);
  }
  return out;
};

const hex = (hash) => (hash >>> 0).toString(16).padStart(8, '0');

const hashed64 = (hash, text) => {
  let highHalf = hash[0];
  let lowHalf = hash[1];
  for (let i = 0; i < text.length; i++) {
    lowHalf = (lowHalf ^ text.charCodeAt(i)) >>> 0;
    const lowBits = (lowHalf & 0xffff) * PRIME64_LOW;
    const highBits = (lowHalf >>> 16) * PRIME64_LOW;
    const lowSum = lowBits + (highBits & 0xffff) * 0x10000;
    const carry = (highBits >>> 16) + Math.floor(lowSum / 0x100000000);
    highHalf = (Math.imul(highHalf, PRIME64_LOW) + (lowHalf << 8) + carry) >>> 0;
    lowHalf = lowSum >>> 0;
  }
  return [highHalf, lowHalf];
};

const hex64 = (hash) => hex(hash[0]) + hex(hash[1]);

// A built-in hash, by the name the `fingerprint` option takes: its seed, its
// step over a piece of text and the hex digits of the result.
const HASHES = {
  __proto__: null,
  fnv1a32: { seed: OFFSET, step: hashed, digits: hex },
  fnv1a64: { seed: OFFSET64, step: hashed64, digits: hex64 },
};

// The built-in fingerprints, each a function of the whole text.
const FINGERPRINTS = Object.create(null);
const HASH_NAMES = Object.keys(HASHES);
for (let i = 0; i < HASH_NAMES.length; i++) {
  const name = HASH_NAMES[i];
  const { seed, step, digits } = HASHES[name];
  FINGERPRINTS[name] = (text) => digits(step(seed, text));
}

const fingerprint = FINGERPRINTS.fnv1a32;

// The id of a schema: its fingerprint function of the signature, or the
// built-in hash it names, which hashes the signature piece by piece.
const identify = (text, entities, hash) => {
  if (typeof hash === 'function') return hash(signature(text, entities));
  const { seed, step, digits } = HASHES[hash];
  let out = step(seed, text);
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    out = step(step(step(out, ';'), print(entity[0])), '=');
    out = step(out, `${entity[1]}`);
  }
  return digits(out);
};

// A slot of the json type, which takes anything, and of the null type, which
// takes only null: how a retired slot is kept.
const isJson = (node) => node.kind === 'scalar' && node.type === 'json';
const isNull = (node) => node.kind === 'scalar' && node.type === 'null';

// A schema from Schema.resolve (./resolve.js): its plan prints as its writer,
// and it is no version of its own.
const isResolved = (schema) => schema[PLAN].text !== undefined;

module.exports = {
  BRAND,
  PLAN,
  CODEC,
  FALLBACK,
  FOREIGN,
  INTERNED,
  isSchema,
  slotOf,
  canonical,
  children,
  referenced,
  signature,
  FINGERPRINTS,
  fingerprint,
  identify,
  isJson,
  isNull,
  isResolved,
};
