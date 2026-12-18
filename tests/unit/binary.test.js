const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { Schema, DecodeError, EncodeError, SchemaDefinitionError } = require('../../index.js');
const { toBinary, fromBinary, register } = require('../../binary.js');
const { resolve } = require('../../resolve.js');
const codegen = require('../../src/codegen.js');
const closuresBackend = require('../../src/binary/closures.js');
const { kernel } = require('../../src/binary/wire.js');
const { BACKENDS, normalize } = require('../support/backends.js');
const { VECTORS, Address } = require('../support/vectors.js');
const { CASES, STRING_CASES } = require('../support/binary-cases.js');
const GOLDEN = require('../fixtures/golden-binary.json');
const GOLDEN_UTF8 = require('../fixtures/golden-binary-utf8.json');
const { generate } = require('../support/generate.js');
const { mutate } = require('../support/mutate.js');
const { define, named, model } = require('../support/schema.js');

const RUNTIME = {
  node: require('../../src/runtime/node.js'),
  browser: require('../../src/runtime/browser.js'),
};

const SEEDS = 120;

const LONE = String.fromCharCode(0xd800);
const LOW = String.fromCharCode(0xdc00);

const BINARY = Symbol.for('alexify.protoarray.binary');

// The outcome of a call that may fail, without its value: what two codecs
// must agree on where they succeed on different wires.
const failure = (fn) => {
  const out = outcome(fn);
  return out.value === undefined ? out : 'ok';
};

const offsetOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return [error.code, error.offset];
  }
  return null;
};

// The options of the text wire a binary wire has no form for.
const refused = (options = {}) =>
  options.intern !== undefined || options.delta !== undefined || options.layout !== undefined;

const roundTrip = (schema, value) => normalize(fromBinary(schema, toBinary(schema, value)));
const expected = (schema, value) => normalize(schema.decode(schema.encode(value)));

const outcome = (fn) => {
  try {
    return { value: normalize(fn()) };
  } catch (error) {
    if (!(error instanceof DecodeError || error instanceof EncodeError)) {
      return { name: error.name, message: error.message };
    }
    const { name, code, path, message, schema } = error;
    return { name, code, path, message, schema };
  }
};

const GARBAGE = ['oops', 1.5, [], {}, null, true, -1];
const BAD_VALUES = [...GARBAGE, undefined, NaN, new Date(NaN), 1n, 'b', [null]];

// A copy of the value with one slot, at any depth, replaced by garbage.
const corrupt = (value, random) => {
  const copy = Array.isArray(value) ? value.slice() : { ...value };
  const keys = Object.keys(copy);
  if (keys.length === 0) return copy;
  const key = keys[Math.floor(random() * keys.length)];
  const inner = copy[key];
  const deeper = inner !== null && typeof inner === 'object' && !(inner instanceof Date);
  if (deeper && random() < 0.5) copy[key] = corrupt(inner, random);
  else copy[key] = BAD_VALUES[Math.floor(random() * BAD_VALUES.length)];
  return copy;
};

// A copy of the message with one byte changed, one appended or the end cut.
const corruptBytes = (bytes, random) => {
  const roll = random();
  if (roll < 0.1) return bytes.subarray(0, Math.floor(random() * bytes.length));
  if (roll < 0.2) return Uint8Array.from([...bytes, Math.floor(random() * 256)]);
  const copy = Uint8Array.from(bytes);
  copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
  return copy;
};

for (const [backend, options] of BACKENDS) {
  describe(`Binary (${backend})`, () => {
    it('should round-trip the vectors, or refuse them for their wire options', () => {
      for (const vector of VECTORS) {
        const schema = define(vector.definition, { ...vector.options, ...options });
        assert.equal(schema.backend, backend);
        if (refused(vector.options)) {
          assert.throws(
            () => toBinary(schema, vector.value),
            { name: 'SchemaDefinitionError', code: 'ALX_ERR_NO_BINARY_FORM' },
            vector.name,
          );
          continue;
        }
        const bytes = toBinary(schema, vector.value);
        // The bytes are a contract, held to the fixture: a change is a new major version.
        assert.equal(
          Buffer.from(bytes).toString('base64'),
          GOLDEN.vectors[vector.name],
          vector.name,
        );
        assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype, vector.name);
        assert.deepEqual(normalize(fromBinary(schema, bytes)), expected(schema, vector.value));
      }
    });

    it('should bring strings of every form back as they were', () => {
      const S = define({ s: 'string', list: { array: 'string' } }, options);
      const lone = String.fromCharCode(0xd800);
      const strings = [
        '',
        'a',
        'abcdefgh',
        'abcdefghi',
        'ыы',
        'ы'.repeat(4),
        'x'.repeat(21),
        'x'.repeat(22),
        'Олена',
        'ы'.repeat(21),
        'ы'.repeat(22),
        '€'.repeat(21),
        '€'.repeat(22),
        '😀',
        '😀'.repeat(10),
        '😀'.repeat(11),
        `${lone}lone`,
        `lone${lone}`,
        `${lone.repeat(21)}`,
        `long ${lone} ${'x'.repeat(30)}`,
        String.fromCharCode(0xdc00),
        String.fromCharCode(0x2028, 0x2029),
        'Шановні студенти! У зв’язку з проведенням конференції заняття переносяться. '.repeat(4),
        'a'.repeat(5000),
        'ы'.repeat(40000),
      ];
      for (const s of strings) {
        const value = { s, list: [s, 'b'] };
        assert.deepEqual(roundTrip(S, value), expected(S, value), JSON.stringify(s).slice(0, 40));
      }
    });

    it('should keep integers, dates, decimals and bigints at their edges', () => {
      const N = define(
        {
          i: 'integer',
          'd?': 'date',
          m: { type: 'number', decimals: 2 },
          z: { type: 'number', decimals: 0 },
          g: 'bigint',
          n: 'number',
        },
        options,
      );
      const edges = [
        0,
        1,
        -1,
        63,
        64,
        -64,
        -65,
        2 ** 31 - 1,
        2 ** 31,
        -(2 ** 31),
        -(2 ** 31) - 1,
        2 ** 52,
        2 ** 52 + 1,
        -(2 ** 52) - 1,
        Number.MAX_SAFE_INTEGER,
        Number.MIN_SAFE_INTEGER,
      ];
      for (const i of edges) {
        const value = {
          i,
          d: new Date(Math.max(-8.64e15, Math.min(8.64e15, i))),
          m: i / 100,
          z: i,
          g: BigInt(i) ** 3n,
          n: i / 7,
        };
        assert.deepEqual(roundTrip(N, value), expected(N, value), String(i));
      }
      const special = { i: 0, d: new Date(NaN), m: 0, z: 0, g: -0n, n: -0 };
      assert.deepEqual(roundTrip(N, special), expected(N, special));
      assert.throws(() => toBinary(N, { ...special, m: 1e300 }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'm',
      });
      assert.throws(() => toBinary(N, { ...special, z: NaN }), {
        message: 'Field "z" is not of expected type: number(0)',
      });
    });

    it('should handle wide flags, long enums, collections and tuples', () => {
      const C = define(
        {
          wide: { flags: Array.from({ length: 70 }, (_, i) => `n${i}`) },
          few: { flags: ['x', 'y'] },
          many: { enum: Array.from({ length: 300 }, (_, i) => `e${i}`) },
          ids: { set: 'integer' },
          seen: { map: { string: 'date' } },
          scores: { map: { number: '?string' } },
          prices: { object: { string: { type: 'number', decimals: 2 } } },
          notes: { object: { string: '?json' } },
          pair: ['number', '?string'],
          maybe: { array: '?integer' },
          'nothing?': 'null',
          'byte?': 'boolean',
          bytes: 'bytes',
        },
        options,
      );
      const value = {
        wide: { n0: true, n30: true, n31: true, n61: true, n62: true, n69: true },
        few: { y: true },
        many: 'e299',
        ids: new Set([3, 1, 2]),
        seen: new Map([
          ['a', new Date(1)],
          ['b', new Date(2)],
        ]),
        scores: new Map([
          [1.5, 'x'],
          [2, null],
        ]),
        prices: { x: 1.25, y: 0, __proto__: 3 },
        notes: { a: { any: [1] }, b: null },
        pair: [1.5],
        maybe: [1, null, 3],
        nothing: null,
        byte: false,
        bytes: new Uint8Array([0, 255, 7]),
      };
      assert.deepEqual(roundTrip(C, value), expected(C, value));
      const empty = {
        wide: {},
        few: {},
        many: 'e0',
        ids: new Set(),
        seen: new Map(),
        scores: new Map(),
        prices: {},
        notes: {},
        pair: [0, 'two'],
        maybe: [],
        bytes: new Uint8Array(0),
      };
      assert.deepEqual(roundTrip(C, empty), expected(C, empty));
      // A Set given as an array, as the text wire takes it.
      assert.deepEqual(
        roundTrip(C, { ...empty, ids: [2, 1] }),
        expected(C, { ...empty, ids: [2, 1] }),
      );
    });

    it('should handle roots of every kind', () => {
      const cases = [
        ['string', 'Alex'],
        ['?string', null],
        ['?string', 'x'],
        ['number', 1.5],
        [{ array: '?json' }, [{ a: 1 }, null]],
        [['number', '?string'], [1]],
        [{ set: 'string' }, new Set(['a'])],
        [{ map: { string: 'number' } }, new Map([['a', 1]])],
        [{ object: { string: 'boolean' } }, { a: true }],
        [
          {
            union: [
              { Struct: {}, type: { enum: ['a'] }, x: 'number' },
              { Struct: {}, type: { enum: ['b'] }, y: 'string', on: 'boolean' },
            ],
            discriminator: 'type',
          },
          { type: 'b', y: 'why', on: true },
        ],
      ];
      for (const [definition, value] of cases) {
        const schema = define(definition, options);
        assert.deepEqual(roundTrip(schema, value), expected(schema, value), schema.toString());
      }
      const required = define('string', options);
      // A null root scalar travels as its presence byte, as the text wire writes null for it,
      // and is refused on decode where it is required.
      assert.deepEqual(toBinary(required, null), Uint8Array.of(0));
      assert.throws(() => fromBinary(required, Uint8Array.of(0)), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: '',
      });
      assert.throws(() => fromBinary(required, Uint8Array.of(2)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '',
      });
      assert.equal(fromBinary(define('?string', options), Uint8Array.of(0)), null);
    });

    it('should handle references, recursion, aliases, embedded schemas and the list', () => {
      const { User, Alias } = model(
        {
          Address: { Struct: {}, city: 'string' },
          User: { Struct: {}, home: 'Address', work: '?Address' },
          Alias: 'User',
        },
        options,
      );
      const value = { home: { city: 'Kyiv' } };
      assert.deepEqual(roundTrip(User, value), expected(User, value));
      assert.deepEqual(roundTrip(Alias, value), expected(Alias, value));
      assert.deepEqual(toBinary(Alias, value), toBinary(User, value));
      assert.throws(() => toBinary(User, { home: 1 }), {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: 'home',
        schema: 'User',
      });
      assert.throws(() => fromBinary(Alias, Uint8Array.of(1, 1, 128)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'home.city',
        schema: 'Alias',
      });
      const Node = named('Node', { value: 'number', kids: { array: 'Node' } }, options);
      const tree = {
        value: 1,
        kids: [
          { value: 2, kids: [] },
          { value: 3, kids: [{ value: 4, kids: [] }] },
        ],
      };
      assert.deepEqual(roundTrip(Node, tree), expected(Node, tree));
      assert.throws(() => toBinary(Node, { value: 1, kids: [{ value: 2, kids: [null] }] }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'kids[0].kids[0]',
      });
      // A schema without numbers reaches one that reads them.
      const { Outer } = model(
        {
          Inner: { Struct: {}, x: 'number' },
          Outer: { Struct: {}, inner: 'Inner', tag: 'string' },
        },
        options,
      );
      const outer = { inner: { x: 1.5 }, tag: 't' };
      assert.deepEqual(roundTrip(Outer, outer), expected(Outer, outer));
      const embedded = define({ id: 'number', home: Address }, options);
      const home = { id: 1, home: { city: 'Lviv' } };
      assert.deepEqual(roundTrip(embedded, home), expected(embedded, home));
      const users = [{ home: { city: 'A' } }, { home: { city: 'B' }, work: { city: 'C' } }];
      assert.deepEqual(roundTrip(User.list, users), expected(User.list, users));
      assert.throws(() => fromBinary(User.list, toBinary(User.list, users).subarray(0, 4)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '[0].home.city',
      });
    });

    it('should check the shapes the wire is built from on encode', () => {
      const S = define(
        {
          id: 'integer',
          address: { city: 'string', zip: '?string' },
          tags: { array: 'string' },
          orders: { array: { sku: 'string', qty: 'number' } },
          ids: { set: 'integer' },
          seen: { map: { string: 'date' } },
          prices: { object: { string: 'number' } },
          pair: ['number', 'string'],
          packet: {
            union: [
              { Struct: {}, type: { enum: ['call'] }, id: 'string' },
              { Struct: {}, type: { enum: ['event'] }, name: 'string' },
            ],
            discriminator: 'type',
          },
        },
        options,
      );
      const ok = {
        id: 1,
        address: { city: 'K' },
        tags: [],
        orders: [],
        ids: new Set(),
        seen: new Map(),
        prices: {},
        pair: [1, 'a'],
        packet: { type: 'call', id: '7' },
      };
      assert.deepEqual(roundTrip(S, ok), expected(S, ok));
      const cases = [
        [null, 'ALX_ERR_ENCODE_REQUIRED', ''],
        [[], 'ALX_ERR_ENCODE_OBJECT', ''],
        [{ ...ok, address: [] }, 'ALX_ERR_ENCODE_OBJECT', 'address'],
        [{ ...ok, tags: 'x' }, 'ALX_ERR_ENCODE_ARRAY', 'tags'],
        [{ ...ok, tags: ['a', null] }, 'ALX_ERR_ENCODE_TYPE', 'tags[1]'],
        [{ ...ok, orders: [null] }, 'ALX_ERR_ENCODE_TYPE', 'orders[0]'],
        [{ ...ok, orders: [{ sku: 'a', qty: 1 }, 5] }, 'ALX_ERR_ENCODE_OBJECT', 'orders[1]'],
        [{ ...ok, ids: 5 }, 'ALX_ERR_ENCODE_SET', 'ids'],
        [{ ...ok, seen: {} }, 'ALX_ERR_ENCODE_MAP', 'seen'],
        [{ ...ok, seen: new Map([['a', null]]) }, 'ALX_ERR_ENCODE_TYPE', 'seen[0]'],
        [{ ...ok, prices: [] }, 'ALX_ERR_ENCODE_OBJECT', 'prices'],
        [{ ...ok, prices: { a: 1, 'b c': null } }, 'ALX_ERR_ENCODE_TYPE', 'prices["b c"]'],
        [{ ...ok, pair: {} }, 'ALX_ERR_ENCODE_ARRAY', 'pair'],
        [{ ...ok, packet: 1 }, 'ALX_ERR_ENCODE_OBJECT', 'packet'],
        [{ ...ok, packet: { type: 'nope' } }, 'ALX_ERR_ENCODE_UNION', 'packet.type'],
      ];
      for (const [value, code, path] of cases) {
        assert.throws(
          () => toBinary(S, value),
          (error) => error instanceof EncodeError && error.code === code && error.path === path,
          `${code} at ${JSON.stringify(path)}`,
        );
      }
      // A trusted value of the wrong type is written as it is where the wire has a form for
      // it (a NaN for a number), as on the text wire; an integer slot holds a safe integer, since
      // an infinity would never end a varint and a fraction would read back as another number.
      assert.doesNotThrow(() => toBinary(S, { ...ok, pair: ['x', 'a'] }));
      for (const bad of ['x', Infinity, -Infinity, NaN, 2 ** 70, 1.5, -(2 ** 53)]) {
        assert.throws(
          () => toBinary(S, { ...ok, id: bad }),
          { code: 'ALX_ERR_ENCODE_TYPE', path: 'id' },
          `${bad}`,
        );
        assert.throws(
          () => toBinary(S, { ...ok, ids: new Set([1, bad]) }),
          { code: 'ALX_ERR_ENCODE_TYPE', path: 'ids[1]' },
          `${bad}`,
        );
      }
      // A string slot holds a string and a bytes slot a Uint8Array: the binary wire has no form
      // for anything else, where the text wire carries it as it is.
      const T = define(
        { s: 'string', y: 'bytes', m: { map: { string: 'number' } }, j: 'json', g: 'bigint' },
        options,
      );
      const fine = { s: 'x', y: new Uint8Array(1), m: new Map([['k', 1]]), j: null, g: 1n };
      assert.deepEqual(roundTrip(T, fine), expected(T, fine));
      assert.throws(() => toBinary(T, { ...fine, s: 1 }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 's',
      });
      assert.throws(() => toBinary(T, { ...fine, s: {} }), {
        message: 'Field "s" is not of expected type: string',
      });
      assert.throws(() => toBinary(T, { ...fine, y: 'AQ==' }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'y',
      });
      assert.throws(() => toBinary(T, { ...fine, m: new Map([[1, 1]]) }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'm[0]',
      });
      // What JSON has no text for travels as null, as on the text wire; a bigint slot takes a
      // trusted value's text.
      const loose = { ...fine, j: () => 1, g: 7 };
      assert.deepEqual(roundTrip(T, loose), { ...expected(T, { ...fine, g: 7 }), j: null });
    });

    it("should check the wire on decode, with paths and the schema's name", () => {
      const S = named(
        'Thing',
        {
          id: 'integer',
          role: { enum: ['a', 'b'] },
          on: 'boolean',
          at: 'date',
          big: 'bigint',
          address: { city: 'string' },
          tags: { array: 'string' },
          seen: { map: { string: '?date' } },
          notes: { object: { string: 'string' } },
          maybe: { array: '?integer' },
          'last?': 'number',
        },
        options,
      );
      const value = {
        id: 1,
        role: 'b',
        on: true,
        at: new Date(5),
        big: 12n,
        address: { city: 'K' },
        tags: ['a'],
        seen: new Map([['k', null]]),
        notes: { n: 'v' },
        maybe: [null, 2],
        last: 1.5,
      };
      const bytes = toBinary(S, value);
      assert.deepEqual(normalize(fromBinary(S, bytes)), expected(S, value));
      const edit = (fn) => {
        const copy = Uint8Array.from(bytes);
        fn(copy);
        return copy;
      };
      const header = bytes[0];
      // Positions: header 2 bytes, id, role, (on in the header), at, big (length + digits).
      const roleAt = 3;
      const check = (message, code, path) => {
        assert.throws(
          () => fromBinary(S, message),
          (error) =>
            error instanceof DecodeError &&
            error.code === code &&
            error.path === path &&
            error.schema === 'Thing',
          `${code} at ${JSON.stringify(path)}`,
        );
      };
      check(new Uint8Array(0), 'ALX_ERR_DECODE_STRUCTURE', '');
      check(bytes.subarray(0, 1), 'ALX_ERR_DECODE_STRUCTURE', '');
      check(bytes.subarray(0, bytes.length - 1), 'ALX_ERR_DECODE_STRUCTURE', 'last');
      check(
        edit((c) => (c[roleAt] = 2)),
        'ALX_ERR_DECODE_ENUM',
        'role',
      );
      check(
        edit((c) => (c[0] = header & ~1)),
        'ALX_ERR_DECODE_REQUIRED',
        'id',
      );
      check(
        edit((c) => (c[1] = 0)),
        'ALX_ERR_DECODE_REQUIRED',
        'notes',
      );
      assert.throws(() => fromBinary(S, 'text'), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '',
        schema: 'Thing',
      });
      assert.throws(() => fromBinary(S, [1]), { message: 'Value is not a Uint8Array' });
      // A message from another realm is still bytes.
      const foreign = vm.runInNewContext('new Uint8Array(bytes)', { bytes: Array.from(bytes) });
      assert.deepEqual(normalize(fromBinary(S, foreign)), expected(S, value));
      assert.deepEqual(normalize(fromBinary(S, Buffer.from(bytes))), expected(S, value));
      // Every truncation of a message of every kind is refused as a structure error, whatever
      // `validate` says: the structure of the wire is checked in every mode.
      const loose = new Schema('Thing', S, { ...options, validate: false });
      for (let cut = 0; cut < bytes.length; cut++) {
        for (const reader of [S, loose]) {
          assert.throws(
            () => fromBinary(reader, bytes.subarray(0, cut)),
            { name: 'DecodeError', code: 'ALX_ERR_DECODE_STRUCTURE' },
            `cut ${cut}, validate ${reader.validate}`,
          );
        }
      }
    });

    // The structure of the wire bounds every read and every count in both modes, so a message
    // of a few bytes cannot allocate past itself, loop for long or throw anything but a
    // DecodeError; a varint of more than eight bytes is refused rather than read as Infinity or
    // NaN, which no comparison would catch.
    it('should check the structure of the wire whatever validate says', () => {
      const LONG = [...new Array(150).fill(0x80), 0x00];
      const INFINITE = [...new Array(150).fill(0x81), 0x01];
      const varint = (n) => {
        const out = [];
        let u = n;
        while (u >= 0x80) {
          out.push((u & 0x7f) | 0x80);
          u = Math.floor(u / 0x80);
        }
        out.push(u);
        return out;
      };
      const kernelOf = kernel(RUNTIME.node);
      for (const validate of [true, false]) {
        const label = `validate ${validate}`;
        const rejects = (schema, bytes, path, code = 'ALX_ERR_DECODE_STRUCTURE') => {
          assert.throws(
            () => fromBinary(schema, Uint8Array.from(bytes)),
            { name: 'DecodeError', code, path },
            `${label}: ${code} at ${JSON.stringify(path)} for ${bytes.slice(0, 8)}`,
          );
        };
        const L = define({ items: { array: 'integer' } }, { ...options, validate });
        const [header] = toBinary(L, { items: [1] });
        rejects(L, [header, ...varint(2 ** 24)], 'items');
        rejects(L, [header, ...varint(2 ** 40)], 'items');
        rejects(L, [header, ...LONG, 1, 2, 3], 'items');
        rejects(L, [header, ...INFINITE], 'items');
        // A count past the bytes left is refused where it ends, before any item is read: the
        // offset is the byte after the count, though items follow it.
        const items = new Array(64).fill(0x02);
        const refusedAt = (bytes, offset) => {
          const refusal = { name: 'DecodeError', code: 'ALX_ERR_DECODE_STRUCTURE', offset };
          assert.throws(() => fromBinary(L, Uint8Array.from(bytes)), refusal, label);
        };
        refusedAt([header, ...varint(2 ** 24), ...items], 5);
        refusedAt([header, ...varint(2 ** 40), ...items], 7);
        refusedAt([header, ...varint(items.length + 1), ...items], 2);
        const N = define({ items: { array: '?integer' } }, { ...options, validate });
        rejects(N, [toBinary(N, { items: [1] })[0], ...varint(2 ** 24)], 'items');
        const T = define(
          { name: 'string', age: 'integer', y: 'bytes', j: 'json', g: 'bigint' },
          { ...options, validate },
        );
        const fine = { name: 'ab', age: 5, y: new Uint8Array(2), j: [1], g: 7n };
        const bytes = toBinary(T, fine);
        assert.deepEqual(normalize(fromBinary(T, bytes)), normalize(fine));
        const [head] = bytes;
        // A length of Infinity or NaN runs the string past the message.
        rejects(T, [head, ...LONG, 0x61, 0x62], 'name');
        rejects(T, [head, ...INFINITE], 'name');
        // An odd length of UTF-16 is no string of the wire.
        rejects(T, [head, (3 << 1) | 1, 0x61, 0x00, 0x62], 'name');
        // A bytes slot whose length runs past the message.
        const w = new kernelOf.Writer();
        w.u8(head);
        w.string('ab');
        w.svar(5);
        w.uvar(2 ** 30);
        rejects(T, Array.from(w.finish()), 'y');
        // The text of a json or a bigint slot must parse, in every mode.
        const broken = (patch) => {
          const v = new kernelOf.Writer();
          v.u8(head);
          v.string('ab');
          v.svar(5);
          v.raw(new Uint8Array(2));
          patch(v);
          return Array.from(v.finish());
        };
        rejects(
          T,
          broken((v) => v.string('{')),
          'j',
          'ALX_ERR_DECODE_JSON',
        );
        rejects(
          T,
          broken((v) => {
            v.string('[1]');
            v.string('1e3');
          }),
          'g',
          'ALX_ERR_DECODE_TYPE',
        );
        // The presence byte of a nullable value is 0 or 1.
        const M = define({ m: { map: { string: '?integer' } } }, { ...options, validate });
        const [mhead] = toBinary(M, { m: new Map([['k', 1]]) });
        rejects(M, [mhead, 1, 1 << 1, 0x6b, 2], 'm[0]');
        const D = define({ d: { object: { string: '?integer' } } }, { ...options, validate });
        const [dhead] = toBinary(D, { d: { k: 1 } });
        rejects(D, [dhead, 1, 1 << 1, 0x6b, 5], 'd.k');
        // An integer past the safe range is a value the wire cannot carry: rejects under
        // validation, read as the nearest double without it.
        const I = define({ n: 'integer' }, { ...options, validate });
        const big = new kernelOf.Writer();
        big.u8(toBinary(I, { n: 1 })[0]);
        big.svar(2 ** 54);
        if (validate) rejects(I, Array.from(big.finish()), 'n', 'ALX_ERR_DECODE_TYPE');
        else assert.equal(fromBinary(I, big.finish()).n, 2 ** 54, label);
        // A date and a flags mask convert through the type table: a mask with a word past 31
        // bits is rejects under validation and read as the text wire reads it without.
        const F = define({ f: { flags: ['a', 'b'] }, d: 'date' }, { ...options, validate });
        const fw = new kernelOf.Writer();
        fw.u8(toBinary(F, { f: { a: true }, d: new Date(0) })[0]);
        fw.uvar(2 ** 40);
        fw.svar(0);
        if (validate) rejects(F, Array.from(fw.finish()), 'f', 'ALX_ERR_DECODE_TYPE');
        else assert.deepEqual(fromBinary(F, fw.finish()).f, F.decode([2 ** 40, 0]).f, label);
        const dw = new kernelOf.Writer();
        dw.u8(toBinary(F, { f: { a: true }, d: new Date(0) })[0]);
        dw.uvar(1);
        dw.svar(8.64e15 + 1);
        if (validate) rejects(F, Array.from(dw.finish()), 'd', 'ALX_ERR_DECODE_TYPE');
        else assert.equal(fromBinary(F, dw.finish()).d.getTime(), NaN, label);
      }
    });

    it('should refuse a corrupted boolean, date, bigint, presence byte or tag', () => {
      const B = define({ b: { array: 'boolean' } }, options);
      assert.throws(() => fromBinary(B, Uint8Array.of(1, 1, 2)), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'b[0]',
      });
      const D = define({ d: { array: 'date' } }, options);
      const far = toBinary(D, { d: [new Date(8.64e15)] });
      assert.deepEqual(normalize(fromBinary(D, far)), expected(D, { d: [new Date(8.64e15)] }));
      const kernelOf = kernel(RUNTIME.node);
      const w = new kernelOf.Writer();
      w.u8(1);
      w.u8(1);
      w.svar(8.64e15 + 1);
      assert.throws(() => fromBinary(D, w.finish()), { code: 'ALX_ERR_DECODE_TYPE', path: 'd[0]' });
      const G = define({ g: { array: 'bigint' } }, options);
      w.reset();
      w.u8(1);
      w.u8(1);
      w.string('12x');
      assert.throws(() => fromBinary(G, w.finish()), { code: 'ALX_ERR_DECODE_TYPE', path: 'g[0]' });
      const M = define({ m: { map: { string: '?number' } } }, options);
      w.reset();
      w.u8(1);
      w.u8(1);
      w.string('k');
      w.u8(2);
      assert.throws(() => fromBinary(M, w.finish()), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'm[0]',
      });
      const U = define(
        {
          union: [
            { Struct: {}, type: { enum: ['a'] }, x: 'number' },
            { Struct: {}, type: { enum: ['b'] }, y: 'string' },
          ],
          discriminator: 'type',
        },
        options,
      );
      const Loose = define(U.source, { ...options, validate: false });
      for (const schema of [U, Loose]) {
        assert.throws(() => fromBinary(schema, Uint8Array.of(7)), {
          code: 'ALX_ERR_DECODE_UNION',
          path: 'type',
        });
      }
      const T = define({ t: ['number', '?string'] }, options);
      assert.throws(() => fromBinary(T, Uint8Array.of(1)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 't',
      });
      assert.throws(() => fromBinary(T, Uint8Array.of(1, 2)), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: 't[0]',
      });
      // A list of required items cannot be longer than the bytes left.
      const L = define({ l: { array: 'integer' } }, options);
      assert.throws(() => fromBinary(L, Uint8Array.of(1, 200)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'l',
      });
      // An enum past 256 values takes a varint.
      const E = define({ e: { enum: Array.from({ length: 300 }, (_, i) => `e${i}`) } }, options);
      assert.throws(() => fromBinary(E, Uint8Array.of(1, 0xff)), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'e',
      });
      assert.throws(() => fromBinary(E, Uint8Array.of(1, 0xff, 0x7f)), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'e',
      });
      // A presence bit set on a null field reads a null.
      const Z = define({ z: 'null', s: 'string' }, options);
      assert.deepEqual(fromBinary(Z, Uint8Array.of(3, 2, 65)), { z: null, s: 'A' });
    });

    it('should handle a union past 256 tag values, and boolean defaults', () => {
      const branch = (name, from, count, field) => ({
        Struct: {},
        type: { enum: Array.from({ length: count }, (_, i) => `${name}${from + i}`) },
        ...field,
      });
      const definition = {
        union: [branch('a', 0, 200, { x: 'number' }), branch('b', 200, 100, { y: 'string' })],
        discriminator: 'type',
      };
      for (const validate of [true, false]) {
        const W = define(definition, { ...options, validate });
        for (const value of [
          { type: 'a0', x: 1 },
          { type: 'a199', x: 2 },
          { type: 'b299', y: 'z' },
        ]) {
          assert.deepEqual(roundTrip(W, value), expected(W, value), value.type);
        }
        const tag = toBinary(W, { type: 'b299', y: 'z' }).subarray(0, 2);
        assert.deepEqual(tag, Uint8Array.of(0xab, 0x02));
        assert.throws(() => toBinary(W, { type: 'c' }), {
          code: 'ALX_ERR_ENCODE_UNION',
          path: 'type',
        });
        assert.throws(() => fromBinary(W, Uint8Array.of(0xac, 0x02)), {
          code: 'ALX_ERR_DECODE_UNION',
          path: 'type',
        });
        if (validate) {
          assert.throws(() => fromBinary(W, Uint8Array.of(0xab)), {
            code: 'ALX_ERR_DECODE_STRUCTURE',
            path: 'type',
          });
        }
      }
      const D = define(
        {
          on: { type: 'boolean', default: true },
          off: { type: 'boolean', default: false },
          n: 'number',
        },
        options,
      );
      assert.deepEqual(fromBinary(D, toBinary(D, { n: 1 })), { on: true, off: false, n: 1 });
      const set = { on: false, off: true, n: 1 };
      assert.deepEqual(fromBinary(D, toBinary(D, set)), set);
    });

    it('should trust the wire without validation', () => {
      const S = define(
        {
          role: { enum: ['a', 'b'] },
          many: { enum: Array.from({ length: 300 }, (_, i) => `e${i}`) },
          n: 'number',
          s: 'string',
        },
        { ...options, validate: false },
      );
      const value = { role: 'b', many: 'e299', n: 1.5, s: 'x' };
      assert.deepEqual(roundTrip(S, value), expected(S, value));
      const bytes = toBinary(S, value);
      bytes[1] = 9;
      assert.equal(fromBinary(S, bytes).role, undefined);
      const Wide = define(
        Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, '?string'])),
        { ...options, validate: false, sparse: true },
      );
      assert.deepEqual(
        roundTrip(Wide, { f0: 'a', f39: 'z' }),
        expected(Wide, { f0: 'a', f39: 'z' }),
      );
    });

    // A schema from resolve on the binary wire: the writer's bytes read into the
    // reader's shape as its text twin reads the writer's wire, and the reader's
    // objects written as the writer's wire, which the writer reads as it reads
    // what the text twin writes; the text wire is the oracle of both.
    it("should read the writer's bytes and write its own wire for a resolved schema", () => {
      const WIDE = Array.from({ length: 70 }, (_, i) => `n${i}`);
      const LONG = Array.from({ length: 300 }, (_, i) => `e${i}`);
      const text = (fn) => {
        const out = outcome(fn);
        return out.value === undefined ? out : { value: JSON.stringify(out.value) };
      };
      const twin = (resolved, writer, value) => {
        const label = `${resolved} ${JSON.stringify(normalize(value))}`;
        const got = text(() => fromBinary(resolved, toBinary(writer, value)));
        assert.deepEqual(
          got,
          text(() => resolved.decode(writer.encode(value))),
          label,
        );
        return got.value === undefined ? undefined : fromBinary(resolved, toBinary(writer, value));
      };
      const back = (resolved, writer, decoded) => {
        assert.deepEqual(
          text(() => fromBinary(writer, toBinary(resolved, decoded))),
          text(() => writer.decode(resolved.encode(decoded))),
          `${resolved} back`,
        );
      };
      for (const validate of [true, false]) {
        const reads = (definition, extra) => define(definition, { ...options, validate, ...extra });
        // Every bridge resolve makes, on the writer's form: an integer as a
        // bigint, an enum by value or as a string, a string as an enum, flags
        // by name, widened numbers; the reader's own fields at their defaults.
        const W1 = define(
          {
            n: 'integer',
            e: { enum: ['a', 'b', 'c'] },
            'f?': { enum: ['a', 'b'] },
            s: { enum: ['x', 'y'] },
            c: 'string',
            'k?': 'string',
            p: { flags: ['p', 'q', 'r'] },
            w: { flags: WIDE },
            big: { enum: LONG },
            d: { type: 'number', decimals: 2 },
            i: 'integer',
            'legacy?': 'string',
            on: 'boolean',
          },
          options,
        );
        const R1 = reads({
          email: { type: 'string', default: '' },
          big: { enum: LONG.slice(1) },
          i: 'number',
          d: 'number',
          w: { flags: [...WIDE.slice(5), 'extra'] },
          p: { flags: ['r', 'p', 'z'] },
          'k?': { enum: ['x'] },
          c: { enum: ['k', 'c'] },
          s: 'string',
          'f?': { enum: ['b'] },
          e: { enum: ['c', 'a'] },
          n: 'bigint',
          on: 'boolean',
        });
        const A1 = resolve(W1, R1);
        assert.equal(A1.backend, backend);
        const v1 = {
          n: -5,
          e: 'a',
          f: 'a',
          s: 'y',
          c: 'k',
          k: 'x',
          p: { q: true, r: true },
          w: { n0: true, n6: true, n69: true },
          big: 'e299',
          d: 1.25,
          i: 3,
          legacy: 'old',
          on: true,
        };
        const d1 = twin(A1, W1, v1);
        assert.deepEqual(Object.keys(d1), R1.keys);
        assert.equal(d1.n, -5n);
        assert.equal(d1.f, null);
        back(A1, W1, d1);
        back(A1, W1, { ...d1, k: 'zz', w: { n5: true, extra: true } });
        // A value the reader's enum lacks: null when optional, an error when
        // required; without validation the writer's value passes through.
        twin(A1, W1, { ...v1, k: 'zz' });
        twin(A1, W1, { ...v1, e: 'b' });
        twin(A1, W1, { ...v1, big: 'e0' });
        twin(A1, W1, { ...v1, c: 'zz' });
        // A value the reader has no use for is read in the writer's form and
        // dropped, a boolean of the header and a referenced record included; a
        // boolean only the writer has is a bit of the header too.
        const W2 = define(
          {
            'a?': { x: 'number' },
            'b?': 'boolean',
            'c?': 'string',
            'd?': 'number',
            'r?': Address,
            'l?': { array: 'integer' },
            'm?': { array: 'integer' },
            'u?': 'boolean',
            t: ['?string', 'number'],
            keep: 'integer',
          },
          options,
        );
        const R2 = reads({
          keep: 'integer',
          t: ['null', 'number'],
          m: { array: 'null' },
          l: 'null',
          r: 'null',
          d: 'null',
          c: 'null',
          b: 'null',
          a: 'null',
        });
        const A2 = resolve(W2, R2);
        const v2 = {
          a: { x: 1.5 },
          b: true,
          c: 'c',
          d: 2.5,
          r: { city: 'K' },
          l: [1, 2],
          m: [3],
          u: false,
          t: ['s', 3],
          keep: 1,
        };
        const d2 = twin(A2, W2, v2);
        assert.deepEqual(d2, {
          keep: 1,
          t: [null, 3],
          m: [null],
          l: null,
          r: null,
          d: null,
          c: null,
          b: null,
          a: null,
        });
        back(A2, W2, { ...d2, m: [] });
        // A value in a slot the reader drops travels as nothing, as null does.
        back(A2, W2, { ...d2, m: [], t: ['gone', 3] });
        twin(A2, W2, { t: [null, 3], keep: 2 });
        // A null item of a list the writer requires has no form.
        assert.throws(() => toBinary(A2, d2), { code: 'ALX_ERR_ENCODE_TYPE', path: 'm[0]' });
        // Collections of another optionality: the wire has the writer's, a null
        // where the reader requires a value is rejects as on the text wire.
        const W3 = define(
          {
            a: { array: '?integer' },
            m: { map: { string: '?string' } },
            o: { object: { string: '?number' } },
            s: { set: 'integer' },
            b: { array: 'integer' },
            q: { set: '?string' },
          },
          options,
        );
        const R3 = reads({
          a: { array: 'integer' },
          m: { map: { string: 'string' } },
          o: { object: { string: 'number' } },
          s: { array: 'integer' },
          b: { array: '?integer' },
          q: { array: '?string' },
        });
        const A3 = resolve(W3, R3);
        const v3 = {
          a: [1, 2],
          m: new Map([['k', 'v']]),
          o: { k: 1 },
          s: new Set([1]),
          b: [1],
          q: new Set(['x', null]),
        };
        const d3 = twin(A3, W3, v3);
        assert.deepEqual(normalize(d3), normalize({ ...v3, s: [1], q: ['x', null] }));
        back(A3, W3, d3);
        twin(A3, W3, { ...v3, a: [1, null] });
        twin(A3, W3, { ...v3, m: new Map([['k', null]]) });
        twin(A3, W3, { ...v3, o: { k: null } });
        assert.throws(() => toBinary(A3, { ...d3, b: [1, null] }), {
          code: 'ALX_ERR_ENCODE_TYPE',
          path: 'b[1]',
        });
        // A tuple: the writer's trailing elements the reader lacks are read and
        // dropped, the reader's the writer lacks follow at their defaults.
        const W4 = define({ t: ['number', 'string', '?boolean', 'string'] }, options);
        const R4 = reads({ t: ['number', '?string'] });
        const R5 = reads({ t: ['number', 'string', '?boolean', 'string', '?integer', '?string'] });
        for (const t of [
          [1, 's', true, 'z'],
          [1, 's', null, 'z'],
        ]) {
          const d4 = twin(resolve(W4, R4), W4, { t });
          assert.deepEqual(d4, { t: [1, 's'] });
          back(resolve(W4, R4), W4, d4);
          const d5 = twin(resolve(W4, R5), W4, { t });
          assert.deepEqual(d5, { t: [...t, null, null] });
          back(resolve(W4, R5), W4, d5);
        }
        // A union: branches pair up by value, in the reader's shape; a value
        // the reader dropped, or a writer branch it has no values of, is an
        // error either way.
        const branch = (fields) => ({ Struct: {}, ...fields });
        const W6 = define(
          {
            union: [
              branch({ k: { enum: ['d'] }, w: 'string' }),
              branch({ k: { enum: ['a', 'b'] }, x: 'number' }),
              branch({ k: { enum: ['c'] }, y: 'string', on: 'boolean' }),
            ],
            discriminator: 'k',
          },
          options,
        );
        const R6 = reads({
          union: [
            branch({ on: 'boolean', 'z?': 'string', y: 'string', k: { enum: ['c'] } }),
            branch({ x: 'number', k: { enum: ['a'] } }),
          ],
          discriminator: 'k',
        });
        const A6 = resolve(W6, R6);
        const d6 = twin(A6, W6, { k: 'a', x: 1 });
        assert.deepEqual(Object.keys(d6), ['x', 'k']);
        back(A6, W6, d6);
        const d7 = twin(A6, W6, { k: 'c', y: 'y', on: true });
        assert.deepEqual(d7, { on: true, z: null, y: 'y', k: 'c' });
        back(A6, W6, d7);
        twin(A6, W6, { k: 'b', x: 2 });
        twin(A6, W6, { k: 'd', w: 'w' });
        assert.throws(() => toBinary(A6, { k: 'b', x: 2 }), {
          code: 'ALX_ERR_ENCODE_UNION',
          path: 'k',
        });
        assert.throws(() => toBinary(A6, { k: 'q' }), { code: 'ALX_ERR_ENCODE_UNION', path: 'k' });
        // Root scalars, bridged or dropped.
        const W7 = define('integer', options);
        const A7 = resolve(W7, reads('bigint'));
        assert.equal(twin(A7, W7, 5), 5n);
        back(A7, W7, 5n);
        twin(A7, W7, null);
        const W8 = define('?string', options);
        const A8 = resolve(W8, reads('?null'));
        assert.equal(twin(A8, W8, 'gone'), null);
        back(A8, W8, null);
        // A recursion inside a resolved plan calls the codec compiled for it,
        // once however many places reach it; the list of the records too.
        const entities = (key) => ({
          Outer: { Struct: {}, a: 'A', b: 'A' },
          A: { Struct: {}, [key]: 'string', next: '?A', 'n?': 'number' },
        });
        const W9 = model(entities('v'), options).Outer;
        const R9 = model(entities('w'), { ...options, validate }).Outer;
        const A9 = resolve(W9, R9, { aliases: { 'a.w': 'v' } });
        const tree = { a: { v: 'x', next: { v: 'y', n: 1.5 } }, b: { v: 'z' } };
        const d9 = twin(A9, W9, tree);
        assert.deepEqual(d9, {
          a: { w: 'x', next: { w: 'y', next: null, n: 1.5 }, n: null },
          b: { w: 'z', next: null, n: null },
        });
        back(A9, W9, d9);
        assert.deepEqual(toBinary(A9, d9), toBinary(W9, tree));
        twin(A9.list, W9.list, [tree, tree]);
        if (!validate) continue;
        assert.throws(() => fromBinary(A9, toBinary(W9, tree).subarray(0, 3)), {
          code: 'ALX_ERR_DECODE_STRUCTURE',
          path: 'a.w',
          schema: 'Outer',
        });
      }
    });
  });
}

describe('Binary', () => {
  it('should write the same bytes on both backends on random schemas and read what the schema decodes', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { definition, value, random } = generate(seed);
      const schemas = BACKENDS.map(([, options]) => define(definition, options));
      const bytes = schemas.map((schema) => toBinary(schema, value));
      assert.deepEqual(bytes[1], bytes[0], `seed ${seed}`);
      const want = expected(schemas[0], value);
      // Without validation the same bytes read the same, a truncated message is still rejects
      // and corrupted bytes give a value or a DecodeError, the same on both backends.
      const loosened = BACKENDS.map(([, options]) =>
        define(definition, { ...options, validate: false }),
      );
      for (const loose of loosened) {
        assert.deepEqual(toBinary(loose, value), bytes[0], `seed ${seed}`);
        assert.deepEqual(normalize(fromBinary(loose, bytes[0])), want, `seed ${seed}`);
        for (let cut = 0; cut < bytes[0].length; cut++) {
          assert.throws(
            () => fromBinary(loose, bytes[0].subarray(0, cut)),
            { name: 'DecodeError', code: 'ALX_ERR_DECODE_STRUCTURE' },
            `seed ${seed}, truncated at ${cut} without validation`,
          );
        }
      }
      for (let i = 0; i < 12; i++) {
        const bad = corruptBytes(bytes[0], random);
        const outcomes = loosened.map((schema) => outcome(() => fromBinary(schema, bad)));
        assert.deepEqual(outcomes[1], outcomes[0], `seed ${seed}, loose corrupted bytes ${i}`);
        assert.ok(
          outcomes[0].value !== undefined || outcomes[0].name === 'DecodeError',
          `seed ${seed}, loose corrupted bytes ${i}: ${outcomes[0].message}`,
        );
      }
      for (const schema of schemas) {
        assert.deepEqual(normalize(fromBinary(schema, bytes[0])), want, `seed ${seed}`);
        for (let cut = 0; cut < bytes[0].length; cut++) {
          assert.throws(
            () => fromBinary(schema, bytes[0].subarray(0, cut)),
            { name: 'DecodeError', code: 'ALX_ERR_DECODE_STRUCTURE' },
            `seed ${seed}, truncated at ${cut} of ${bytes[0].length}`,
          );
        }
      }
      for (let i = 0; i < 6; i++) {
        const bad = corrupt(value, random);
        const outcomes = schemas.map((schema) => outcome(() => toBinary(schema, bad)));
        assert.deepEqual(outcomes[1], outcomes[0], `seed ${seed}, corrupted value ${i}`);
      }
      for (let i = 0; i < 12; i++) {
        const bad = corruptBytes(bytes[0], random);
        const outcomes = schemas.map((schema) => outcome(() => fromBinary(schema, bad)));
        assert.deepEqual(outcomes[1], outcomes[0], `seed ${seed}, corrupted bytes ${i}`);
      }
    }
  });

  // The random schemas against a mutated reader (renamed through aliases,
  // dropped, shuffled, extended), as parity.test.js checks the text wire: both
  // backends read the writer's bytes into what the text twin decodes, in the
  // same key order, write the same bytes for the reader's objects, which the
  // writer reads as it reads the text twin's wire, and agree on corrupted
  // values and bytes.
  it('should agree on both backends on resolved schemas, with the text wire as the oracle', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { definition, value, random } = generate(seed);
      const { reader, aliases } = mutate(definition, random);
      for (const validate of [true, false]) {
        const label = `seed ${seed} validate ${validate}`;
        const sides = BACKENDS.map(([, options]) => {
          const writer = define(definition, options);
          const read = define(reader, { ...options, validate });
          return { writer, resolved: resolve(writer, read, { aliases }) };
        });
        const [A, B] = sides.map((side) => side.resolved);
        const W = sides[0].writer;
        const bytes = toBinary(W, value);
        const decoded = fromBinary(A, bytes);
        const twin = JSON.stringify(normalize(A.decode(W.encode(value))));
        assert.equal(JSON.stringify(normalize(decoded)), twin, label);
        assert.equal(JSON.stringify(normalize(fromBinary(B, bytes))), twin, label);
        assert.deepEqual(Object.keys(decoded), A.keys, label);
        const back = toBinary(A, decoded);
        assert.deepEqual(toBinary(B, decoded), back, label);
        assert.deepEqual(
          outcome(() => fromBinary(W, back)),
          outcome(() => W.decode(A.encode(decoded))),
          label,
        );
        for (let i = 0; i < 4; i++) {
          const bad = corrupt(decoded, random);
          assert.deepEqual(
            outcome(() => toBinary(B, bad)),
            outcome(() => toBinary(A, bad)),
            `${label}, corrupted value ${i}`,
          );
        }
        // Only a validated schema bounds what corrupted bytes make it read.
        if (!validate) continue;
        for (let cut = 0; cut < bytes.length; cut++) {
          assert.throws(
            () => fromBinary(A, bytes.subarray(0, cut)),
            { name: 'DecodeError', code: 'ALX_ERR_DECODE_STRUCTURE' },
            `${label} ${cut}`,
          );
        }
        for (let i = 0; i < 8; i++) {
          const bad = corruptBytes(bytes, random);
          assert.deepEqual(
            outcome(() => fromBinary(B, bad)),
            outcome(() => fromBinary(A, bad)),
            `${label}, corrupted bytes ${i}`,
          );
        }
      }
    }
  });

  it('should give no binary form to what the text wire shapes with its own options', () => {
    const cases = [
      [{ tags: { array: 'string' } }, { intern: ['tags[]'] }, 'an interned string', 'tags[]'],
      [{ ids: { array: 'integer' } }, { delta: ['ids'] }, 'a list of differences', 'ids'],
      [
        { items: { array: { a: 'number' } } },
        { layout: { items: 'columns' } },
        'the columns layout',
        'items',
      ],
      [{ array: { a: 'number' } }, { layout: 'flat' }, 'the flat layout', ''],
      [{ pair: ['number', 'string'] }, { intern: ['pair[1]'] }, 'an interned string', 'pair[1]'],
      [
        { scores: { object: { string: 'string' } } },
        { intern: ['scores{}'] },
        'an interned string',
        'scores{}',
      ],
      [
        { seen: { map: { string: 'string' } } },
        { intern: ['seen{}'] },
        'an interned string',
        'seen{}',
      ],
      [
        {
          union: [
            { Struct: {}, type: { enum: ['a'] }, name: 'string' },
            { Struct: {}, type: { enum: ['b'] }, y: 'string' },
          ],
          discriminator: 'type',
        },
        { intern: ['[0].name'] },
        'an interned string',
        '[0].name',
      ],
      [
        { 'a.b': { array: { array: 'string' } } },
        { intern: ['["a.b"][][]'] },
        'an interned string',
        '["a.b"][][]',
      ],
      [
        { outer: { 'a.b': 'string', c: 'string' } },
        { intern: ['outer["a.b"]'] },
        'an interned string',
        'outer["a.b"]',
      ],
    ];
    for (const [definition, options, what, path] of cases) {
      const schema = named('S', definition, options);
      assert.throws(
        () => toBinary(schema, {}),
        (error) =>
          error instanceof SchemaDefinitionError &&
          error.code === 'ALX_ERR_NO_BINARY_FORM' &&
          error.schema === 'S' &&
          error.field === path &&
          error.message ===
            `The binary wire has no form for ${what}${path === '' ? '' : ` at "${path}"`}`,
        `${what} at ${JSON.stringify(path)}`,
      );
      assert.throws(() => fromBinary(schema, new Uint8Array(1)), {
        code: 'ALX_ERR_NO_BINARY_FORM',
      });
    }
    // A resolved schema reads the writer's wire: what that has no form for is
    // rejects too, a value the reader drops and a collection in a layout of its
    // own included.
    const Old = named('Old', { s: 'string', items: { array: { a: 'number' } } }, { intern: ['s'] });
    const New = define({ s: 'null', items: { array: { a: 'number' } } });
    assert.throws(() => toBinary(resolve(Old, New), {}), {
      code: 'ALX_ERR_NO_BINARY_FORM',
      message: 'The binary wire has no form for an interned string at "s"',
    });
    const Laid = define({ items: { array: { a: 'number' } } }, { layout: { items: 'columns' } });
    assert.throws(() => toBinary(resolve(Laid, New), {}), {
      message: 'The binary wire has no form for the columns layout at "items"',
    });
    assert.throws(() => toBinary({}, 1), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
    assert.throws(() => fromBinary(null, new Uint8Array(1)), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
  });

  it('should install toBinary and fromBinary as non-enumerable methods, once, on register', () => {
    const User = define({ id: 'number', name: '?string' });
    assert.equal(User.toBinary, undefined);
    register();
    register();
    assert.deepEqual(Object.keys(User), [
      'name',
      'snapshot',
      'source',
      'keys',
      'backend',
      'layout',
    ]);
    assert.ok(!Object.keys(Schema.prototype).includes('toBinary'));
    const bytes = User.toBinary({ id: 1 });
    assert.deepEqual(User.fromBinary(bytes), { id: 1, name: null });
    assert.deepEqual(User.list.fromBinary(User.list.toBinary([{ id: 2 }])), [
      { id: 2, name: null },
    ]);
  });

  it('should fall back to closures where the runtime refuses generated code, unless asked for', () => {
    const { compile } = codegen;
    codegen.compile = () => {
      throw new EvalError('blocked');
    };
    try {
      const auto = define({ id: 'number' });
      assert.equal(auto.backend, 'codegen');
      assert.deepEqual(fromBinary(auto, toBinary(auto, { id: 1 })), { id: 1 });
      // The error that made generated code fall back is kept on the entry.
      assert.ok(auto[BINARY].fallback instanceof EvalError);
      const forced = define({ id: 'number' }, { codegen: true });
      assert.throws(() => toBinary(forced, { id: 1 }), { name: 'EvalError', message: 'blocked' });
      // A schema left without a codec keeps the error, and throws it again rather
      // than calling a codec it does not have.
      const first = outcome(() => toBinary(forced, { id: 1 }));
      assert.equal(first.name, 'EvalError');
      assert.equal(forced[BINARY].error, forced[BINARY].error);
      assert.throws(() => fromBinary(forced, Uint8Array.of(1)), {
        name: 'EvalError',
        message: 'blocked',
      });
      const { build } = closuresBackend;
      closuresBackend.build = () => {
        throw new Error('boom');
      };
      let broken = null;
      try {
        broken = define({ id: 'number' });
        assert.throws(() => toBinary(broken, { id: 1 }), { message: 'boom' });
      } finally {
        closuresBackend.build = build;
      }
      assert.throws(() => toBinary(broken, { id: 1 }), { message: 'boom' });
      assert.equal(broken[BINARY].write, null);
      // The codecs of a resolved plan's inner recursions fall back with it.
      const entities = (key) => ({
        Outer: { Struct: {}, a: 'A' },
        A: { Struct: {}, [key]: 'string', next: '?A' },
      });
      const W = model(entities('v')).Outer;
      const resolved = resolve(W, model(entities('w')).Outer, { aliases: { 'a.w': 'v' } });
      assert.equal(resolved.backend, 'codegen');
      const tree = { a: { v: 'x', next: { v: 'y' } } };
      assert.deepEqual(fromBinary(resolved, toBinary(W, tree)), {
        a: { w: 'x', next: { w: 'y', next: null } },
      });
      const asked = resolve(W, model(entities('w'), { codegen: true }).Outer, {
        aliases: { 'a.w': 'v' },
      });
      assert.throws(() => toBinary(asked, tree), { name: 'EvalError', message: 'blocked' });
    } finally {
      codegen.compile = compile;
    }
  });

  it('should take a writer and a reader of its own for a call made while the schema is encoding', () => {
    const S = define({ j: 'json', n: 'number' });
    const other = { j: 'other', n: 2 };
    const expectedOther = toBinary(S, other);
    let inner = null;
    const value = {
      j: {
        toJSON() {
          inner = [toBinary(S, other), fromBinary(S, expectedOther)];
          return 'outer';
        },
      },
      n: 1,
    };
    const bytes = toBinary(S, value);
    assert.deepEqual(fromBinary(S, bytes), { j: 'outer', n: 1 });
    assert.deepEqual(inner[0], expectedOther);
    assert.deepEqual(inner[1], other);
  });
});

for (const [backend, options] of BACKENDS) {
  describe(`Binary (${backend})`, () => {
    it('should give the golden bytes for the cases of the wire and read them back', () => {
      for (const item of CASES) {
        const schema = define(item.definition, { ...item.options, ...options });
        const bytes = toBinary(schema, item.value);
        assert.equal(Buffer.from(bytes).toString('base64'), GOLDEN.cases[item.name], item.name);
        assert.deepEqual(
          normalize(fromBinary(schema, Buffer.from(GOLDEN.cases[item.name], 'base64'))),
          expected(schema, item.value),
          item.name,
        );
      }
      for (const vector of VECTORS) {
        if (refused(vector.options)) continue;
        const schema = define(vector.definition, { ...vector.options, ...options });
        const golden = Buffer.from(GOLDEN.vectors[vector.name], 'base64');
        assert.deepEqual(normalize(fromBinary(schema, golden)), expected(schema, vector.value));
      }
    });

    // A payload nested deeper than the stack is a depth error on both wires, as
    // on the text wire, without `maxDepth`; the message tells no offset, since
    // the engine, not the reader, refused it.
    it('should refuse a payload deeper than the stack, as the text wire refuses it', () => {
      const { Node } = model({ Node: { Struct: {}, v: 'integer', next: '?Node' } }, options);
      const levels = 200_000;
      const value = { v: 1, next: null };
      let tail = value;
      for (let i = 1; i < levels; i++) {
        tail.next = { v: 1, next: null };
        tail = tail.next;
      }
      assert.deepEqual(
        failure(() => toBinary(Node, value)),
        failure(() => Node.encode(value)),
      );
      assert.equal(failure(() => toBinary(Node, value)).code, 'ALX_ERR_ENCODE_DEPTH');
      // The message such a value would give: a header of both fields and v at every level.
      const bytes = new Uint8Array(levels * 2);
      for (let i = 0; i < levels; i++) {
        bytes[i * 2] = i === levels - 1 ? 1 : 3;
        bytes[i * 2 + 1] = 2;
      }
      assert.deepEqual(
        offsetOf(() => fromBinary(Node, bytes)),
        ['ALX_ERR_DECODE_STRUCTURE', undefined],
      );
      assert.equal(failure(() => fromBinary(Node, bytes)).message, 'Value is nested too deeply');
    });
  });
}

describe('Binary', () => {
  it('should keep the refusal of a schema that reaches one with no binary form, as of one that reaches it', () => {
    // In automatic mode too, where the refusal is no reason to fall back.
    for (const [backend, options] of [...BACKENDS, ['automatic', {}]]) {
      const { A, C } = model(
        {
          A: { Struct: {}, c: '?C', tags: { array: 'string' } },
          C: { Struct: {}, a: '?A' },
        },
        { ...options, entities: { A: { intern: ['tags[]'] } } },
      );
      const refusal = { name: 'SchemaDefinitionError', code: 'ALX_ERR_NO_BINARY_FORM' };
      assert.throws(() => toBinary(A, { tags: [] }), refusal, backend);
      // C reaches A through a slot: its own build fails on A's refusal, which it
      // keeps rather than falling back to a codec it cannot have, and throws
      // again on every call instead of calling through a broken entry.
      assert.throws(() => toBinary(C, { a: null }), refusal, backend);
      assert.throws(() => toBinary(C, { a: null }), refusal, backend);
      assert.throws(() => fromBinary(C, Uint8Array.of(0)), refusal, backend);
      assert.equal(C[BINARY].write, null, backend);
      assert.ok(C[BINARY].error instanceof SchemaDefinitionError, backend);
      assert.equal(A[BINARY], undefined, backend);
    }
  });

  it('should read a message whole, and say where it broke in a DecodeError', () => {
    for (const [backend, options] of BACKENDS) {
      const definition = { i: 'integer', role: { enum: ['a', 'b'] }, s: 'string' };
      const S = define(definition, options);
      const bytes = toBinary(S, { i: 1, role: 'b', s: 'hi' });
      // Nothing follows a message: a byte past it is an error, in every mode.
      for (const validate of [true, false]) {
        const R = define(definition, { ...options, validate });
        assert.deepEqual(
          outcome(() => fromBinary(R, Uint8Array.of(...bytes, 99))),
          {
            name: 'DecodeError',
            code: 'ALX_ERR_DECODE_EXTRA',
            path: '',
            message: 'Value has extra elements',
            schema: '',
          },
          `${backend} validate ${validate}`,
        );
        assert.deepEqual(normalize(fromBinary(R, bytes)), { i: 1, role: 'b', s: 'hi' });
      }
      // `offset` is where the reader stood when it refused the message: the
      // start of the slot that did not fit (the length byte of a cut string),
      // the byte after a wrong value, the end of the message before a byte past it.
      assert.deepEqual(
        offsetOf(() => fromBinary(S, Uint8Array.of(...bytes, 99))),
        ['ALX_ERR_DECODE_EXTRA', bytes.length],
      );
      for (let cut = 0; cut < bytes.length; cut++) {
        const [code, offset] = offsetOf(() => fromBinary(S, bytes.subarray(0, cut)));
        assert.equal(code, 'ALX_ERR_DECODE_STRUCTURE', `${backend} cut ${cut}`);
        assert.ok(Number.isInteger(offset) && offset <= cut, `${backend} cut ${cut}: ${offset}`);
      }
      assert.deepEqual(
        offsetOf(() => fromBinary(S, bytes.subarray(0, 4))),
        ['ALX_ERR_DECODE_STRUCTURE', 3],
      );
      assert.deepEqual(
        offsetOf(() => fromBinary(S, bytes.subarray(0, 1))),
        ['ALX_ERR_DECODE_STRUCTURE', 1],
      );
      const wrong = Uint8Array.from(bytes);
      wrong[2] = 7;
      assert.deepEqual(
        offsetOf(() => fromBinary(S, wrong)),
        ['ALX_ERR_DECODE_ENUM', 3],
        backend,
      );
      // Not for what is no message at all.
      assert.deepEqual(
        offsetOf(() => fromBinary(S, 'text')),
        ['ALX_ERR_DECODE_STRUCTURE', undefined],
      );
      // The generated source is reachable through the entry, for debugging; a
      // closures codec has none.
      const { source } = S[BINARY];
      if (backend === 'codegen') assert.match(source, /function write\(w,v\)/);
      else assert.equal(source, undefined);
    }
  });

  it("should make a schema's writer and reader on its first call of its own, and let a message go", () => {
    const { Inner, Outer } = model({
      Inner: { Struct: {}, n: 'number' },
      Outer: { Struct: {}, in: 'Inner' },
    });
    const bytes = toBinary(Outer, { in: { n: 1 } });
    // Inner is reached through a slot: it writes and reads through Outer's.
    assert.equal(Inner[BINARY].writer, null);
    assert.equal(Inner[BINARY].reader, null);
    assert.notEqual(Outer[BINARY].writer, null);
    assert.equal(Outer[BINARY].reader, null);
    assert.deepEqual(fromBinary(Outer, bytes), { in: { n: 1 } });
    assert.equal(Outer[BINARY].reader.bytes, null);
    assert.equal(Outer[BINARY].reader.view, null);
    assert.throws(() => fromBinary(Outer, bytes.subarray(0, 1)), {
      name: 'DecodeError',
      code: 'ALX_ERR_DECODE_STRUCTURE',
    });
    assert.equal(Outer[BINARY].reader.bytes, null);
    // A buffer grown past a mebibyte for one message is let go after it; a
    // smaller one is kept for the next.
    const Big = define({ s: 'string' });
    toBinary(Big, { s: 'x'.repeat(2 ** 21) });
    assert.equal(Big[BINARY].writer.bytes.length, 1024);
    toBinary(Big, { s: 'x'.repeat(100_000) });
    const kept = Big[BINARY].writer.bytes.length;
    assert.ok(kept > 200_000 && kept <= 2 ** 20, `${kept}`);
    toBinary(Big, { s: 'y' });
    assert.equal(Big[BINARY].writer.bytes.length, kept);
  });

  // `maxDepth` counts the levels of a recursion on the binary wire as it does on
  // the text wire: the same count, so both refuse a payload at the same depth,
  // on either backend, through a list and through a resolved plan's own
  // recursions too.
  it('should refuse a payload at the depth the text wire does with maxDepth', () => {
    const chain = (n) => (n === 0 ? null : { v: n, next: chain(n - 1) });
    const entities = (key) => ({ Node: { Struct: {}, [key]: 'integer', next: '?Node' } });
    for (const [backend, options] of BACKENDS) {
      const { Node } = model(entities('v'), { ...options, maxDepth: 3 });
      const { Node: Free } = model(entities('v'), options);
      const Read = resolve(Free, model(entities('w'), { ...options, maxDepth: 3 }).Node, {
        aliases: { w: 'v' },
      });
      for (let n = 1; n <= 5; n++) {
        const value = chain(n);
        const label = `${backend} depth ${n}`;
        assert.deepEqual(
          failure(() => toBinary(Node, value)),
          failure(() => Node.encode(value)),
          label,
        );
        const bytes = toBinary(Free, value);
        assert.deepEqual(
          failure(() => fromBinary(Node, bytes)),
          failure(() => Node.decode(Free.encode(value))),
          label,
        );
        assert.deepEqual(
          failure(() => fromBinary(Node.list, toBinary(Free.list, [value]))),
          failure(() => Node.list.decode(Free.list.encode([value]))),
          label,
        );
        assert.deepEqual(
          failure(() => fromBinary(Read, bytes)),
          failure(() => Read.decode(Free.encode(value))),
          `${label} resolved`,
        );
        const renamed = JSON.parse(JSON.stringify(value).replaceAll('"v"', '"w"'));
        assert.deepEqual(
          failure(() => toBinary(Read, renamed)),
          failure(() => Read.encode(renamed)),
          `${label} resolved`,
        );
      }
      assert.equal(
        failure(() => toBinary(Node, chain(3))),
        'ok',
        backend,
      );
      assert.equal(failure(() => toBinary(Node, chain(4))).code, 'ALX_ERR_ENCODE_DEPTH', backend);
    }
  });

  // A short message is copied into a buffer of the reader's, whose DataView is
  // made once, and its float64s read there; a longer one gets a view of its own:
  // making a view costs about as much as reading sixteen doubles through one.
  // Both read every double, at any offset of a buffer, and a message without
  // numbers never gets a view.
  it("should read a short message through the reader's own buffer, a long one through a view of it", () => {
    const { Writer, Reader } = kernel(RUNTIME.node);
    const doubles = [
      1.5,
      0,
      -0,
      -2.25,
      NaN,
      Infinity,
      -Infinity,
      5e-324,
      Number.MAX_VALUE,
      Math.PI,
      2 ** 53,
      -1e-300,
    ];
    // At an odd offset of a larger buffer, as a message cut out of a frame is.
    const message = (count) => {
      const w = new Writer();
      for (let i = 0; i < count; i++) w.f64(doubles[i % doubles.length]);
      const bytes = w.finish();
      const frame = new Uint8Array(bytes.length + 3);
      frame.set(bytes, 3);
      return frame.subarray(3);
    };
    const r = new Reader();
    let copied = null;
    for (const count of [1, 12, 16, 17, 40, 2]) {
      const bytes = message(count);
      r.reset(bytes, true);
      const own = bytes.length <= 128;
      assert.equal(r.view.buffer === bytes.buffer, !own, `${count} doubles`);
      // The reader's buffer and its view are made once.
      if (own) {
        if (copied === null) copied = r.view;
        assert.equal(r.view, copied, `${count} doubles`);
      }
      for (let i = 0; i < count; i++) {
        assert.ok(Object.is(r.f64(), doubles[i % doubles.length]), `${count} doubles: ${i}`);
      }
      assert.equal(r.pos, r.end);
    }
    assert.equal(new Reader().reset(message(40), false).view, null);
    assert.equal(new Reader().reset(message(1), false).view, null);
  });
});

// `strings: 'utf8'`: a string past 21 characters written as UTF-8 where that is
// no longer than UTF-16, which every reader reads; the option is the writer's,
// and the schema the message is written for decides for every string of it.
const UTF8_CASES = CASES.concat(STRING_CASES);

// Strings past 21 characters and the form the option gives each: UTF-8 unless
// UTF-16 is shorter (three bytes a character) or the only one (a lone surrogate).
const LONG_TEXTS = [
  ['x'.repeat(22), 'utf8'],
  ['b1f0c9d2-4c1a-4a56-9d7e-2f3a4b5c6d7e', 'utf8'],
  ['x'.repeat(63), 'utf8'],
  ['x'.repeat(64), 'utf8'],
  [`ы${'x'.repeat(40)}`, 'utf8'],
  [`x${'ы'.repeat(40)}`, 'utf8'],
  ['ы'.repeat(40), 'utf8'],
  ['déjà vu '.repeat(9), 'utf8'],
  ['😀'.repeat(12), 'utf8'],
  ['€'.repeat(30), 'utf16'],
  ['漢字かな交じり文'.repeat(10), 'utf16'],
  ['สวัสดีชาวโลก'.repeat(5), 'utf16'],
  [`${'漢'.repeat(20)}${'x'.repeat(20)}`, 'utf8'],
  [`${'漢'.repeat(21)}${'x'.repeat(20)}`, 'utf16'],
  [`${'x'.repeat(30)}${LONE}`, 'utf16'],
  [`${'x'.repeat(30)}${LOW}x`, 'utf16'],
  [`${'x'.repeat(30)}${LONE}x`, 'utf16'],
  ['Шановні студенти!'.repeat(60), 'utf8'],
  ['a'.repeat(8191), 'utf8'],
  ['a'.repeat(8192), 'utf8'],
];

// The long strings the random values lack, in place of the short ones that are
// no value of an enum.
const STRETCHED = new Map([
  ['Олена', 'Олена '.repeat(10)],
  ['with "quotes"', 'déjà vu '.repeat(9)],
  ['new\nline', '漢字かな交'.repeat(8)],
  [String.fromCharCode(0x2028), `${'x'.repeat(30)}${LONE}`],
]);

const stretch = (value) => {
  if (typeof value === 'string') return STRETCHED.has(value) ? STRETCHED.get(value) : value;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(stretch);
  if (value instanceof Set) return new Set(Array.from(value, stretch));
  if (value instanceof Map) {
    return new Map(Array.from(value, (entry) => [stretch(entry[0]), stretch(entry[1])]));
  }
  return Object.fromEntries(Object.keys(value).map((key) => [key, stretch(value[key])]));
};

for (const [backend, options] of BACKENDS) {
  describe(`Binary, strings: 'utf8' (${backend})`, () => {
    const definition = { text: 'string', more: '?string' };
    const utf8 = define(definition, { ...options, strings: 'utf8' });
    const utf16 = define(definition, options);

    it('should give the golden bytes for the cases of the option, read by every schema', () => {
      for (const item of UTF8_CASES) {
        const own = define(item.definition, { ...item.options, ...options, strings: 'utf8' });
        const plain = define(item.definition, { ...item.options, ...options });
        assert.equal(own.backend, backend);
        const bytes = toBinary(own, item.value);
        assert.equal(
          Buffer.from(bytes).toString('base64'),
          GOLDEN_UTF8.cases[item.name],
          item.name,
        );
        const golden = Buffer.from(GOLDEN_UTF8.cases[item.name], 'base64');
        for (const schema of [own, plain]) {
          assert.deepEqual(
            normalize(fromBinary(schema, golden)),
            expected(plain, item.value),
            item.name,
          );
        }
        assert.ok(bytes.length <= toBinary(plain, item.value).length, item.name);
      }
    });

    it('should write the shorter of the two forms, and UTF-16 for a lone surrogate', () => {
      for (const [text, form] of LONG_TEXTS) {
        const value = { text, more: text };
        const name = JSON.stringify(text).slice(0, 30);
        const bytes = toBinary(utf8, value);
        assert.deepEqual(fromBinary(utf8, bytes), value, name);
        assert.deepEqual(fromBinary(utf16, bytes), value, name);
        assert.deepEqual(fromBinary(utf8, toBinary(utf16, value)), value, name);
        const plain = toBinary(utf16, value);
        if (form === 'utf16') assert.deepEqual(bytes, plain, name);
        else {
          const size = Buffer.byteLength(text, 'utf8');
          // The length of a varint: the doubled size in groups of seven bits.
          const prefix = Math.ceil((size * 2).toString(2).length / 7);
          assert.equal(bytes.length, 1 + 2 * (prefix + size), name);
          assert.ok(bytes.length <= plain.length, name);
        }
      }
    });

    it("should write a reached schema's strings as the root asks, and keep it on a list", () => {
      const entities = {
        Address: { Struct: {}, city: 'string' },
        User: { Struct: {}, name: 'string', home: 'Address' },
      };
      const value = { name: 'n'.repeat(40), home: { city: 'c'.repeat(40) } };
      const short = 1 + 41 + 1 + 41;
      const long = 1 + 82 + 1 + 82;
      const root = model(entities, { ...options, entities: { User: { strings: 'utf8' } } });
      assert.equal(toBinary(root.User, value).length, short);
      assert.equal(toBinary(root.User.list, [value, value]).length, 1 + 2 * short);
      assert.equal(toBinary(root.Address, value.home).length, 1 + 82);
      const reached = model(entities, { ...options, entities: { Address: { strings: 'utf8' } } });
      assert.equal(toBinary(reached.User, value).length, long);
      assert.equal(toBinary(reached.Address, value.home).length, 1 + 41);
      for (const schema of [root.User, reached.User]) {
        assert.deepEqual(fromBinary(schema, toBinary(root.User, value)), value);
        assert.deepEqual(fromBinary(schema, toBinary(reached.User, value)), value);
      }
    });

    it('should write for a resolved schema as its reader asks', () => {
      const writer = define({ a: 'string', b: 'string' }, options);
      const reader = define({ b: 'string', a: 'string' }, { ...options, strings: 'utf8' });
      const value = { a: 'a'.repeat(30), b: 'b'.repeat(30) };
      const bytes = toBinary(resolve(writer, reader), value);
      assert.equal(bytes.length, 1 + 2 * 31);
      assert.deepEqual(fromBinary(writer, bytes), value);
    });

    it('should keep the form in a call made while the schema is encoding', () => {
      const schema = define({ j: 'json', s: 'string' }, { ...options, strings: 'utf8' });
      const inner = { j: null, s: 'i'.repeat(30) };
      const alone = toBinary(schema, inner);
      let during = null;
      const value = {
        j: {
          toJSON() {
            during = toBinary(schema, inner);
            return 'outer';
          },
        },
        s: 's'.repeat(30),
      };
      const bytes = toBinary(schema, value);
      assert.deepEqual(during, alone);
      assert.equal(alone.length, 1 + 31);
      assert.deepEqual(fromBinary(schema, bytes), { j: 'outer', s: value.s });
    });

    it('should leave the id, the canonical form and the text wire as they are', () => {
      assert.equal(utf8.id, utf16.id);
      assert.equal(utf8.toString(), utf16.toString());
      assert.equal(
        utf8.stringify({ text: 'x'.repeat(30) }),
        utf16.stringify({ text: 'x'.repeat(30) }),
      );
    });
  });
}

describe("Binary, strings: 'utf8'", () => {
  it('should agree between the backends on random schemas, and with a schema without it', () => {
    let shorter = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { definition, value: drawn } = generate(seed);
      const value = stretch(drawn);
      const plain = define(definition, { codegen: true });
      const sides = BACKENDS.map(([, options]) =>
        define(definition, { ...options, strings: 'utf8' }),
      );
      const bytes = toBinary(sides[0], value);
      assert.deepEqual(toBinary(sides[1], value), bytes, `seed ${seed}`);
      const want = expected(plain, value);
      for (const schema of [...sides, plain]) {
        assert.deepEqual(normalize(fromBinary(schema, bytes)), want, `seed ${seed}`);
      }
      const { length } = toBinary(plain, value);
      assert.ok(bytes.length <= length, `seed ${seed}`);
      if (bytes.length < length) shorter += 1;
    }
    assert.ok(shorter >= 10, `${shorter} of the messages hold a long string`);
  });
});

describe('Binary, strings', () => {
  it("should refuse a strings option that is neither 'utf16' nor 'utf8'", () => {
    assert.throws(() => define({ a: 'string' }, { strings: 'latin1' }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: 'Invalid option "strings"',
    });
  });
});

// The writer and reader of each runtime twin write the same bytes and read
// the same strings; the growth of the buffer and the varint edges are theirs
// to get right.
for (const platform of ['node', 'browser']) {
  describe(`Binary (${platform} runtime)`, () => {
    // Node.js 18 has no String.prototype.isWellFormed (ES2024): a kernel made
    // without it counts the string first, with the same bytes.
    it("should write the same UTF-8 with and without the engine's own check", () => {
      const reference = kernel(RUNTIME.node);
      const own = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
      delete String.prototype.isWellFormed;
      let counting = null;
      try {
        counting = kernel(RUNTIME[platform]);
      } finally {
        // Put back as it was: a descriptor, not an assignment, on a built-in.
        // oxlint-disable-next-line no-extend-native
        if (own !== undefined) Object.defineProperty(String.prototype, 'isWellFormed', own);
      }
      for (const { Writer, Reader } of [kernel(RUNTIME[platform]), counting]) {
        const writer = new Writer(true);
        const expectedWriter = new reference.Writer(true);
        for (const [text] of LONG_TEXTS) {
          writer.string(text);
          expectedWriter.string(text);
        }
        const written = writer.finish();
        assert.deepEqual(written, expectedWriter.finish());
        const reader = new Reader().reset(written, false);
        for (const [text] of LONG_TEXTS) assert.equal(reader.string(), text);
        assert.equal(reader.pos, reader.end);
      }
    });

    // The loop that reads short text takes malformed UTF-8 as the platform's
    // decoder does, on U+FFFD: the same bytes are the same string at any
    // length and place, and to whoever else decodes them.
    it('should read malformed UTF-8 as the platform decodes it, at any length', () => {
      const { Writer, Reader } = kernel(RUNTIME[platform]);
      const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
      const writer = new Writer();
      const reader = new Reader();
      const read = (bytes) => {
        writer.reset();
        writer.uvar(bytes.length * 2);
        for (const byte of bytes) writer.u8(byte);
        return reader.reset(writer.finish(), false).string();
      };
      const check = (bytes) => {
        const text = read(bytes);
        if (text === decoder.decode(Uint8Array.from(bytes))) return;
        assert.fail(`${Buffer.from(bytes).toString('hex')} read as ${JSON.stringify(text)}`);
      };
      const THIRD = [0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xff];
      const FOURTH = [0x41, 0x80, 0xbf, 0xc2];
      for (let first = 0x80; first < 0x100; first++) {
        check([first]);
        for (let second = 0x7f; second < 0x100; second++) {
          check([first, second]);
          for (const third of THIRD) {
            check([first, second, third]);
            for (const fourth of FOURTH) check([first, second, third, fourth]);
          }
        }
      }
      const tail = Array.from('tail'.repeat(20), (character) => character.charCodeAt(0));
      for (const bytes of [[0xc0, 0xaf], [0xc3, 0x41], [0xed, 0xa0, 0x80], [0xff]]) {
        for (const length of [0, 4, 20, 80]) {
          check([...bytes, ...tail.slice(0, length)]);
          check([0x61, ...bytes, ...tail.slice(0, length)]);
          check([0xd1, 0x8b, ...bytes, ...tail.slice(0, length)]);
        }
      }
    });

    it('should work as the wire kernel', () => {
      const { Writer, Reader } = kernel(RUNTIME[platform]);
      const reference = kernel(RUNTIME.node);
      const lone = String.fromCharCode(0xd800);
      const strings = [
        '',
        'abc',
        'x'.repeat(21),
        'x'.repeat(22),
        'ы'.repeat(21),
        '€'.repeat(21),
        '😀'.repeat(5),
        `${lone}a`,
        `${'ы'.repeat(10)}${lone}`,
        `${'x'.repeat(40)}${lone}`,
        'Шановні студенти!'.repeat(50),
        'a'.repeat(3000),
      ];
      const w = new Writer();
      const expectedWriter = new reference.Writer();
      for (const s of strings) {
        w.string(s);
        expectedWriter.string(s);
      }
      const integers = [
        0,
        1,
        -1,
        63,
        64,
        -64,
        -65,
        2 ** 31,
        -(2 ** 31) - 1,
        2 ** 53 - 1,
        -(2 ** 53) + 1,
      ];
      for (const n of integers) {
        w.svar(n);
        w.uvar(Math.abs(n));
      }
      w.words(5, 3);
      w.words([1, 2], 3);
      w.raw(Uint8Array.from({ length: 300 }, (_, i) => i % 256));
      w.f64(Math.PI);
      const start = w.bitmap(10);
      w.mark(start, 9);
      const bytes = w.finish();
      assert.deepEqual(bytes.subarray(0, expectedWriter.pos), expectedWriter.finish());
      const r = new Reader().reset(bytes, true);
      for (const s of strings) assert.equal(r.string(), s, JSON.stringify(s).slice(0, 30));
      for (const n of integers) {
        assert.equal(r.svar(), n);
        assert.equal(r.uvar(), Math.abs(n));
      }
      assert.deepEqual(r.words(3), [5, 0, 0]);
      assert.deepEqual(r.words(3), [1, 2, 0]);
      assert.deepEqual(
        r.raw(),
        Uint8Array.from({ length: 300 }, (_, i) => i % 256),
      );
      assert.equal(r.f64(), Math.PI);
      assert.equal(r.pos + 2, r.end);
      assert.equal(r.u8(), 0);
      assert.equal(r.u8(), 2);
      // A string or a byte array whose length runs past the message reads as undefined.
      assert.equal(new Reader().reset(Uint8Array.of(8, 65), false).string(), undefined);
      assert.equal(new Reader().reset(Uint8Array.of(0x80, 0x01, 65), false).string(), undefined);
      assert.equal(new Reader().reset(Uint8Array.of(5, 65), false).raw(), undefined);
      assert.equal(new Reader().reset(new Uint8Array(0), false).string(), undefined);
      // A read-only varint past the end runs past it, which a backend checks.
      const past = new Reader().reset(Uint8Array.of(0x80), false);
      past.uvar();
      assert.ok(past.pos > past.end);
      // A varint of more than eight bytes ends past the message too: no value of the wire takes
      // more, and the arithmetic past 2^56 would reach Infinity and NaN.
      const nine = Uint8Array.of(...new Array(8).fill(0x80), 0x01);
      const eight = Uint8Array.of(...new Array(7).fill(0x80), 0x01);
      for (const method of ['uvar', 'svar']) {
        const long = new Reader().reset(nine, false);
        assert.equal(long[method](), 0, method);
        assert.ok(long.pos > long.end, method);
        const fits = new Reader().reset(eight, false);
        fits[method]();
        assert.equal(fits.pos, 8, method);
      }
      // An odd length of UTF-16 reads as undefined, in either twin.
      assert.equal(new Reader().reset(Uint8Array.of(7, 65, 0, 66), false).string(), undefined);
      assert.equal(new Reader().reset(Uint8Array.of(5, 65, 0), false).string(), 'A');
      // A UTF-8 sequence the string's end cuts ends it on the replacement character, as the
      // runtime's decoder does, with nothing of what follows it.
      assert.equal(new Reader().reset(Uint8Array.of(6, 65, 0xe2, 0x82), false).string(), 'A\ufffd');
      assert.equal(
        new Reader().reset(Uint8Array.of(8, 0xd1, 0x8b, 0xf0, 0x9f), false).string(),
        'ы\ufffd',
      );
      // A buffer grown past a mebibyte is let go once the message is finished, a
      // smaller one kept; a released reader holds no message.
      const grown = new Writer();
      grown.string('x'.repeat(2 ** 21));
      assert.ok(grown.bytes.length > 2 ** 22);
      assert.equal(grown.finish().length, 2 ** 22 + 4);
      assert.equal(grown.bytes.length, 1024);
      grown.reset();
      grown.string('x'.repeat(50_000));
      grown.finish();
      assert.equal(grown.bytes.length, 131072);
      const released = new Reader().reset(bytes, true);
      released.release();
      assert.equal(released.bytes, null);
      assert.equal(released.view, null);
      // The writer's loops end on any value: a value with no form never hangs the writer (the
      // backends refuse it before it gets here).
      const loose = new Writer();
      for (const v of [Infinity, -Infinity, NaN, 2 ** 70, -(2 ** 70)]) {
        const before = loose.pos;
        loose.uvar(v);
        loose.svar(v);
        assert.ok(loose.pos - before <= 20, `${v}`);
      }
    });
  });
}
