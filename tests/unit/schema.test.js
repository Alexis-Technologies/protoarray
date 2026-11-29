const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema, SchemaDefinitionError } = require('../../index.js');
const { BACKENDS } = require('../support/backends.js');
const { ms, define, model } = require('../support/schema.js');

const CODEC = Symbol.for('alexify.protoarray.codec');
const PLAN = Symbol.for('alexify.protoarray.plan');
const BRAND = Symbol.for('alexify.metaschema.brand');

// A snapshot of one struct entity `T`, written by hand: what metaschema
// itself would never write, as protoarray may be handed it.
const snapshotOf = (fields, types = {}) => ({
  format: 1,
  root: 'T',
  types,
  entities: { T: { kind: 'struct', store: 'memory', fields } },
});

// A field of a snapshot.
const field = (type, more) => ({ type, required: true, ...more });
const struct = (fields, more) => field('schema', { schema: fields, ...more });

// protoarray's own SchemaDefinitionError, not metaschema's.
const invalid = (build, expected) => {
  assert.throws(build, (error) => {
    assert.ok(error instanceof SchemaDefinitionError, error.message);
    assert.ok(error instanceof TypeError);
    assert.equal(error.name, 'SchemaDefinitionError');
    assert.equal(error.code, expected.code);
    for (const key of ['field', 'message', 'schema']) {
      if (expected[key] !== undefined) assert.equal(error[key], expected[key], key);
    }
    return true;
  });
};

// A snapshot of `T` with these fields, refused.
const refused = (fields, expected, options, types) =>
  invalid(() => new Schema(snapshotOf(fields, types), options), { schema: 'T', ...expected });

describe('Schema', () => {
  it('should resolve every spelling of a field to a position', () => {
    const schema = define({
      a: 'string',
      'b?': 'number',
      c: '?boolean',
      d: { type: 'string', required: false },
      e: { array: 'string', required: false },
      f: { enum: ['x'] },
      g: ['number', { named: 'string' }],
      h: { i: 'string' },
      j: 'json',
      k: { type: 'enum', enum: ['y'], default: 'y' },
      l: { flags: ['z'] },
    });
    assert.deepEqual(
      schema.keys,
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].filter((key) => key !== 'i'),
    );
    assert.equal(
      schema.toString(),
      '{a:string,b:?number,c:?boolean,d:?string,e:?[string],f:enum(x),g:(number,string),h:{i:string},j:?json,k:?enum(y)="y",l:flags(z)}',
    );
  });

  it("should read metaschema's spellings of collections and tuple elements", () => {
    const schema = define({
      a: { type: 'schema', schema: { x: 'string' } },
      b: { set: 'number', required: false },
      c: { type: 'object', key: 'string', value: '?number' },
      d: { map: { number: 'string' } },
      // An element spelled like a collection is that collection.
      e: [{ array: 'number' }, { 'set?': 'string' }, { 'n?': 'integer' }],
    });
    assert.equal(
      schema.toString(),
      '{a:{x:string},b:?set[number],c:object<?number>,d:map<number,string>,' +
        'e:([number],?set[string],?integer)}',
    );
    // A field that holds null as a value is never required; nullable is optional.
    assert.equal(
      define({ n: 'null', j: 'json', s: { type: 'string', nullable: true } }).toString(),
      '{n:?null,j:?json,s:?string}',
    );
  });

  it('should read a snapshot from a metaschema Schema, a Model, a schema or as it is', () => {
    const source = ms.Schema.from({ a: 'number' });
    const fromSource = Schema.from(source);
    assert.equal(fromSource.source, source);
    assert.equal(fromSource.name, '');
    assert.equal(new Schema('X', source).name, 'X');
    assert.equal(fromSource.toString(), '{a:number}');
    // A Model has no root: the entity is named.
    const entities = new Map([
      ['A', { Struct: {}, m: 'string', b: 'B' }],
      ['B', { Struct: {}, n: 'number' }],
    ]);
    const Model = new ms.Model({}, entities);
    const A = Schema.from(Model, { entity: 'A' });
    assert.equal(A.name, 'A');
    assert.equal(A.source, null);
    assert.equal(A.toString(), '{m:string,b:@B}');
    invalid(() => Schema.from(Model), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Name the entity to build: { entity }',
    });
    invalid(() => Schema.from(Model.toJSON()), { code: 'ALX_ERR_INVALID_OPTIONS' });
    // A schema built again: its own entity, or another one of its snapshot.
    assert.equal(Schema.from(A).toString(), '{m:string,b:@B}');
    assert.equal(Schema.from(A, { entity: 'B' }).toString(), '{n:number}');
    assert.equal(Schema.from(A, { entity: 'B' }).name, 'B');
    // A snapshot, from its JSON text too.
    const text = JSON.stringify(Model.toJSON());
    assert.equal(new Schema(JSON.parse(text), { entity: 'B' }).toString(), '{n:number}');
    // A metaschema-like function with a Schema is metaschema too.
    const injected = (definition) => definition;
    injected.Schema = ms.Schema;
    assert.equal(Schema.from({ a: 'string' }, { metaschema: injected }).toString(), '{a:string}');
  });

  it('should refuse what is not a schema to read', () => {
    const expected = {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
      message:
        'A metaschema Schema or Model, a snapshot, or a definition with { metaschema } expected',
    };
    for (const source of [
      { a: 'number' },
      null,
      undefined,
      1,
      'string',
      { format: 2, entities: {} },
    ]) {
      invalid(() => Schema.from(source), expected);
    }
    invalid(() => new Schema('T', { a: 'number' }), { ...expected, schema: 'T' });
    // The list of a schema has no snapshot: it is built at runtime.
    invalid(() => Schema.from(define({ a: 'number' }).list), expected);
    for (const source of [{ a: 'number' }, null, { format: 2, entities: {} }]) {
      invalid(() => Schema.fromModel(source), {
        code: 'ALX_ERR_SCHEMA_EXPECTED',
        message: 'A metaschema Model or a snapshot expected',
      });
    }
    // The brand without the method that writes the snapshot.
    invalid(() => Schema.from({ [BRAND]: 'Schema' }), {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
      message: 'A metaschema Schema with toSnapshot() expected',
    });
    invalid(() => Schema.fromModel({ [BRAND]: 'Model' }), {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
      message: 'A metaschema Model with toJSON() expected',
    });
    // A method that writes no snapshot.
    for (const written of [null, {}, 5]) {
      invalid(() => Schema.from({ [BRAND]: 'Schema', toSnapshot: () => written }), {
        code: 'ALX_ERR_INVALID_SNAPSHOT',
        schema: '',
      });
    }
    invalid(() => new Schema('X', { [BRAND]: 'Schema', toSnapshot: () => ({ root: 'T' }) }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      schema: 'X',
    });
    const rootless = { format: 1, entities: { A: { fields: { a: field('number') } } } };
    invalid(() => Schema.from({ [BRAND]: 'Schema', toSnapshot: () => rootless }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: 'The snapshot has no root',
    });
  });

  it('should take a metaschema Schema as its own entity', () => {
    const entities = new Map([
      ['Address', { Struct: {}, city: 'string' }],
      ['User', { Struct: {}, name: 'string', home: 'Address' }],
    ]);
    const User = new ms.Model({}, entities).entities.get('User');
    const schema = Schema.from(User, { entity: 'User' });
    assert.equal(schema.source, User);
    invalid(() => Schema.from(User, { entity: 'Address' }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'A metaschema Schema builds its own entity "User", not "Address"',
    });
    invalid(() => Schema.from({ a: 'number' }, { metaschema: ms, entity: 'B' }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
    });
    // Built again, another entity of its snapshot has no metaschema Schema: the
    // one it was read from checks other values.
    assert.equal(Schema.from(schema).source, User);
    assert.equal(Schema.from(schema, { entity: 'User', sparse: true }).source, User);
    const address = Schema.from(schema, { entity: 'Address' });
    assert.equal(address.toString(), '{city:string}');
    assert.equal(address.source, null);
  });

  it('should refuse a snapshot of another format or without the entity', () => {
    const format = 'A snapshot of format 1 with entities is expected';
    // A metaschema that writes another format.
    const newer = { [BRAND]: 'Schema', toSnapshot: () => ({ format: 2, root: 'T' }) };
    invalid(() => Schema.from(newer), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: format,
      schema: 'T',
      field: '',
    });
    const model2 = { [BRAND]: 'Model', toJSON: () => ({ format: 2, entities: { A: {} } }) };
    invalid(() => Schema.from(model2, { entity: 'A' }), { code: 'ALX_ERR_INVALID_SNAPSHOT' });
    invalid(() => Schema.fromModel(model2), { code: 'ALX_ERR_INVALID_SNAPSHOT', message: format });
    invalid(() => new Schema(snapshotOf({ a: field('string') }), { entity: 'Missing' }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: 'The snapshot has no entity "Missing"',
      schema: 'Missing',
    });
    invalid(() => new Schema({ format: 1, root: 'T', entities: { T: 5 } }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: 'The entity "T" is not an object',
    });
    // An inherited member is not an entity.
    invalid(() => new Schema({ format: 1, root: 'toString', entities: {} }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: 'The snapshot has no entity "toString"',
    });
  });

  it('should name the field of a broken snapshot', () => {
    const code = 'ALX_ERR_INVALID_SNAPSHOT';
    refused(
      { a: { required: true } },
      { code, field: 'a', message: 'A field needs a type at "a"' },
    );
    refused({ a: 'string' }, { code, field: 'a' });
    refused({ a: struct({ b: field(1) }) }, { code, field: 'a.b' });
    refused(
      { a: field('array') },
      { code, field: 'a[]', message: 'A field needs a type at "a[]"' },
    );
    refused({ s: struct(null) }, { code, field: 's', message: 'A struct needs its fields at "s"' });
    invalid(
      () => new Schema({ format: 1, root: 'T', entities: { T: { kind: 'struct', fields: 5 } } }),
      { code, field: '', message: 'A struct needs its fields' },
    );
    for (const reference of [{ one: '' }, { one: 5 }, { many: null }]) {
      refused(
        { r: field('X', reference) },
        { code, field: 'r', message: 'A reference needs a name at "r"' },
      );
    }
    // The keys a field had in older versions are read, and never reach the wire.
    const renamed = define({ n: { type: 'string', aliases: ['old', 'older'] } });
    assert.equal(renamed.toString(), define({ n: 'string' }).toString());
    for (const aliases of ['old', [1], [''], ['a', 'a'], ['__proto__']]) {
      refused(
        { n: field('string', { aliases }) },
        { code, field: 'n', message: 'aliases is a list of unique keys at "n"' },
      );
    }
    const decimals = 'decimals is an integer from 0 to 15 on a number at "n"';
    for (const n of [-1, 16, 1.5, '2', null]) {
      refused({ n: field('number', { decimals: n }) }, { code, field: 'n', message: decimals });
    }
    refused({ n: field('string', { decimals: 2 }) }, { code, message: decimals });
    refused({ n: field('bigint', { decimals: 2 }) }, { code, message: decimals });
    refused(
      { m: field('map', { key: 'boolean', value: field('number') }) },
      { code, field: 'm', message: 'A map needs a key type at "m"' },
    );
    refused({ m: field('map', { value: field('number') }) }, { code, field: 'm' });
    refused(
      { o: field('object', { key: 'number', value: field('number') }) },
      { code, field: 'o', message: 'An object needs a key type at "o"' },
    );
    refused({ m: field('map', { key: 'string' }) }, { code, field: 'm{}' });
    refused({ t: field('tuple', { value: 'number' }) }, { code, field: 't' });
    refused(
      { t: field('tuple', { value: [field('number'), { type: 1 }] }) },
      { code, field: 't[1]' },
    );
    // metaschema writes an empty tuple; protoarray has no wire for it.
    invalid(() => define({ pair: [] }), {
      code,
      field: 'pair',
      message: 'A tuple needs a list of elements at "pair"',
    });
  });

  it('should refuse a snapshot nested too deeply', () => {
    const message = (path) => `The schema is nested too deeply at "${path}"`;
    // Records in records.
    let fields = { a: field('string') };
    for (let i = 0; i < 70; i++) fields = { a: struct(fields) };
    const deep = Array.from({ length: 66 }, () => 'a').join('.');
    refused(fields, { code: 'ALX_ERR_INVALID_SNAPSHOT', field: deep, message: message(deep) });
    // Lists of lists.
    let list = field('string');
    for (let i = 0; i < 70; i++) list = field('array', { value: list });
    const items = `l${'[]'.repeat(65)}`;
    refused(
      { l: list },
      { code: 'ALX_ERR_INVALID_SNAPSHOT', field: items, message: message(items) },
    );
    // Schemas of one type, held as a field.
    let one = field('string');
    for (let i = 0; i < 70; i++) one = struct(one);
    refused({ s: one }, { code: 'ALX_ERR_INVALID_SNAPSHOT', field: 's', message: message('s') });
    // 64 levels are deep enough.
    let fine = { a: field('string') };
    for (let i = 0; i < 63; i++) fine = { a: struct(fine) };
    assert.ok(new Schema(snapshotOf(fine)));
  });

  it('should read a long chain of references without a recursion', () => {
    // Every entity is read before any is compiled, from a list: the stack does
    // not grow with the chain, however deep each entity is.
    const entities = {};
    let deep = { v: field('number') };
    for (let i = 0; i < 62; i++) deep = { a: struct(deep) };
    for (let i = 0; i < 600; i++) {
      const next = { n: field(`E${i + 1}`, { one: `E${i + 1}`, required: false }) };
      entities[`E${i}`] = { fields: { ...deep, ...(i < 599 ? next : {}) } };
    }
    const head = new Schema({ format: 1, root: 'E0', entities }, { codegen: false });
    assert.match(head.id, /^[0-9a-f]{8}$/);
    const all = Schema.fromModel({ format: 1, entities }, { codegen: false });
    assert.equal(`${all.E599}`.slice(0, -1), `${head}`.replace(/,n:\?@E1}$/, ''));
    assert.equal(all.E0.id, head.id);
  });

  it('should stand for no record when references alone come back', () => {
    const message = (name) => `The entity "${name}" refers to itself through references alone`;
    const ref = (name) => ({ type: { type: name, one: name } });
    invalid(() => new Schema({ format: 1, root: 'R', entities: { R: ref('R') } }), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: message('R'),
    });
    const cycle = { format: 1, root: 'A', entities: { A: ref('B'), B: ref('C'), C: ref('A') } };
    invalid(() => new Schema(cycle), { code: 'ALX_ERR_INVALID_SNAPSHOT', message: message('A') });
    invalid(() => Schema.fromModel(cycle), { code: 'ALX_ERR_INVALID_SNAPSHOT' });
    // A record between two references is a recursion, not a cycle.
    const R = new Schema({
      format: 1,
      root: 'A',
      entities: { A: ref('B'), B: { fields: { a: field('A', { one: 'A', required: false }) } } },
    });
    assert.deepEqual(R.encode({ a: { a: null } }), [[]]);
  });

  it('should read a hole in a list of the snapshot as a missing element', () => {
    const holed = (list) => {
      const out = list.slice();
      delete out[1];
      return out;
    };
    const tuple = field('tuple', { value: holed([field('number'), field('number')]) });
    refused({ t: tuple }, { code: 'ALX_ERR_INVALID_SNAPSHOT', field: 't[1]' });
    const branch = struct({ k: field('enum', { enum: ['a'] }) });
    const union = field('union', { discriminator: 'k', union: holed([branch, branch]) });
    refused({ u: union }, { code: 'ALX_ERR_INVALID_SNAPSHOT', field: 'u[1]' });
    const aliases = holed(['a', 'b', 'c']);
    refused({ n: field('string', { aliases }) }, { code: 'ALX_ERR_INVALID_SNAPSHOT', field: 'n' });
  });

  it('should treat what breaks the reader unchecked as an invalid snapshot', () => {
    const cause = new Error('a getter that throws');
    const entity = {
      get fields() {
        throw cause;
      },
    };
    assert.throws(
      () => new Schema({ format: 1, root: 'T', entities: { T: entity } }),
      (error) => {
        assert.ok(error instanceof SchemaDefinitionError);
        assert.equal(error.code, 'ALX_ERR_INVALID_SNAPSHOT');
        assert.equal(error.message, 'The snapshot cannot be read');
        assert.equal(error.schema, 'T');
        assert.equal(error.cause, cause);
        return true;
      },
    );
    // The names of Object.prototype are no custom types, nor wire types given.
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      const types = Object.defineProperty({}, name, { value: {}, enumerable: true });
      invalid(() => new Schema(snapshotOf({ a: field(name) }, types)), {
        code: 'ALX_ERR_UNKNOWN_TYPE',
        field: 'a',
      });
    }
    // An enum longer than a call takes arguments, in a union.
    const values = Array.from({ length: 200000 }, (_, i) => `v${i}`);
    const branch = struct({ k: field('enum', { enum: values }) });
    const union = new Schema({
      format: 1,
      root: 'U',
      entities: { U: { type: field('union', { discriminator: 'k', union: [branch] }) } },
    });
    assert.deepEqual(union.encode({ k: 'v199999' }), [199999]);
  });

  it('should keep its own optionality for a schema of one type held as a field', () => {
    const s = (inner) => new Schema(snapshotOf({ s: struct(inner) })).toString();
    assert.equal(s(field('string')), '{s:string}');
    assert.equal(s(field('string', { required: false })), '{s:?string}');
    assert.equal(s(field('string', { nullable: true })), '{s:?string}');
    assert.equal(s(field('array', { value: field('number') })), '{s:[number]}');
    assert.equal(define({ s: define('?string').source }).toString(), '{s:?string}');
    // A root of one type: a scalar keeps its optionality, anything else is required.
    assert.equal(define('?string').toString(), '?string');
    assert.equal(define({ array: 'number' }).toString(), '[number]');
  });

  it('should handle unknown and custom types', () => {
    const code = 'ALX_ERR_UNKNOWN_TYPE';
    refused(
      { price: field('float') },
      { code, field: 'price', message: 'Unknown type "float" at "price"' },
    );
    refused({ list: field('array', { value: field('float') }) }, { code, field: 'list[]' });
    refused(
      { m: field('object', { key: 'string', value: field('float') }) },
      { code, field: 'm{}' },
    );
    refused(
      { t: field('tuple', { value: [field('number'), field('float')] }) },
      { field: 't[1]', code },
    );
    refused({ toString: field('toString') }, { code, field: 'toString' });
    // An alias of a built-in type, down its chain, is that type.
    const types = { money: { js: 'cents' }, cents: { js: 'integer' }, bad: { js: 'float' } };
    assert.equal(new Schema(snapshotOf({ m: field('money') }, types)).toString(), '{m:integer}');
    const { A } = model(
      { A: { Struct: {}, m: 'protoarrayMoney' } },
      {},
      { protoarrayMoney: { js: 'number' } },
    );
    assert.equal(A.toString(), '{m:number}');
    refused({ m: field('bad') }, { code, message: 'Unknown type "bad" at "m"' }, {}, types);
    refused(
      { m: field('a') },
      { code, message: 'Unknown type "a" at "m"' },
      {},
      {
        a: { js: 'b' },
        b: { js: 'a' },
      },
    );
    refused({ m: field('a') }, { code }, {}, { a: 'string' });
    const chain = {};
    for (let i = 0; i < 70; i++) chain[`t${i}`] = { js: `t${i + 1}` };
    chain.t70 = { js: 'number' };
    refused({ m: field('t0') }, { code, message: 'Unknown type "t0" at "m"' }, {}, chain);
    // Types that are not a record are no types.
    for (const table of [null, [], 'x']) {
      assert.equal(new Schema(snapshotOf({ n: field('number') }, table)).toString(), '{n:number}');
      refused({ m: field('money') }, { code }, {}, table);
    }
    // A type with a check of its own has the wire the `types` option gives it.
    const checked = {
      email: { kind: 'scalar', check: true, metadata: {} },
      alias: { js: 'email' },
    };
    refused(
      { e: field('email') },
      {
        code,
        field: 'e',
        message: 'Type "email" checks values of its own: give it a wire type in "types" at "e"',
      },
      {},
      checked,
    );
    const typed = new Schema(snapshotOf({ e: field('email'), a: field('alias') }, checked), {
      types: { email: 'string' },
    });
    assert.equal(typed.toString(), '{e:string,a:string}');
    assert.deepEqual(typed.decode(['x', 'y']), { e: 'x', a: 'y' });
    assert.throws(() => typed.decode([1, 'y']), { code: 'ALX_ERR_DECODE_TYPE', path: 'e' });
  });

  it('should report enum, flags and default errors', () => {
    const ENUM = { code: 'ALX_ERR_INVALID_ENUM', field: 'role' };
    // metaschema writes these; an enum travels as an index, so its values are unique.
    for (const values of [['a', 'a'], [1, '1'], ['a', true], ['__proto__']]) {
      invalid(() => define({ role: { enum: values } }), {
        ...ENUM,
        message: 'Expected unique strings or numbers at "role"',
      });
    }
    for (const values of [[], 'admin', [NaN], [Infinity], [null]]) {
      refused({ role: field('enum', { enum: values }) }, ENUM);
    }
    refused({ role: field('enum') }, ENUM);
    // An enum travels as an index, so its size is not limited the way flags are.
    const wide = define({ role: { enum: Array.from({ length: 40 }, (_, i) => i) } });
    assert.deepEqual(wide.encode({ role: 39 }), [39]);
    assert.deepEqual(wide.decode([39]), { role: 39 });
    const FLAGS = {
      code: 'ALX_ERR_INVALID_FLAGS',
      field: 'perms',
      message: 'Expected unique names at "perms"',
    };
    for (const names of [[], [1], ['a', '__proto__'], ['a', 'a'], 'a']) {
      refused({ perms: field('flags', { flags: names }) }, FLAGS);
    }
    assert.ok(define({ perms: { flags: Array.from({ length: 70 }, (_, i) => `f${i}`) } }));
    // The scale is part of the wire, so of the id; a default is a decoded value.
    const money = define({ n: { type: 'number', decimals: 2, default: 0.5 } });
    assert.equal(money.toString(), '{n:?number(2)=0.5}');
    assert.notEqual(money.id, define({ n: { type: 'number', default: 0.5 } }).id);
    assert.deepEqual(money.decode([]), { n: 0.5 });
    assert.equal(define({ n: { type: 'number', decimals: 0 } }).toString(), '{n:number(0)}');
    // An enum is its index, whatever else the snapshot says.
    const scaled = snapshotOf({ n: field('enum', { enum: [1, 2], decimals: 2 }) });
    assert.equal(new Schema(scaled).toString(), '{n:enum(1|2)}');
  });

  // A default the wire has no use for (a factory, a value of no primitive
  // type, a Date) stays metaschema's to apply: the field keeps its optionality.
  it('should carry the defaults the wire carries', () => {
    const cases = [
      [{ type: 'number', default: 0 }, '?number=0'],
      [{ type: 'number', default: -0 }, '?number=0'],
      [{ type: 'string', default: 'x' }, '?string="x"'],
      [{ type: 'boolean', default: false }, '?boolean=false'],
      [{ type: 'json', default: 'x' }, '?json="x"'],
      [{ type: 'integer', default: 2 }, '?integer=2'],
      [{ type: 'integer', default: 1.5 }, 'integer'],
      [{ type: 'number', default: {} }, 'number'],
      [{ type: 'number', default: () => 1 }, 'number'],
      [{ type: 'number', default: Infinity }, 'number'],
      [{ type: 'number', default: NaN }, 'number'],
      [{ type: 'date', default: 5 }, 'date'],
      [{ type: 'bigint', default: 5n }, 'bigint'],
      [{ type: 'string', default: null }, 'string'],
      [{ array: 'string', required: false, default: 'x' }, '?[string]'],
    ];
    for (const [definition, text] of cases) {
      assert.equal(define({ n: definition }).toString(), `{n:${text}}`, text);
    }
    assert.ok(Object.is(define({ n: { type: 'number', default: -0 } }).decode([]).n, 0));
    assert.deepEqual(define({ n: { type: 'string', default: 'x' } }).decode([]), { n: 'x' });
    assert.throws(() => define({ n: { type: 'string', default: null } }).decode([]), {
      code: 'ALX_ERR_DECODE_REQUIRED',
    });
    // A default of another type is no value of the slot: the wire has no use for it.
    for (const [type, more, text] of [
      ['number', { default: 'x' }, 'number'],
      ['boolean', { default: 'yes' }, 'boolean'],
      ['string', { default: 5 }, 'string'],
      ['enum', { enum: ['a', 'b'], default: 'zzz' }, 'enum(a|b)'],
      ['enum', { enum: ['a', 'b'], default: 'b' }, '?enum(a|b)="b"'],
      ['enum', { enum: [1, 2], default: 2 }, '?enum(1|2)=2'],
    ]) {
      const schema = new Schema(snapshotOf({ n: field(type, more) }));
      assert.equal(schema.toString(), `{n:${text}}`, text);
    }
    assert.throws(
      () => new Schema(snapshotOf({ n: field('boolean', { default: 'yes' }) })).decode([]),
      {
        code: 'ALX_ERR_DECODE_REQUIRED',
      },
    );
  });

  it('should report union errors', () => {
    const u = (union, more) => field('union', { discriminator: 'k', union, ...more });
    const branch = (k, more) => struct({ k: field('enum', { enum: [k], ...more }) });
    invalid(() => define({ u: { union: [{ k: { enum: ['a'] } }] } }), {
      code: 'ALX_ERR_INVALID_UNION',
      field: 'u',
      message: 'A union needs a discriminator at "u"',
    });
    refused({ u: u([branch('a')], { discriminator: '' }) }, { code: 'ALX_ERR_INVALID_UNION' });
    refused({ u: u([branch('a')], { discriminator: 1 }) }, { code: 'ALX_ERR_INVALID_UNION' });
    // A branch leads with its tag: it cannot be a sparse record.
    invalid(
      () =>
        define(
          { u: { union: [{ k: { enum: ['a'] } }], discriminator: 'k' } },
          { sparse: ['u[0]'] },
        ),
      {
        code: 'ALX_ERR_INVALID_OPTIONS',
        field: 'u[0]',
        message: 'Option "sparse" takes no branch of a union at "u[0]"',
      },
    );
    const code = 'ALX_ERR_INVALID_UNION';
    for (const union of [[], 'x', undefined]) {
      refused(
        { u: u(union) },
        { code, field: 'u', message: 'A union needs at least one branch at "u"' },
      );
    }
    const message =
      'A branch must be a struct with the required enum "k" without a default at "u[1]"';
    const wrong = [
      field('string'),
      struct({ x: field('string') }),
      struct({ k: field('string') }),
      branch('b', { required: false }),
      branch('b', { default: 'b' }),
    ];
    for (const second of wrong) {
      refused({ u: u([branch('a'), second]) }, { code, field: 'u[1]', message });
    }
    refused(
      { u: u([branch('a'), branch('a')]) },
      { code, field: 'u', message: 'The values of the discriminator must be unique at "u"' },
    );
    // A sparse branch has no position for its tag.
    const definition = { u: { union: [{ k: { enum: ['a'] }, v: '?number' }], discriminator: 'k' } };
    invalid(() => define(definition, { sparse: ['u[0]'] }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      field: 'u[0]',
    });
    refused(
      { u: u([branch('a', {}), struct({ k: field('enum', { enum: [] }) })]) },
      {
        code: 'ALX_ERR_INVALID_ENUM',
        field: 'u[1].k',
      },
    );
  });

  it('should refuse keys a struct cannot have', () => {
    invalid(() => define(JSON.parse('{"__proto__":"string"}')), {
      code: 'ALX_ERR_RESERVED_KEY',
      field: '__proto__',
      message: 'Reserved key "__proto__" at "__proto__"',
    });
    invalid(() => define({ a: JSON.parse('{"__proto__":"string"}') }), {
      code: 'ALX_ERR_RESERVED_KEY',
      field: 'a.__proto__',
    });
    invalid(() => define({ 1: 'string' }), {
      code: 'ALX_ERR_INTEGER_KEY',
      field: '1',
      message: 'Integer-like key "1": JavaScript orders it first at "1"',
    });
    invalid(() => define({ a: 'string', '007': 'string' }), {
      code: 'ALX_ERR_INTEGER_KEY',
      field: '007',
    });
    invalid(() => define({ '': 'string' }), {
      code: 'ALX_ERR_INVALID_DEFINITION',
      field: '[""]',
      message: 'Invalid key "" at "[""]"',
    });
    invalid(() => define({ a: { '': 'string' } }), {
      code: 'ALX_ERR_INVALID_DEFINITION',
      field: 'a[""]',
      message: 'Invalid key "" at "a[""]"',
    });
    // A struct needs a position: calculated fields have none.
    invalid(() => define({ Struct: {} }), {
      code: 'ALX_ERR_INVALID_DEFINITION',
      field: '',
      message: 'A struct needs fields',
    });
    invalid(() => define({ a: () => 1 }), { code: 'ALX_ERR_INVALID_DEFINITION' });
    invalid(() => define({ a: { b: () => 1 } }), {
      code: 'ALX_ERR_INVALID_DEFINITION',
      message: 'A struct needs fields at "a"',
    });
    // A calculated field is skipped; a stored kind adds its id.
    assert.equal(define({ a: 'number', b: () => 1 }).toString(), '{a:number}');
    assert.equal(define({ Entity: {}, a: 'number' }).toString(), '{a:number,id:?string}');
  });

  it('should resolve references by name', () => {
    const code = 'ALX_ERR_UNKNOWN_REFERENCE';
    invalid(() => define({ ref: 'Missing' }), {
      code,
      field: 'ref',
      message: 'Unknown reference "Missing" at "ref"',
    });
    invalid(() => define({ ref: 'Missing' }, { references: 'embed' }), { code, field: 'ref' });
    invalid(() => define({ ref: { many: 'Missing' } }), { code, field: 'ref' });
    assert.equal(define({ ref: 'Missing' }, { references: 'id' }).toString(), '{ref:string}');
    // A stored kind travels as its id; any other as the record, unless told otherwise.
    const entities = {
      Stored: { Entity: {}, x: 'string' },
      Plain: { Struct: {}, n: 'number' },
      A: {
        Struct: {},
        s: { one: 'Stored' },
        ss: { many: 'Stored' },
        se: { one: 'Stored', embed: true },
        p: { one: 'Plain' },
        pp: { many: 'Plain' },
        pi: { one: 'Plain', embed: false },
      },
    };
    assert.equal(
      model(entities).A.toString(),
      '{s:string,ss:[string],se:@Stored,p:@Plain,pp:[@Plain],pi:string}',
    );
    assert.equal(
      model(entities, { references: 'embed' }).A.toString(),
      '{s:@Stored,ss:[@Stored],se:@Stored,p:@Plain,pp:[@Plain],pi:@Plain}',
    );
    assert.equal(
      model(entities, { references: 'id' }).A.toString(),
      '{s:string,ss:[string],se:string,p:string,pp:[string],pi:string}',
    );
    // Entities that reach each other are built once each, through their slots.
    const { Left, Right } = model({
      Left: { Struct: {}, n: 'number', right: '?Right' },
      Right: { Struct: {}, left: '?Left' },
    });
    assert.equal(Left.toString(), '{n:number,right:?@Right}');
    assert.equal(Right.toString(), '{left:?@Left}');
    assert.deepEqual(Left.encode({ n: 1, right: { left: { n: 2 } } }), [1, [[2]]]);
    assert.deepEqual(Right.decode([[1, [[2]]]]), {
      left: { n: 1, right: { left: { n: 2, right: null } } },
    });
    // The id of a reference is a string slot of its own, by path.
    const interned = model(entities, { entities: { A: { intern: ['s', 'ss[]'] } } }).A;
    assert.equal(
      interned.toString(),
      '{s:string*,ss:[string*],se:@Stored,p:@Plain,pp:[@Plain],pi:string}',
    );
  });

  it('should apply options by path', () => {
    const options = (definition, value, expected) =>
      invalid(() => define(definition, value), { code: 'ALX_ERR_INVALID_OPTIONS', ...expected });
    options(
      { n: 'number' },
      { intern: ['n'] },
      { field: 'n', message: 'Option "intern" takes a string at "n"' },
    );
    options(
      { s: 'string' },
      { delta: ['s'] },
      {
        field: 's',
        message:
          'Option "delta" takes an integer, a number, a date or decimals, or a list of them at "s"',
      },
    );
    options({ s: { set: 'integer' } }, { delta: ['s'] }, { field: 's' });
    options({ s: { array: 'string' } }, { delta: ['s'] }, { field: 's' });
    options(
      { a: { array: 'number' } },
      { sparse: ['a'] },
      {
        field: 'a',
        message: 'Option "sparse" takes a struct at "a"',
      },
    );
    options(
      { array: 'number' },
      { sparse: true },
      {
        field: '',
        message: 'Option "sparse" takes a struct',
      },
    );
    options(['number'], { sparse: true }, { field: '' });
    options(
      { a: 'number' },
      { layout: { a: 'flat' } },
      {
        field: 'a',
        message: 'Option "layout" "flat" takes an array of records at "a"',
      },
    );
    options(
      { a: 'string' },
      { layout: 'flat' },
      {
        field: '',
        message: 'Option "layout" "flat" takes an array of records',
      },
    );
    options({ array: 'string' }, { layout: 'columns' }, { field: '' });
    options({ array: { a: '?number' } }, { sparse: ['[]'], layout: 'flat' }, { field: '' });
    for (const option of ['intern', 'delta', 'sparse']) {
      options(
        { a: 'integer' },
        { [option]: ['b'] },
        {
          field: 'b',
          message: `Option "${option}" names no place of the schema at "b"`,
        },
      );
    }
    options(
      { a: 'number' },
      { layout: { b: 'flat' } },
      {
        field: 'b',
        message: 'Option "layout" names no place of the schema at "b"',
      },
    );
    options({ a: { b: 'string' } }, { intern: ['b'] }, { field: 'b' });
    options({ a: { b: 'string' } }, { intern: ['a.b', 'a.b.c'] }, { field: 'a.b.c' });
    // Every path syntax of the errors names a place.
    const definition = {
      a: { b: 'string' },
      list: { array: 'integer' },
      m: { map: { string: 'string' } },
      t: ['string', 'date'],
      u: { union: [{ k: { enum: ['x'] }, f: 'string' }], discriminator: 'k' },
      rows: { array: { at: 'date', tag: 'string' } },
    };
    const placed = define(definition, {
      intern: ['a.b', 'm{}', 't[0]', 'u[0].f', 'rows[].tag'],
      delta: ['list', 't[1]', 'rows[].at'],
      sparse: ['a'],
      layout: { rows: 'columns', list: 'rows' },
    });
    assert.equal(
      placed.toString(),
      '{a:sparse{b:string*},list:~[integer],m:map<string,string*>,t:(string*,date~),' +
        'u:union(k)[{k:enum(x),f:string*}],rows:columns[{at:date~,tag:string*}]}',
    );
    // intern: true interns every string, a reference's id included.
    assert.equal(
      define({ a: 'string', b: { array: '?string' }, n: 'number' }, { intern: true }).toString(),
      '{a:string*,b:[?string*],n:number}',
    );
    assert.equal(define('integer', { delta: [''] }).toString(), 'integer~');
    assert.equal(define({ a: '?number' }, { sparse: [''] }).layout, 'sparse');
    assert.equal(define({ array: { a: 'number' } }, { layout: 'rows' }).layout, 'rows');
    assert.equal(define({ array: { a: 'number' } }, { layout: { '': 'flat' } }).layout, 'flat');
  });

  it('should let a layout name a collection, rows included', () => {
    for (const layout of ['rows', 'flat']) {
      invalid(() => define({ name: 'string' }, { layout: { name: layout } }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        field: 'name',
      });
    }
    assert.throws(() => define({ name: 'string' }, { layout: { name: 'rows' } }), {
      message: 'Option "layout" "rows" takes an array at "name"',
    });
    assert.equal(
      define({ tags: { array: 'string' } }, { layout: { tags: 'rows' } }).toString(),
      '{tags:[string]}',
    );
  });

  it('should report option errors', () => {
    const values = [
      1,
      'x',
      true,
      { codegen: 'yes' },
      { codegen: null },
      { validate: 1 },
      { validate: 'both' },
      { validate: 'decode' },
      { validate: null },
      { sparse: 'x' },
      { sparse: [1] },
      { intern: 'x' },
      { intern: ['a', 2] },
      { delta: true },
      { delta: 'a' },
      { stringify: 'fast' },
      { compiled: {} },
      { layout: 'rowz' },
      { layout: { a: 'nope' } },
      { layout: { a: 1 } },
      { layout: null },
      { fingerprint: 'sha256' },
      { references: 'link' },
      { types: { email: 'float' } },
      { types: { email: 1 } },
      { types: [] },
      { types: null },
      { entity: 1 },
      { entities: null },
      { entities: { A: 1 } },
      { entities: [] },
      { metaschema: {} },
      { metaschema: null },
      { metaschema: { Schema: 1 } },
      { schemas: {} },
      { unknown: true },
      // Only own keys are options: a prototype member is not one.
      { constructor: true },
      { hasOwnProperty: true },
    ];
    const source = define({ a: 'string' }).source;
    for (const value of values) {
      invalid(() => new Schema('T', source, value), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        schema: 'T',
      });
    }
    invalid(() => new Schema('T', source, 1), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Invalid options: expected an object',
    });
    invalid(() => new Schema('T', source, { validate: 'both' }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Invalid option "validate"',
    });
    // An option given as undefined is not given.
    assert.equal(
      define({ a: 'string' }, { codegen: undefined, layout: undefined }).backend,
      'codegen',
    );
    assert.equal(Schema.from(source, null).backend, 'codegen');
    const wide = {};
    for (let i = 0; i < 70; i++) wide[`f${i}`] = 'number';
    assert.equal(define(wide, { sparse: true }).layout, 'sparse');
  });

  it('should read the options of a model', () => {
    const entities = { A: { Struct: {}, b: 'B' }, B: { Struct: {}, n: 'number', s: 'string' } };
    const Model = new ms.Model({}, new Map(Object.entries(entities)));
    const settings = {
      sparse: true,
      layout: 'flat',
      intern: true,
      delta: ['n'],
      entity: 'A',
      compiled: { canonical: 'x', codec: { encode() {}, decode() {} } },
      metaschema: ms,
    };
    for (const key of Object.keys(settings)) {
      invalid(() => Schema.fromModel(Model, { [key]: settings[key] }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: `Option "${key}" names one schema: give it in "entities"`,
        schema: '',
      });
    }
    invalid(() => Schema.fromModel(Model, { validate: 'both' }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
    });
    // Each entity in its order, with the shared options and its own.
    const built = Schema.fromModel(Model, {
      codegen: false,
      entities: { B: { sparse: true, intern: ['s'] } },
    });
    assert.equal(Object.getPrototypeOf(built), null);
    assert.deepEqual(Object.keys(built), ['B', 'A']);
    assert.equal(built.A.backend, 'closures');
    assert.equal(built.B.toString(), 'sparse{n:number,s:string*}');
    assert.deepEqual(built.A.encode({ b: { n: 1, s: 'x' } }), [['x'], [[3, 1, 0]]]);
    assert.deepEqual(built.A.decode([['x'], [[3, 1, 0]]]), { b: { n: 1, s: 'x' } });
    // The snapshot itself, or a Model, the same.
    const again = Schema.fromModel(Model.toJSON(), { entities: { B: { sparse: true } } });
    assert.equal(again.B.toString(), 'sparse{n:number,s:string}');
    assert.equal(Schema.fromModel(Model).A.toString(), '{b:@B}');
    // An entity's own options are checked, reached or not, and name an entity.
    const misnamed = { entities: { Bee: { sparse: true } } };
    for (const build of [
      () => Schema.fromModel(Model, misnamed),
      () => Schema.from(Model, { ...misnamed, entity: 'B' }),
    ]) {
      invalid(build, {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: 'Option "entities" names no entity of the snapshot: "Bee"',
      });
    }
    invalid(() => Schema.from(Model, { entity: 'B', entities: { A: { bogus: 1 } } }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Invalid option "bogus"',
      schema: 'A',
    });
    for (const key of ['entity', 'entities', 'metaschema']) {
      const own = { entity: 'A', entities: {}, metaschema: ms };
      invalid(() => Schema.fromModel(Model, { entities: { B: { [key]: own[key] } } }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: `Option "${key}" is no option of an entity`,
      });
    }
    // An option an entity leaves undefined is the shared one.
    const shared = Schema.fromModel(Model, {
      codegen: false,
      entities: { B: { codegen: undefined } },
    });
    assert.equal(shared.B.backend, 'closures');
  });

  it('should let an alias stand for the entity it names', () => {
    const Model = new ms.Model(
      {},
      new Map([
        ['Id', 'string'],
        ['UserId', 'Id'],
        ['Point', { Struct: {}, x: 'number', y: '?number' }],
        ['Spot', 'Point'],
        ['Place', 'Spot'],
        ['Points', { array: 'Point' }],
        ['Path', 'Points'],
      ]),
    );
    const { UserId, Point, Spot, Place, Path } = Schema.fromModel(Model);
    assert.equal(UserId.toString(), '@Id');
    assert.deepEqual(UserId.encode('u1'), 'u1');
    assert.equal(UserId.decode('u1'), 'u1');
    for (const alias of [Spot, Place]) {
      assert.deepEqual(alias.keys, Point.keys);
      assert.equal(alias.layout, 'dense');
      assert.deepEqual(alias.encode({ x: 1 }), [1]);
      assert.throws(() => alias.encode(5), { code: 'ALX_ERR_ENCODE_OBJECT' });
    }
    assert.equal(Path.layout, 'rows');
    assert.deepEqual(Path.encode([{ x: 1 }]), [[1]]);
    assert.throws(() => Path.encode({}), { code: 'ALX_ERR_ENCODE_ARRAY' });
    assert.deepEqual(Path.list.encode([[{ x: 1 }]]), [[[1]]]);
    // Its items are the items of what it stands for.
    const { stringifyItems } = require('../../stream.js');
    assert.equal(Array.from(stringifyItems(Path, [{ x: 1 }, { x: 2 }])).join(''), '[[1],[2]]');
  });

  it('should give the list of a recursive schema the id of its canonical form', () => {
    const { fingerprint } = require('../../src/plan.js');
    const User = model({ User: { Struct: {}, name: '?string', next: '?User' } }).User;
    assert.equal(User.id, fingerprint(User.toString()));
    assert.equal(User.list.toString(), '[{name:?string,next:?@User}]');
    assert.equal(User.list.id, fingerprint(User.list.toString()));
  });

  it('should compute the built-in fingerprints', () => {
    const { FINGERPRINTS, fingerprint, signature, identify } = require('../../src/plan.js');
    assert.deepEqual(Object.keys(FINGERPRINTS), ['fnv1a32', 'fnv1a64']);
    assert.equal(FINGERPRINTS.fnv1a32, fingerprint);
    // The reference vectors of FNV-1a over one-byte texts, where code units
    // and UTF-8 bytes agree, then a code unit past one byte, hashed as one.
    const vectors = [
      ['', '811c9dc5', 'cbf29ce484222325'],
      ['a', 'e40c292c', 'af63dc4c8601ec8c'],
      ['foobar', 'bf9cf968', '85944171f73967e8'],
      ['a\u20acb', 'ba777fc6', '77a39118a6897166'],
    ];
    for (const [text, narrow, wide] of vectors) {
      assert.equal(FINGERPRINTS.fnv1a32(text), narrow, text);
      assert.equal(FINGERPRINTS.fnv1a64(text), wide, text);
    }
    // The 64-bit hash runs on two 32-bit halves: a BigInt a code unit, the
    // reference here, agrees with it on texts of every kind of code unit.
    const reference = (text) => {
      let hash = 0xcbf29ce484222325n;
      for (let i = 0; i < text.length; i++) {
        hash = ((hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n) & 0xffffffffffffffffn;
      }
      return hash.toString(16).padStart(16, '0');
    };
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const ranges = [
      [0x20, 0x7f],
      [0x400, 0x4ff],
      [0x3040, 0x30ff],
      [0xd800, 0xdfff],
      [0xff00, 0xffff],
    ];
    for (let i = 0; i < 1000; i++) {
      const length = i < 10 ? i : Math.floor(random() * 300);
      let text = '';
      for (let j = 0; j < length; j++) {
        const [low, high] = ranges[Math.floor(random() * ranges.length)];
        text += String.fromCharCode(low + Math.floor(random() * (high - low + 1)));
      }
      assert.equal(FINGERPRINTS.fnv1a64(text), reference(text), JSON.stringify(text));
    }
    // A named hash of a signature, piece by piece, is the hash of the text.
    const entities = {
      Address: { Struct: {}, city: 'string' },
      User: { Struct: {}, home: 'Address', 'boss?': 'User' },
    };
    const SIGNATURE = Symbol.for('alexify.protoarray.signature');
    const wide = model(entities, { fingerprint: 'fnv1a64' });
    const text = '{home:@Address,boss:?@User};Address={city:string}';
    assert.equal(wide.User[SIGNATURE], text);
    assert.equal(wide.User.id, FINGERPRINTS.fnv1a64(text));
    assert.match(wide.User.id, /^[0-9a-f]{16}$/);
    const reached = [['Address', wide.Address]];
    const canonical = wide.User.toString();
    assert.equal(signature(canonical, reached), text);
    assert.equal(identify(canonical, reached, 'fnv1a64'), FINGERPRINTS.fnv1a64(text));
    assert.equal(identify(canonical, reached, 'fnv1a32'), fingerprint(text));
    // The 32-bit one is the default, by name or not.
    const plain = model(entities).User;
    assert.equal(model(entities, { fingerprint: 'fnv1a32' }).User.id, plain.id);
    assert.equal(plain.id, fingerprint(text));
    assert.match(plain.id, /^[0-9a-f]{8}$/);
    // What a schema derives takes the name: its list, a collection in a layout
    // of its own.
    assert.equal(wide.User.list.id, FINGERPRINTS.fnv1a64(wide.User.list[SIGNATURE]));
    assert.match(wide.User.list.id, /^[0-9a-f]{16}$/);
    const Outer = define(
      { items: { array: { s: 'string' } } },
      { layout: { items: 'columns' }, fingerprint: 'fnv1a64' },
    );
    const nested = Outer[PLAN].fields[0].node.slot.schema;
    assert.equal(nested.toString(), 'columns[{s:string}]');
    assert.equal(nested.id, FINGERPRINTS.fnv1a64(nested.toString()));
    // Anything else is an invalid option, a name of the prototype included.
    for (const value of ['sha256', 'FNV1A64', 'fnv1a128', '', 'constructor', 'toString', 1]) {
      invalid(() => define({ a: 'number' }, { fingerprint: value }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: 'Invalid option "fingerprint": fnv1a32, fnv1a64 or a function',
      });
    }
  });

  it('should give a non-empty string from a fingerprint', () => {
    for (const id of [42, '', null]) {
      const schema = define({ a: 'number' }, { fingerprint: () => id });
      invalid(() => schema.id, {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: 'Option "fingerprint" returns a non-empty string',
      });
    }
    assert.equal(define({ a: 'number' }, { fingerprint: () => 'v1' }).id, 'v1');
  });

  it('should keep the options a schema is built with its own', () => {
    const delta = ['[].n'];
    const layout = { '': 'columns' };
    const schema = define({ array: { n: 'integer' } }, { delta, layout });
    delta.push('[].m');
    layout[''] = 'flat';
    const settings = schema[Symbol.for('alexify.protoarray.settings')];
    assert.ok(Object.isFrozen(settings));
    assert.deepEqual(settings.delta, ['[].n']);
    assert.equal(settings.layout[''], 'columns');
    assert.equal(Object.getPrototypeOf(settings.types), null);
    assert.equal(Schema.from(schema, settings).toString(), schema.toString());
  });
});

// `validate` is about the wire only: decode checks it unless told to trust
// it, and encode always trusts the values (checking them is metaschema's).
for (const [backend, options] of BACKENDS) {
  describe(`Schema (${backend})`, () => {
    it('should check the wire on decode with validate', () => {
      const definition = { id: 'number', tags: { array: 'string', required: false } };
      for (const validate of [true, false]) {
        const label = String(validate);
        const schema = define(definition, { ...options, validate });
        const bad = { id: 'x' };
        assert.deepEqual(schema.encode(bad), ['x'], label);
        if (validate) {
          assert.throws(
            () => schema.decode(['x']),
            { code: 'ALX_ERR_DECODE_TYPE', path: 'id' },
            label,
          );
        } else {
          assert.deepEqual(schema.decode(['x']), { id: 'x', tags: null }, label);
        }
        // The shape is checked either way.
        assert.throws(() => schema.encode(5), { code: 'ALX_ERR_ENCODE_OBJECT' }, label);
        assert.throws(() => schema.decode('x'), { code: 'ALX_ERR_DECODE_STRUCTURE' }, label);
        // The list inherits the mode.
        const rows = schema.list;
        assert.deepEqual(rows.encode([bad]), [['x']], label);
        if (validate) assert.throws(() => rows.decode([['x']]), { path: '[0].id' }, label);
        else assert.deepEqual(rows.decode([['x']]), [{ id: 'x', tags: null }], label);
      }
      // An entity reached by name keeps its own mode inside another.
      const { Outer } = model(
        {
          Inner: { Struct: {}, n: 'number' },
          Outer: { Struct: {}, a: 'Inner', b: { n: 'number' } },
        },
        { ...options, validate: false, entities: { Inner: { validate: true } } },
      );
      assert.throws(() => Outer.decode([['x'], [1]]), { code: 'ALX_ERR_DECODE_TYPE', path: 'a.n' });
      assert.deepEqual(Outer.decode([[1], ['y']]), { a: { n: 1 }, b: { n: 'y' } });
    });
  });
}

// The list of a root scalar holds that scalar, with its optionality, item by
// item.
for (const [backend, options] of BACKENDS) {
  describe(`Schema (${backend})`, () => {
    it('should handle the list of a root scalar', () => {
      const Optional = define('?string', options).list;
      assert.equal(Optional.toString(), '[?string]');
      assert.equal(Optional.backend, backend);
      assert.deepEqual(Optional.encode(['a', null]), ['a', null]);
      assert.deepEqual(Optional.decode(['a', null]), ['a', null]);
      const Required = define('string', options).list;
      assert.equal(Required.toString(), '[string]');
      assert.throws(() => Required.decode(['a', null]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1]',
      });
      const Dates = define('date', options).list;
      assert.deepEqual(Dates.encode([new Date(5)]), [5]);
      assert.deepEqual(Dates.decode([5]), [new Date(5)]);
    });
  });
}

// Definition content reaches generated source only through JSON.stringify:
// keys, enum values and defaults that would break a string literal or name a
// prototype member must compile and round-trip, in both backends.
for (const [backend, options] of BACKENDS) {
  describe(`Schema (${backend})`, () => {
    it('should handle hostile keys, enum values and defaults', () => {
      // Line and paragraph separators are built at runtime: the formatter would
      // unescape them in a literal, and the linter rightly rejects the result.
      const LS = String.fromCharCode(0x2028);
      const PS = String.fromCharCode(0x2029);
      const keys = [
        'a"b',
        'c\\d',
        `e${LS}f`,
        // oxlint-disable-next-line no-template-curly-in-string
        '${x}',
        'g*/h',
        'i\nj',
        'k\ud800',
        'constructor',
        'hasOwnProperty',
        'toString',
      ];
      const definition = {};
      for (const key of keys) definition[key] = 'string';
      definition.role = { enum: ['x"y', 'z\\w', PS] };
      definition.note = { type: 'string', default: `q"\\${LS}` };
      const schema = define(definition, options);
      const value = { role: PS };
      for (const key of keys) value[key] = key;
      const wire = schema.encode(value);
      assert.deepEqual(wire, [...keys, 2]);
      const decoded = schema.decode(wire);
      assert.deepEqual(Object.keys(decoded), [...keys, 'role', 'note']);
      for (const key of keys) assert.equal(decoded[key], key);
      assert.equal(decoded.role, PS);
      assert.equal(decoded.note, `q"\\${LS}`);
      assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
      assert.ok(Object.hasOwn(decoded, 'toString'));
      assert.equal({}.polluted, undefined);
      assert.throws(() => schema.decode(keys.map(() => 1)), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: keys[0],
      });
      assert.throws(() => schema.decode([...keys, 9]), {
        code: 'ALX_ERR_DECODE_ENUM',
        message: `Field "role" is not of enum: x"y, z\\w, ${PS}`,
      });
    });
  });
}

describe('Schema', () => {
  it('should reach the generated source through the codec symbol', () => {
    const generated = define({ id: 'number' }, { codegen: true })[CODEC];
    assert.match(generated.source, /function encode\(v\)/);
    assert.match(generated.source, /"id"/);
    assert.equal(define({ id: 'number' }, { codegen: false })[CODEC].source, undefined);
  });

  // The probe proves that source text compiles; if one schema's function is
  // still rejected, the automatic choice falls back to closures.
  it('should fall back to closures when code generation fails, unless the backend is forced', () => {
    const codegen = require('../../src/codegen.js');
    const { build } = codegen;
    codegen.build = () => {
      throw new EvalError('refused');
    };
    const FALLBACK = Symbol.for('alexify.protoarray.fallback');
    try {
      const schema = define({ id: 'number' });
      assert.equal(schema.backend, 'closures');
      assert.deepEqual(schema.decode([1]), { id: 1 });
      assert.equal(schema.list.backend, 'closures');
      assert.throws(() => define({ id: 'number' }, { codegen: true }), {
        name: 'EvalError',
        message: 'refused',
      });
      // The cause is kept, off the public surface, so a fallback can be told from a choice.
      assert.ok(schema[FALLBACK] instanceof EvalError);
      assert.equal(schema[FALLBACK].message, 'refused');
      assert.equal(schema.list[FALLBACK].message, 'refused');
      assert.ok(!Object.keys(schema).includes(FALLBACK));
    } finally {
      codegen.build = build;
    }
    assert.equal(define({ id: 'number' })[FALLBACK], undefined);
    assert.equal(define({ id: 'number' }, { codegen: false })[FALLBACK], undefined);
  });

  it('should read with fromModel what a Model writes as a snapshot', () => {
    const brand = Symbol.for('alexify.metaschema.brand');
    const broken = { [brand]: 'Model', toJSON: () => ({ format: 2 }) };
    assert.throws(() => Schema.fromModel(broken), {
      code: 'ALX_ERR_INVALID_SNAPSHOT',
      message: 'A snapshot of format 1 with entities is expected',
    });
    assert.throws(() => Schema.fromModel({ format: 2 }), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
  });

  // A snapshot may come from a peer: whatever it holds, reading it throws
  // nothing but SchemaDefinitionError. Seeded mutations of real snapshots, at
  // every depth: a key dropped, a value replaced by another kind of value.
  it('should throw nothing but SchemaDefinitionError on a mutated snapshot', () => {
    const { generate, prng } = require('../support/generate.js');
    const random = prng(7);
    const ODD = [
      null,
      0,
      -1,
      1.5,
      '',
      'x',
      'User',
      true,
      [],
      {},
      [1],
      { type: 'nope' },
      '__proto__',
    ];
    const places = (value, out = []) => {
      if (value !== null && typeof value === 'object') {
        out.push(value);
        for (const key of Object.keys(value)) places(value[key], out);
      }
      return out;
    };
    let read = 0;
    let rejected = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const { definition, options } = generate(seed);
      const text = JSON.stringify(define(definition, options).snapshot);
      for (let round = 0; round < 40; round++) {
        const copy = JSON.parse(text);
        const targets = places(copy);
        for (let i = 0; i < 3; i++) {
          const target = targets[Math.floor(random() * targets.length)];
          const keys = Object.keys(target);
          if (keys.length === 0) continue;
          const key = keys[Math.floor(random() * keys.length)];
          if (random() < 0.3) delete target[key];
          else target[key] = ODD[Math.floor(random() * ODD.length)];
        }
        try {
          assert.ok(new Schema(copy) instanceof Schema);
          read++;
        } catch (error) {
          assert.ok(error instanceof SchemaDefinitionError, `${seed}/${round}: ${error.stack}`);
          rejected++;
        }
      }
    }
    assert.ok(read > 0 && rejected > 0, `${read} read, ${rejected} rejected`);
  });

  it('should quote a key that holds what a path is made of in every path', () => {
    for (const [backend, options] of BACKENDS) {
      const schema = define(
        {
          'a.b': { c: 'number' },
          a: { b: { c: 'number' } },
          'list[]': { array: 'number' },
          u: { union: [{ 'k.d': { enum: ['x'] }, n: 'number' }], discriminator: 'k.d' },
        },
        { ...options, sparse: ['["a.b"]'] },
      );
      assert.equal(schema.toString().startsWith('{a.b:sparse{c:number},a:{b:{c:number}}'), true);
      assert.throws(
        () => schema.decode([[1, 'x']]),
        { code: 'ALX_ERR_DECODE_TYPE', path: '["a.b"].c' },
        backend,
      );
      assert.throws(
        () => schema.decode([[1, 1], [['x']]]),
        { code: 'ALX_ERR_DECODE_TYPE', path: 'a.b.c' },
        backend,
      );
      assert.throws(
        () => schema.decode([[1, 1], [[1]], ['x']]),
        { code: 'ALX_ERR_DECODE_TYPE', path: '["list[]"][0]' },
        backend,
      );
      assert.throws(
        () => schema.encode({ 'a.b': {}, a: { b: {} }, 'list[]': [], u: { 'k.d': 'nope' } }),
        { code: 'ALX_ERR_ENCODE_UNION', path: 'u["k.d"]' },
        backend,
      );
      assert.throws(() => schema.decode([[1, 1], [[1]], [], [5]]), { path: 'u["k.d"]' }, backend);
      const columns = define(
        { array: { 'at.x': 'integer' } },
        { ...options, layout: 'columns', delta: ['[]["at.x"]'] },
      );
      assert.throws(
        () => columns.decode([[1, 'x']]),
        { code: 'ALX_ERR_DECODE_TYPE', path: '[1]["at.x"]' },
        backend,
      );
    }
    // An option path names the key quoted too.
    assert.throws(() => define({ 'a.b': { c: 'number' } }, { sparse: ['a.b'] }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Option "sparse" names no place of the schema at "a.b"',
    });
    // A flag name like an integer would come first among the decoded keys.
    invalid(() => define({ f: { flags: ['read', '1'] } }), {
      code: 'ALX_ERR_INTEGER_KEY',
      field: 'f',
      message: 'Integer-like flag name "1": JavaScript orders it first at "f"',
    });
  });

  it('should name what an error is about, briefly', () => {
    // An entity a reference reached says which reference did.
    const snapshot = {
      format: 1,
      root: 'A',
      entities: {
        A: { fields: { b: field('B', { one: 'B' }) } },
        B: { fields: { c: field('nope') } },
      },
    };
    invalid(() => new Schema(snapshot), {
      code: 'ALX_ERR_UNKNOWN_TYPE',
      schema: 'B',
      field: 'c',
      message: 'Unknown type "nope" at "c" (reached from "A" at "b")',
    });
    // A layout of a path names the path.
    invalid(() => define({ list: { array: { a: 'number' } } }, { layout: { list: 'grid' } }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Invalid option "layout" at "list": rows, flat or columns',
    });
    // A long enum's expected values are its first ones.
    const values = Array.from({ length: 200 }, (_, i) => `v${i}`);
    const big = define({ e: { enum: values } });
    assert.throws(
      () => big.decode([500]),
      (error) => {
        assert.equal(error.code, 'ALX_ERR_DECODE_ENUM');
        assert.ok(error.message.endsWith(`${values.slice(0, 16).join(', ')}, …`));
        return true;
      },
    );
    assert.throws(() => define({ e: { enum: ['a', 'b'] } }).decode([5]), {
      message: 'Field "e" is not of enum: a, b',
    });
  });

  it('should treat a collection in a layout of its own that falls back as its schema fallback', () => {
    const codegen = require('../../src/codegen.js');
    const FALLBACK = Symbol.for('alexify.protoarray.fallback');
    const { build } = codegen;
    // Generated code is refused for the record of the collection alone.
    codegen.build = (plan, options) => {
      if (plan.kind === 'struct' && plan.keys.includes('sku')) throw new EvalError('refused');
      return build(plan, options);
    };
    try {
      const schema = define(
        { id: 'number', items: { array: { sku: 'string' } } },
        { layout: { items: 'flat' } },
      );
      assert.equal(schema.backend, 'codegen');
      assert.equal(schema[FALLBACK].message, 'refused');
      assert.deepEqual(schema.decode(schema.encode({ id: 1, items: [{ sku: 'a' }] })), {
        id: 1,
        items: [{ sku: 'a' }],
      });
      // A schema that fell back itself keeps its own.
      codegen.build = () => {
        throw new EvalError('everything');
      };
      const all = define(
        { id: 'number', items: { array: { sku: 'string' } } },
        { layout: { items: 'flat' } },
      );
      assert.equal(all[FALLBACK].message, 'everything');
    } finally {
      codegen.build = build;
    }
  });
});
