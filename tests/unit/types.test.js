const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema } = require('../../index.js');
const { BACKENDS } = require('../support/backends.js');
const { define } = require('../support/schema.js');

// The values given to encode are trusted, whatever `validate` says (it is about
// the wire): a value with no wire form of its type travels as null or as it is.
// Checking a value is metaschema's (`schema.source.check`).
for (const [backend, options] of BACKENDS) {
  describe(`Types (${backend})`, () => {
    it('should round-trip enums', () => {
      const E = define({ role: { enum: ['admin', 'editor'] } }, options);
      for (const validate of [false, true]) {
        const LooseE = Schema.from(E, { ...options, validate });
        assert.deepEqual(LooseE.encode({ role: 'nope' }), [null]);
        assert.deepEqual(LooseE.encode({ role: {} }), [null]);
      }
      assert.throws(() => E.decode([null]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'role' });
      for (const bad of [1.5, '1', 2, -1, true]) {
        assert.throws(() => E.decode([bad]), { code: 'ALX_ERR_DECODE_ENUM' });
      }
      assert.throws(() => E.decode([2]), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'role',
        message: 'Field "role" is not of enum: admin, editor',
      });
      const Optional = define({ role: { enum: ['admin'], required: false } }, options);
      assert.deepEqual(Optional.encode({}), []);
      assert.deepEqual(Optional.decode([]), { role: null });
      const Numeric = define({ code: { enum: [10, 20] } }, options);
      assert.deepEqual(Numeric.encode({ code: 20 }), [1]);
      assert.deepEqual(Numeric.decode([1]), { code: 20 });
      const Defaulted = define({ role: { enum: ['a', 'b'], default: 'b' } }, options);
      assert.deepEqual(Defaulted.decode([]), { role: 'b' });
      assert.deepEqual(Defaulted.decode([0]), { role: 'a' });
      assert.throws(() => E.decode([Symbol('admin')]), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'role',
      });
      const values = Array.from({ length: 40 }, (_, i) => `v${i}`);
      const Wide = define({ role: { enum: values } }, options);
      assert.deepEqual(Wide.encode({ role: 'v39' }), [39]);
      assert.deepEqual(Wide.decode([39]), { role: 'v39' });
      assert.throws(() => Wide.decode([40]), { code: 'ALX_ERR_DECODE_ENUM' });
    });

    it('should round-trip dates', () => {
      const D = define({ at: 'date', list: { array: 'date' } }, options);
      assert.deepEqual(D.encode({ at: new Date(5), list: [new Date(1), 2] }), [5, [1, 2]]);
      for (const validate of [false, true]) {
        const LooseD = Schema.from(D, { ...options, validate });
        assert.deepEqual(LooseD.encode({ at: 'nope', list: [new Date(NaN)] }), [null, [null]]);
      }
      assert.deepEqual(D.decode([5, [1]]), { at: new Date(5), list: [new Date(1)] });
      assert.throws(() => D.decode(['x']), { code: 'ALX_ERR_DECODE_TYPE', path: 'at' });
      assert.throws(() => D.decode([5, [1, 'x']]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'list[1]',
      });
      assert.throws(() => D.decode([5, [1, null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'list[1]',
        message: 'Field "list[1]" is not of expected type: date',
      });
      const Loose = define({ list: { array: '?date' } }, options);
      assert.deepEqual(Loose.decode([[1, null]]), { list: [new Date(1), null] });
      // A valid date only: whole milliseconds within the range of Date.
      for (const at of [1.5, 8.64e15 + 1, -1e20, 1e300, NaN]) {
        assert.throws(
          () => D.decode([at, []]),
          { code: 'ALX_ERR_DECODE_TYPE', path: 'at' },
          `${at}`,
        );
      }
      assert.deepEqual(D.decode([-8.64e15, []]).at, new Date(-8.64e15));
      const Deltas = define({ at: { array: 'date' } }, { ...options, delta: ['at'] });
      assert.throws(() => Deltas.decode([[8.64e15, 1]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'at',
      });
      assert.deepEqual(Deltas.decode([[5, 1]]).at, [new Date(5), new Date(6)]);
    });

    it('should round-trip bigints', () => {
      const B = define({ n: 'bigint' }, options);
      assert.deepEqual(B.encode({ n: 10n }), ['10']);
      assert.deepEqual(B.encode({ n: -5 }), ['-5']);
      assert.deepEqual(B.decode(['10']), { n: 10n });
      assert.deepEqual(B.decode(['-5']), { n: -5n });
      for (const bad of ['1.5', 10, '', 'abc']) {
        assert.throws(() => B.decode([bad]), { code: 'ALX_ERR_DECODE_TYPE', path: 'n' });
      }
    });

    it('should round-trip flags', () => {
      const F = define({ p: { flags: ['a', 'b', 'c'] } }, options);
      assert.deepEqual(F.encode({ p: { a: true, c: 1, zzz: true } }), [5]);
      assert.deepEqual(F.encode({ p: {} }), [0]);
      for (const validate of [false, true]) {
        assert.deepEqual(Schema.from(F, { ...options, validate }).encode({ p: 'str' }), [0]);
      }
      assert.deepEqual(F.decode([5]), { p: { a: true, b: false, c: true } });
      assert.deepEqual(F.decode([13]), { p: { a: true, b: false, c: true } });
      assert.deepEqual(Object.keys(F.decode([0]).p), ['a', 'b', 'c']);
      for (const bad of [1.5, -1, '5', 5n, Symbol('5')]) {
        assert.throws(() => F.decode([bad]), { code: 'ALX_ERR_DECODE_TYPE', path: 'p' });
      }
      assert.throws(() => F.decode(['5']), {
        message: 'Field "p" is not of expected type: flags',
      });
      const Optional = define({ p: { flags: ['a'], required: false } }, options);
      assert.deepEqual(Optional.encode({}), []);
      assert.deepEqual(Optional.decode([]), { p: null });
      // A decoder takes the array form too, and ignores the words it has no names for.
      assert.deepEqual(F.decode([[5, 7]]), { p: { a: true, b: false, c: true } });
      for (const bad of [[], [1.5], [1, -1], ['1'], [null]]) {
        assert.throws(() => F.decode([bad]), { code: 'ALX_ERR_DECODE_TYPE', path: 'p' });
      }
    });

    it('should take an array of words for flags past 31 names', () => {
      const names = Array.from({ length: 70 }, (_, i) => `n${i}`);
      const W = define({ p: { flags: names } }, options);
      assert.deepEqual(W.encode({ p: {} }), [0]);
      assert.deepEqual(W.encode({ p: { n0: true, n30: true } }), [1073741825]);
      assert.deepEqual(W.encode({ p: { n31: true } }), [[0, 1]]);
      assert.deepEqual(W.encode({ p: { n0: true, n69: true } }), [[1, 0, 128]]);
      const decoded = W.decode([[1, 0, 128]]).p;
      assert.deepEqual(Object.keys(decoded), names);
      assert.deepEqual(
        names.filter((name) => decoded[name]),
        ['n0', 'n69'],
      );
      assert.equal(W.decode([1]).p.n0, true);
      assert.equal(W.decode([1]).p.n31, false);
      assert.equal(W.decode([[0, 1]]).p.n31, true);
      // A hole in the words (a sparse array decoded in process) is a word of no bits.
      const holed = [1];
      holed[2] = 128;
      const set = W.decode([holed]).p;
      assert.deepEqual(
        names.filter((name) => set[name]),
        ['n0', 'n69'],
      );
      assert.equal(W.decode([new Array(2)]).p.n0, false);
      // Without validation a stray value stays as it is and a stray word counts as 0.
      const Loose = Schema.from(W, { ...options, validate: false });
      assert.equal(Loose.decode(['x']).p, 'x');
      assert.equal(Loose.decode([[1, 'x', 1n]]).p.n0, true);
      assert.equal(Loose.decode([[1, 'x', 1n]]).p.n62, false);
    });

    it('should carry decimals as scaled integers', () => {
      const P = define(
        {
          price: { type: 'number', decimals: 2 },
          rate: { type: 'number', decimals: 4, required: false },
          whole: { type: 'number', decimals: 0, required: false },
          list: { array: { type: 'number', decimals: 1 }, required: false },
        },
        options,
      );
      assert.deepEqual(P.encode({ price: 19.99 }), [1999]);
      assert.deepEqual(P.decode([1999]).price, 19.99);
      assert.deepEqual(P.encode({ price: 0.1 + 0.2, rate: 0.12345, whole: 2.5 }), [30, 1235, 3]);
      assert.deepEqual(P.decode([30, 1235, 3]), {
        price: 0.3,
        rate: 0.1235,
        whole: 3,
        list: null,
      });
      assert.deepEqual(P.encode({ price: 1, list: [1.25, -0.04] }), [100, null, null, [13, 0]]);
      assert.ok(Object.is(P.encode({ price: -0.001 })[0], 0));
      assert.deepEqual(P.decode([-1999]).price, -19.99);
      // Math.round rounds half up, on the double: 1.005 is 1.00499999999999989…
      assert.deepEqual(P.encode({ price: 1.005 }), [100]);
      assert.deepEqual(P.encode({ price: -2.5 / 100 }), [-2]);
      for (const bad of [19.99, '1999', 2 ** 53]) {
        assert.throws(() => P.decode([bad]), {
          code: 'ALX_ERR_DECODE_TYPE',
          path: 'price',
          message: 'Field "price" is not of expected type: number(2)',
        });
      }
      const Loose = Schema.from(P, { ...options, validate: false });
      assert.deepEqual(Loose.encode({ price: 'x' }), ['x']);
      assert.deepEqual(Loose.decode(['x']).price, 'x');
      assert.deepEqual(Loose.decode([19.99]).price, 0.1999);
      // A value of another type is trusted on the way in; a number that scales
      // past the safe integers has no wire its decoder reads, so encode refuses
      // it whatever `validate` says, NaN and the infinities too.
      assert.deepEqual(P.encode({ price: 'x' }), ['x']);
      const refused = {
        name: 'EncodeError',
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'price',
        message: 'Field "price" is not of expected type: number(2)',
      };
      for (const schema of [P, Loose]) {
        for (const price of [1e14, -1e14, NaN, Infinity]) {
          assert.throws(() => schema.encode({ price }), refused);
          assert.throws(() => schema.stringify({ price }), refused);
        }
      }
      assert.deepEqual(P.encode({ price: 9e13 }), [9e15]);
      assert.throws(() => P.encode({ price: 1, list: [1e15] }), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'list[0]',
      });
      const Wide = define({ p: { type: 'number', decimals: 15 } }, options);
      assert.throws(() => Wide.encode({ p: 10 }), { code: 'ALX_ERR_ENCODE_TYPE', path: 'p' });
      assert.deepEqual(Wide.decode(Wide.encode({ p: 1 })), { p: 1 });
    });

    it('should carry bytes as base64', () => {
      const B = define({ data: 'bytes', list: { array: '?bytes', required: false } }, options);
      const cases = [
        [[], ''],
        [[1], 'AQ=='],
        [[1, 2], 'AQI='],
        [[1, 2, 3], 'AQID'],
        [[0, 255, 254, 62, 63], 'AP/+Pj8='],
      ];
      for (const [bytes, text] of cases) {
        assert.deepEqual(B.encode({ data: new Uint8Array(bytes) }), [text]);
        const decoded = B.decode([text]).data;
        assert.equal(Object.getPrototypeOf(decoded), Uint8Array.prototype);
        assert.deepEqual(Array.from(decoded), bytes);
      }
      // A Buffer or a view into a larger buffer goes in; a plain array of its own comes out.
      const big = new Uint8Array(65536).map((_, i) => i % 251);
      const view = new Uint8Array(big.buffer, 10, 1000);
      const wire = B.encode({ data: Buffer.from(big), list: [view, null] });
      const back = B.decode(wire);
      assert.deepEqual(back.data, big);
      assert.deepEqual(back.list[0], view.slice());
      assert.equal(back.list[0].buffer.byteLength, 1000);
      assert.equal(back.list[1], null);
      assert.ok(!Buffer.isBuffer(back.data));
      for (const bad of ['AQI', 'AQI==', 'A=QI', 'a b=', '*AQI', 'AB==', '-_8=', 'AQ\rI=', 5]) {
        assert.throws(() => B.decode([bad]), {
          code: 'ALX_ERR_DECODE_TYPE',
          path: 'data',
          message: 'Field "data" is not of expected type: bytes',
        });
      }
      assert.throws(() => B.decode([null]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'data' });
      // A value with no wire form of its type stays as it is: on encode always,
      // on decode without validation.
      const Loose = Schema.from(B, { ...options, validate: false });
      assert.deepEqual(Loose.encode({ data: 'AQI=' }), ['AQI=']);
      assert.deepEqual(B.encode({ data: 'AQI=' }), ['AQI=']);
      assert.equal(Loose.decode(['AQI']).data, 'AQI');
      assert.equal(Loose.decode([5]).data, 5);
      assert.deepEqual(Array.from(Loose.decode(['AQI=']).data), [1, 2]);
    });

    it('should never require json', () => {
      const J = define({ j: 'json', k: { type: 'json' }, n: 'number' }, options);
      assert.deepEqual(J.decode([null, undefined, 1]), { j: null, k: null, n: 1 });
      assert.deepEqual(J.encode({ n: 1 }), [null, null, 1]);
      assert.deepEqual(J.encode({ j: [1, { x: undefined }], n: 1 }), [
        [1, { x: undefined }],
        null,
        1,
      ]);
      const List = define({ array: 'json' }, options);
      const values = [1, null, 'x'];
      assert.equal(List.decode(values), values);
    });

    it('should give tuples a fixed arity', () => {
      const T = define({ t: ['number', '?string', 'date'] }, options);
      assert.deepEqual(T.encode({ t: [1, 'x', new Date(5)] }), [[1, 'x', 5]]);
      assert.deepEqual(T.encode({ t: [1, null, 5, 'extra'] }), [[1, null, 5]]);
      for (const validate of [false, true]) {
        const LooseT = Schema.from(T, { ...options, validate });
        assert.deepEqual(LooseT.encode({ t: [1] }), [[1, null, null]]);
      }
      assert.deepEqual(T.decode([[1, null, 5]]), { t: [1, null, new Date(5)] });
      assert.throws(() => T.decode([[1]]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 't',
        message: 'Field "t" has a wrong length',
      });
      assert.throws(() => T.decode([[1, 2, 5]]), { code: 'ALX_ERR_DECODE_TYPE', path: 't[1]' });
      assert.throws(() => T.decode([[null, 'x', 5]]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: 't[0]',
      });
      assert.throws(() => T.decode([[1, 'x', null]]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: 't[2]',
      });
      assert.throws(() => T.decode(['x']), { code: 'ALX_ERR_DECODE_STRUCTURE', path: 't' });
      const Loose = define({ t: ['number', 'string'] }, { ...options, validate: false });
      assert.deepEqual(Loose.decode([['x']]), { t: ['x', null] });
      const Root = define(['number', 'string'], options);
      assert.deepEqual(Root.encode([1, 's']), [1, 's']);
      assert.throws(() => Root.decode([1]), { code: 'ALX_ERR_DECODE_STRUCTURE', path: '' });
      assert.throws(() => Root.decode(null), { code: 'ALX_ERR_DECODE_STRUCTURE', path: '' });
      assert.throws(() => Root.encode(null), { code: 'ALX_ERR_ENCODE_ARRAY', path: '' });
      assert.throws(() => Root.encode(5), {
        code: 'ALX_ERR_ENCODE_ARRAY',
        message: 'Value is not an array',
      });
      assert.throws(() => Root.encode({}), { code: 'ALX_ERR_ENCODE_ARRAY', path: '' });
      assert.throws(() => T.encode({ t: 5 }), { code: 'ALX_ERR_ENCODE_ARRAY', path: 't' });
    });

    it('should treat defaults as decoded values', () => {
      const D = define(
        {
          n: { type: 'number', default: 0 },
          s: { type: 'string', default: 'x' },
          b: { type: 'boolean', default: true },
          j: { type: 'json', default: 'any' },
        },
        options,
      );
      assert.deepEqual(D.decode([]), { n: 0, s: 'x', b: true, j: 'any' });
      assert.deepEqual(D.decode([null, null, null, null]), { n: 0, s: 'x', b: true, j: 'any' });
      assert.deepEqual(D.decode([1, 'y', false, 0]), { n: 1, s: 'y', b: false, j: 0 });
      assert.deepEqual(D.encode({ n: 0, s: 'x', b: true, j: 'any' }), [0, 'x', true, 'any']);
      assert.deepEqual(D.encode({}), []);
      assert.throws(() => D.decode(['x']), { code: 'ALX_ERR_DECODE_TYPE', path: 'n' });
      // -0 has no JSON form: it is +0 everywhere, so both backends agree.
      const Z = define({ z: { type: 'number', default: -0 } }, options);
      assert.ok(Object.is(Z.decode([]).z, 0));
      assert.equal(Z.toString(), '{z:?number=0}');
    });

    it('should round-trip arrays of converted scalars', () => {
      const A = define(
        { list: { array: { enum: ['a', 'b'] } }, big: { array: 'bigint' } },
        options,
      );
      assert.deepEqual(A.encode({ list: ['b'], big: [1n, 2, '-3'] }), [[1], ['1', '2', '-3']]);
      for (const validate of [false, true]) {
        const LooseA = Schema.from(A, { ...options, validate });
        assert.deepEqual(LooseA.encode({ list: ['b', 'zzz'], big: [1n] }), [[1, null], ['1']]);
        assert.deepEqual(LooseA.encode({ list: ['b', null], big: [] }), [[1, null], []]);
      }
      assert.deepEqual(A.decode([[1, 0], ['1']]), { list: ['b', 'a'], big: [1n] });
      assert.throws(() => A.decode([[1, null], ['1']]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'list[1]',
        message: 'Field "list[1]" is not of expected type: a, b',
      });
      assert.throws(() => A.decode([[1, 7], ['1']]), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'list[1]',
      });
      assert.throws(() => A.decode([[1], 'x']), { code: 'ALX_ERR_DECODE_STRUCTURE', path: 'big' });
    });
  });
}

// The edges of the converted types: word boundaries, the safe range, what an
// object may be.
for (const [backend, options] of BACKENDS) {
  describe(`Types (${backend})`, () => {
    it('should round-trip flags at the word boundaries', () => {
      for (const size of [31, 32, 62, 63]) {
        const names = Array.from({ length: size }, (_, i) => `n${i}`);
        const F = define({ p: { flags: names } }, options);
        const last = names[size - 1];
        const wire = F.encode({ p: { [last]: true } });
        const words = Math.ceil(size / 31);
        const bit = 1 << ((size - 1) % 31);
        const expected = words === 1 ? bit : [...new Array(words - 1).fill(0), bit];
        assert.deepEqual(wire, [expected], `${size} names`);
        const decoded = F.decode(wire).p;
        assert.equal(decoded[last], true);
        assert.equal(names.filter((name) => decoded[name]).length, 1);
      }
      const F = define({ p: { flags: ['a', 'b'] } }, options);
      // The array form decodes whatever it holds, even where one word would do.
      assert.deepEqual(F.decode([[1, 0]]).p, { a: true, b: false });
      assert.deepEqual(F.decode([[1]]).p, { a: true, b: false });
      // A value is read by name, so an array, a primitive, a Date or a Map has
      // none set.
      for (const value of [[], ['a'], 'a', 1, true, new Date(0), new Map([['a', true]])]) {
        assert.deepEqual(F.encode({ p: value }), [0]);
      }
    });

    it('should round-trip decimals at the edges', () => {
      const P = define({ n: { type: 'number', decimals: 2 } }, options);
      assert.deepEqual(P.encode({ n: -1e13 }), [-1e15]);
      assert.deepEqual(P.decode([-(2 ** 53 - 1)]).n, -(2 ** 53 - 1) / 100);
      assert.throws(() => P.decode([-(2 ** 53)]), { code: 'ALX_ERR_DECODE_TYPE', path: 'n' });
      // Past the safe range on the way in, the wire is refused on the way out.
      assert.throws(() => P.decode(P.encode({ n: -1e14 })), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'n',
      });
      const Fine = define({ n: { type: 'number', decimals: 15 } }, options);
      assert.deepEqual(Fine.encode({ n: 0.5 }), [500000000000000]);
      assert.deepEqual(Fine.decode([500000000000000]).n, 0.5);
      assert.throws(() => Fine.decode(Fine.encode({ n: 10 })), {
        code: 'ALX_ERR_ENCODE_TYPE',
        path: 'n',
      });
      // At the root, in a sparse record, in a union, in a layout; checked on decode.
      const Price = { type: 'number', decimals: 2 };
      const Root = define(Price, options);
      assert.equal(Root.encode(1.5), 150);
      assert.equal(Root.decode(150), 1.5);
      assert.throws(() => Root.decode(1.5), { code: 'ALX_ERR_DECODE_TYPE', path: '' });
      const Sparse = define({ a: '?string', p: Price }, { ...options, sparse: true });
      assert.deepEqual(Sparse.encode({ p: 1.5 }), [2, 150]);
      assert.deepEqual(Sparse.decode([2, 150]), { a: null, p: 1.5 });
      const U = define({ union: [{ k: { enum: ['a'] }, p: Price }], discriminator: 'k' }, options);
      assert.deepEqual(U.encode({ k: 'a', p: 1.5 }), [0, 150]);
      assert.deepEqual(U.decode([0, 150]), { k: 'a', p: 1.5 });
      assert.throws(() => U.decode([0, 'x']), { code: 'ALX_ERR_DECODE_TYPE', path: 'p' });
      for (const layout of ['flat', 'columns']) {
        const L = define({ array: { p: Price } }, { ...options, layout });
        const wire = L.encode([{ p: 1.5 }, { p: 2 }]);
        assert.deepEqual(L.decode(wire), [{ p: 1.5 }, { p: 2 }]);
        const bad = layout === 'flat' ? [1.5] : [[1.5]];
        assert.throws(() => L.decode(bad), { code: 'ALX_ERR_DECODE_TYPE', path: '[0].p' });
      }
      const T = define({ t: [Price, '?number'] }, options);
      assert.deepEqual(T.encode({ t: [1.5] }), [[150, null]]);
      assert.deepEqual(T.decode([[150, null]]), { t: [1.5, null] });
    });
  });
}

for (const [backend, options] of BACKENDS) {
  describe(`Types (${backend})`, () => {
    it('should round-trip integer, any, unknown and null', () => {
      const S = define({ n: 'integer', a: 'any', u: 'unknown', z: 'null' }, options);
      assert.deepEqual(S.decode([3]), { n: 3, a: null, u: null, z: null });
      assert.throws(() => S.decode([1.5]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'n',
        message: 'Field "n" is not of expected type: integer',
      });
      assert.throws(() => S.decode([]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'n' });
      // A null slot holds nothing else: whatever is given travels as null, and
      // validated, only null decodes.
      assert.deepEqual(S.encode({ n: 1, z: 0 }), [1]);
      assert.throws(() => S.decode([1, null, null, 0]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'z',
        message: 'Field "z" is not of expected type: null',
      });
      const Loose = Schema.from(S, { ...options, validate: false });
      assert.deepEqual(Loose.encode({ n: 1.5, z: 'x' }), [1.5]);
      assert.deepEqual(Loose.decode([1.5, 1, 2, 'x']), { n: 1.5, a: 1, u: 2, z: 'x' });
      // A default of an integer is an integer; any and unknown are json.
      const D = define({ n: { type: 'integer', default: 2 } }, options);
      assert.deepEqual(D.decode([]), { n: 2 });
      assert.equal(define({ a: 'any' }).id, define({ a: 'json' }).id);
      const Items = define({ list: { array: 'integer' }, opt: { array: '?null' } }, options);
      assert.throws(() => Items.decode([[1, 2.5]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'list[1]',
      });
      assert.deepEqual(Items.encode({ list: [1], opt: [null] }), [[1], [null]]);
      assert.deepEqual(Items.encode({ list: [1], opt: [null, 1] }), [[1], [null, null]]);
      assert.throws(() => Items.decode([[1], [null, 1]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'opt[1]',
      });
    });

    it('should round-trip sets', () => {
      const S = define({ tags: { set: 'string' }, at: { set: '?date', required: false } }, options);
      assert.deepEqual(S.encode({ tags: ['a', 'b'] }), [['a', 'b']]);
      assert.deepEqual(S.encode({ tags: new Set(['a']), at: new Set([new Date(1), null]) }), [
        ['a'],
        [1, null],
      ]);
      const decoded = S.decode([['a', 'b'], [2]]);
      assert.ok(decoded.tags instanceof Set);
      assert.deepEqual([...decoded.tags], ['a', 'b']);
      assert.deepEqual([...decoded.at], [new Date(2)]);
      for (const bad of [{}, 'ab', new Map(), 1]) {
        assert.throws(() => S.encode({ tags: bad }), {
          code: 'ALX_ERR_ENCODE_SET',
          path: 'tags',
          message: 'Field "tags" is not a set',
        });
      }
      assert.throws(() => S.decode([new Set()]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'tags',
      });
      assert.throws(() => S.decode([[1]]), { code: 'ALX_ERR_DECODE_TYPE', path: 'tags[0]' });
      assert.throws(() => S.decode([['a'], ['x']]), { code: 'ALX_ERR_DECODE_TYPE', path: 'at[0]' });
      const Records = define({ s: { set: { id: 'number' } } }, options);
      const wire = Records.encode({ s: new Set([{ id: 1 }, { id: 2 }]) });
      assert.deepEqual(wire, [[[1], [2]]]);
      assert.deepEqual([...Records.decode(wire).s], [{ id: 1 }, { id: 2 }]);
      assert.throws(() => Records.decode([[null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 's[0]',
        message: 'Field "s[0]" is not of expected type: object',
      });
      const Nested = define({ s: { array: { set: 'number' } } }, options);
      assert.throws(() => Nested.decode([[null]]), {
        message: 'Field "s[0]" is not of expected type: set',
      });
    });

    it('should round-trip maps', () => {
      const M = define({ m: { map: { string: 'date' } } }, options);
      const value = new Map([
        ['a', new Date(1)],
        ['b', new Date(2)],
      ]);
      assert.deepEqual(M.encode({ m: value }), [['a', 1, 'b', 2]]);
      assert.deepEqual(M.decode([['a', 1, 'b', 2]]).m, value);
      for (const bad of [{}, [], new Set()]) {
        assert.throws(() => M.encode({ m: bad }), {
          code: 'ALX_ERR_ENCODE_MAP',
          path: 'm',
          message: 'Field "m" is not a map',
        });
      }
      assert.throws(() => M.decode([['a']]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: 'm',
        message: 'Field "m" has a wrong length',
      });
      assert.throws(() => M.decode([{}]), { code: 'ALX_ERR_DECODE_STRUCTURE', path: 'm' });
      assert.throws(() => M.decode([[1, 1]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'm[0]',
        message: 'Field "m[0]" is not of expected type: string',
      });
      assert.throws(() => M.decode([['a', 1, 'b', 'x']]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'm[1]',
      });
      assert.throws(() => M.decode([['a', null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        message: 'Field "m[0]" is not of expected type: date',
      });
      // Trusted: a key travels as it is, a value with no wire form as null.
      assert.deepEqual(M.encode({ m: new Map([[1, 'x']]) }), [[1, null]]);
      const Loose = Schema.from(M, { ...options, validate: false });
      assert.deepEqual(Loose.encode({ m: new Map([[1, 'x']]) }), [[1, null]]);
      assert.deepEqual(Loose.decode([[1, 'x']]).m, new Map([[1, 'x']]));
      const Numbers = define({ m: { map: { number: { id: '?number' } } } }, options);
      assert.throws(() => Numbers.decode([[1, ['x']]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'm[0].id',
      });
      assert.deepEqual(
        Numbers.decode([[1, [], 2, [3]]]).m,
        new Map([
          [1, { id: null }],
          [2, { id: 3 }],
        ]),
      );
      assert.throws(() => Numbers.decode([[1, null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'm[0]',
      });
    });

    it('should round-trip object dictionaries', () => {
      const D = define({ d: { object: { string: 'date' } } }, options);
      assert.deepEqual(D.encode({ d: { a: new Date(1) } }), [{ a: 1 }]);
      assert.deepEqual(D.decode([{ a: 1 }]), { d: { a: new Date(1) } });
      for (const bad of [[], 'x']) {
        assert.throws(() => D.encode({ d: bad }), { code: 'ALX_ERR_ENCODE_OBJECT', path: 'd' });
      }
      assert.deepEqual(D.encode({ d: { a: 'x' } }), [{ a: null }]);
      for (const bad of [[], null, 'x']) {
        assert.throws(() => D.decode([bad === null ? 1 : bad]), {
          code: 'ALX_ERR_DECODE_STRUCTURE',
          path: 'd',
        });
      }
      assert.throws(() => D.decode([{ a: 'x' }]), { code: 'ALX_ERR_DECODE_TYPE', path: 'd.a' });
      assert.throws(() => D.decode([{ a: null }]), { code: 'ALX_ERR_DECODE_TYPE', path: 'd.a' });
      // `__proto__` is a key like any other: never the prototype of a decoded
      // or an encoded dictionary.
      const hostile = JSON.parse('{"__proto__":1,"b":2}');
      const decoded = D.decode([hostile]).d;
      assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
      assert.deepEqual(Object.keys(decoded), ['__proto__', 'b']);
      assert.equal(Object.getOwnPropertyDescriptor(decoded, '__proto__').value.getTime(), 1);
      const wire = D.encode({ d: decoded });
      assert.equal(JSON.stringify(wire), '[{"__proto__":1,"b":2}]');
      // Values that travel as they are keep the object itself.
      const Plain = define({ d: { object: { string: '?number' } } }, options);
      const source = { a: 1, b: null };
      assert.equal(Plain.encode({ d: source })[0], source);
      assert.equal(Plain.decode([source]).d, source);
      assert.throws(() => Plain.decode([{ a: 'x' }]), { code: 'ALX_ERR_DECODE_TYPE', path: 'd.a' });
      const Required = define({ d: { object: { string: 'number' } } }, options);
      assert.throws(() => Required.decode([{ a: null }]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'd.a',
      });
      const Root = define({ object: { string: { id: 'number' } } }, options);
      assert.deepEqual(Root.encode({ x: { id: 1 } }), { x: [1] });
      assert.throws(() => Root.decode({ x: ['a'] }), { code: 'ALX_ERR_DECODE_TYPE', path: 'x.id' });
    });

    it('should round-trip tuples of any elements', () => {
      const T = define(
        {
          t: [
            { at: 'date' },
            { x: 'number', y: '?number' },
            { 'tag?': 'string' },
            { list: 'json' },
          ],
        },
        options,
      );
      assert.deepEqual(T.encode({ t: [new Date(1), { x: 1 }, null, 5] }), [[1, [1], null, 5]]);
      assert.deepEqual(T.decode([[1, [1], null, null]]), {
        t: [new Date(1), { x: 1, y: null }, null, null],
      });
      assert.equal(T.toString(), '{t:(date,{x:number,y:?number},?string,?json)}');
      assert.throws(() => T.decode([[1, ['a'], null, null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 't[1].x',
      });
      assert.throws(() => T.decode([[1, null, null, null]]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: 't[1]',
      });
      const D = define({ t: [{ type: 'number', default: 5 }, 'string'] }, options);
      assert.deepEqual(D.decode([[null, 'a']]), { t: [5, 'a'] });
      assert.equal(D.toString(), '{t:(?number=5,string)}');
    });
  });
}
