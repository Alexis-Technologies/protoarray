// Schemas by id, and the envelope that tells a receiver which version wrote a
// payload: `[id, payload]`. A registry that knows the writer's schema reads
// its payloads as any reader schema through Schema.resolve, and writes for a
// peer on an older version the same way.

const { Schema, SAME, SETTINGS } = require('./schema.js');
const { resolve } = require('./resolve.js');
const { SchemaDefinitionError, decodeError } = require('./errors.js');
const { isSchema, isResolved } = require('./plan.js');

const expect = (schema) => {
  if (!isSchema(schema)) {
    throw new SchemaDefinitionError('Schema instance expected', {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
    });
  }
  // A resolved schema has its writer's id: it would stand for its writer.
  if (isResolved(schema)) {
    const text = 'A resolved schema is no version of its own: give its writer or its reader';
    throw new SchemaDefinitionError(text, { code: 'ALX_ERR_SCHEMA_EXPECTED', schema: schema.name });
  }
  return schema;
};

const isEnvelope = (value) =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === 'string';

// Whether a schema is on the default hash, which a wider one remedies.
const isNarrow = (schema) => schema[SETTINGS].fingerprint === 'fnv1a32';

class SchemaRegistry {
  #byId = new Map();
  #byName = new Map();
  // Resolved schemas by writer id, then by reader.
  #resolved = new Map();

  constructor(schemas) {
    if (schemas === undefined || schemas === null) return;
    for (const schema of schemas) this.add(schema);
  }

  // Every entity of a metaschema Model or of its snapshot (Schema.fromModel).
  static from(source, options) {
    const schemas = Schema.fromModel(source, options);
    const registry = new SchemaRegistry();
    const names = Object.keys(schemas);
    for (let i = 0; i < names.length; i++) registry.add(schemas[names[i]]);
    return registry;
  }

  // Two schemas with one id must sign the same: a different one under a
  // known id means the fingerprint is too narrow for this registry.
  add(schema) {
    expect(schema);
    const { id } = schema;
    const known = this.#byId.get(id);
    if (known !== undefined && !known[SAME](schema)) {
      // The remedy is a wider hash where the default one collided; schemas
      // already on a wider or their own hash need another one.
      const remedy =
        isNarrow(known) && isNarrow(schema)
          ? "use a wider fingerprint ({ fingerprint: 'fnv1a64' })"
          : 'their fingerprint gives both one id, use a wider or another one';
      throw new SchemaDefinitionError(
        `Schemas "${known.name}" and "${schema.name}" share the id ${id}: ${remedy}`,
        { code: 'ALX_ERR_ID_COLLISION', schema: schema.name },
      );
    }
    if (known === undefined) this.#byId.set(id, schema);
    // The latest version added under a name is the one found by it.
    if (schema.name !== '') this.#byName.set(schema.name, schema);
    return this;
  }

  get(id) {
    return this.#byId.get(id);
  }

  has(id) {
    return this.#byId.has(id);
  }

  find(name) {
    return this.#byName.get(name);
  }

  get size() {
    return this.#byId.size;
  }

  [Symbol.iterator]() {
    return this.#byId.values();
  }

  // The schema that reads what the schema with this id wrote as `reader`
  // objects (the reader itself for its own version, else Schema.resolve), or
  // the error that says it cannot, null for an id the registry does not know.
  // Once per pair: a payload's id costs neither a comparison of signatures
  // nor another attempt at what failed.
  #pair(id, reader) {
    const writer = this.#byId.get(id);
    if (writer === undefined) return null;
    let byReader = this.#resolved.get(id);
    if (byReader === undefined) this.#resolved.set(id, (byReader = new WeakMap()));
    let entry = byReader.get(reader);
    if (entry === undefined) {
      try {
        const same = writer.id === reader.id && writer[SAME](reader);
        entry = same ? reader : resolve(writer, reader);
      } catch (error) {
        if (!(error instanceof SchemaDefinitionError)) throw error;
        entry = error;
      }
      byReader.set(reader, entry);
    }
    return entry;
  }

  resolve(id, reader) {
    expect(reader);
    const entry = this.#pair(id, reader);
    if (entry === null) throw decodeError('schema', '', '', { id, schema: reader.name });
    if (entry instanceof SchemaDefinitionError) throw entry;
    return entry;
  }

  // `as` writes for a peer that knows an older (or newer) id.
  encode(schema, value, options) {
    expect(schema);
    const as = options === undefined || options === null ? undefined : options.as;
    if (as === undefined || as === schema.id) return [schema.id, schema.encode(value)];
    if (!this.#byId.has(as)) {
      const text = `The registry has no schema of the id "${as}"`;
      throw new SchemaDefinitionError(text, {
        code: 'ALX_ERR_UNKNOWN_SCHEMA',
        schema: schema.name,
      });
    }
    return [as, this.resolve(as, schema).encode(value)];
  }

  // Without a reader the payload decodes as its writer wrote it. The id is
  // the payload's: one this reader cannot read is a DecodeError, whatever
  // keeps it from reading (the cause says).
  decode(envelope, reader, options) {
    if (!isEnvelope(envelope)) {
      throw decodeError('structure', '', 'envelope');
    }
    const id = envelope[0];
    const hasReader = reader !== undefined && reader !== null;
    if (hasReader) expect(reader);
    // An unknown id: undefined without a reader, null with one (see #pair).
    const schema = hasReader ? this.#pair(id, reader) : this.#byId.get(id);
    const failed = schema instanceof SchemaDefinitionError;
    if (schema === undefined || schema === null || failed) {
      const name = hasReader ? reader.name : '';
      const fields = failed ? { id, schema: name, cause: schema } : { id, schema: name };
      throw decodeError('schema', '', '', fields);
    }
    return schema.decode(envelope[1], options);
  }

  stringify(schema, value, options) {
    return JSON.stringify(this.encode(schema, value, options));
  }

  parse(text, reader, options) {
    let envelope = undefined;
    try {
      envelope = JSON.parse(text);
    } catch (error) {
      throw decodeError('json', '', '', { cause: error });
    }
    return this.decode(envelope, reader, options);
  }
}

module.exports = { SchemaRegistry };
