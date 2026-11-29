const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema } = require('../../index.js');
const { BACKENDS } = require('../support/backends.js');
const { define } = require('../support/schema.js');

for (const [backend, options] of BACKENDS) {
  describe(`Layouts (${backend})`, () => {
    it('should carry a presence mask in sparse records', () => {
      const S = define({ a: 'number', b: '?string', c: '?string' }, { ...options, sparse: true });
      assert.equal(S.layout, 'sparse');
      assert.deepEqual(S.encode({ a: 1 }), [1, 1]);
      assert.deepEqual(S.encode({ a: 1, c: 'x' }), [5, 1, 'x']);
      assert.deepEqual(S.encode({ a: 1, b: null, c: 'x' }), [5, 1, 'x']);
      // The value is trusted: a missing required field is simply absent.
      for (const validate of [false, true]) {
        const Loose = Schema.from(S, { ...options, sparse: true, validate });
        assert.deepEqual(Loose.encode({}), [0]);
      }
      assert.deepEqual(S.decode([5, 1, 'x']), { a: 1, b: null, c: 'x' });
      assert.deepEqual(S.decode([5, 1, 'x', 'ignored']), { a: 1, b: null, c: 'x' });
      assert.throws(() => S.decode([5, 1, 'x', 'ignored'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '',
      });
      assert.throws(() => S.decode([0]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'a' });
      assert.throws(() => S.decode([1]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'a' });
      assert.throws(() => S.decode([]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '',
        message: 'Value is not a sparse mask',
      });
      assert.throws(() => S.decode(['x']), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => S.decode([1.5]), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => S.decode([1n]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        message: 'Value is not a sparse mask',
      });
      // A mask is a non-negative 31-bit integer, in every mode.
      for (const validate of [true, false]) {
        const M = Schema.from(S, { ...options, sparse: true, validate });
        for (const bad of [-1, -2147483648, 2 ** 31, 2 ** 32, 1.5, '1']) {
          assert.throws(
            () => M.decode([bad, 1]),
            { code: 'ALX_ERR_DECODE_STRUCTURE', message: 'Value is not a sparse mask' },
            String(bad),
          );
        }
      }
      // A bit past the schema's fields claims no value: it is ignored, like an extra element.
      assert.deepEqual(S.decode([9, 1]), { a: 1, b: null, c: null });
      assert.deepEqual(S.decode([9, 1], { strict: true }), { a: 1, b: null, c: null });
      assert.throws(() => S.decode([9, 1, 'next'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
      });
      assert.throws(() => S.decode([3, 1, 2]), { code: 'ALX_ERR_DECODE_TYPE', path: 'b' });
      // An embedded schema is inlined: its places are sparse by path.
      const Outer = define(
        { s: S.source, list: { array: S.source } },
        { ...options, sparse: ['s', 'list[]'] },
      );
      assert.deepEqual(Outer.encode({ s: { a: 1 }, list: [{ a: 2, c: 'x' }] }), [
        [1, 1],
        [[5, 2, 'x']],
      ]);
      assert.deepEqual(Outer.decode([[1, 1], [[5, 2, 'x']]]), {
        s: { a: 1, b: null, c: null },
        list: [{ a: 2, b: null, c: 'x' }],
      });
      assert.throws(() => Outer.decode([[1, 1], [[5, 2, 3]]]), { path: 'list[0].c' });
    });

    it('should keep a sparse mask to 31 bits', () => {
      const definition = {};
      for (let i = 0; i < 31; i++) definition[`f${i}`] = '?number';
      const S = define(definition, { ...options, sparse: true });
      assert.deepEqual(S.encode({ f30: 1 }), [1073741824, 1]);
      assert.equal(S.decode([1073741824, 1]).f30, 1);
      assert.equal(S.decode([1073741824, 1]).f0, null);
      // Up to 31 fields the wire is one segment, as in 1.0: whatever follows is extra.
      assert.deepEqual(S.decode([1, 1, 'next']).f0, 1);
      assert.throws(() => S.decode([1, 1, 'next'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
      });
    });

    it('should take a segment per 31 fields in wider sparse records', () => {
      const definition = {};
      for (let i = 0; i < 70; i++) definition[`f${i}`] = '?number';
      definition.f1 = 'number';
      const S = define(definition, { ...options, sparse: true });
      // [mask0, ...values0, mask1, ...values1, mask2, ...values2], trailing empty segments trimmed.
      assert.deepEqual(S.encode({ f1: 1, f3: 2, f35: 3 }), [10, 1, 2, 16, 3]);
      assert.deepEqual(S.encode({ f1: 1 }), [2, 1]);
      assert.deepEqual(S.encode({ f1: 1, f65: 9 }), [2, 1, 0, 8, 9]);
      assert.deepEqual(S.encode({ f1: 1, f61: 4, f62: 5 }), [2, 1, 1073741824, 4, 1, 5]);
      const decoded = S.decode([10, 1, 2, 16, 3]);
      assert.deepEqual([decoded.f1, decoded.f3, decoded.f35, decoded.f36], [1, 2, 3, null]);
      assert.equal(Object.keys(decoded).length, 70);
      assert.equal(S.decode([2, 1, 0, 8, 9]).f65, 9);
      // A missing segment is a segment of nulls; a strict decoder counts every element.
      assert.equal(S.decode([2, 1]).f35, null);
      assert.deepEqual(S.decode([2, 1, 0, 0], { strict: true }).f1, 1);
      assert.throws(() => S.decode([2, 1, 0, 0, 0, 'x'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
      });
      // Past the first segment the next element must be a mask.
      assert.throws(() => S.decode([2, 1, 'x']), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '',
        message: 'Value is not a sparse mask',
      });
      assert.throws(() => S.decode([2, 1, 1.5]), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => S.decode([2, 1, -1]), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => S.decode([0, 0]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'f1' });
      assert.throws(() => S.decode([2, 1, 16, 'x']), { code: 'ALX_ERR_DECODE_TYPE', path: 'f35' });
      // The value is trusted on the way in.
      assert.deepEqual(S.encode({ f1: 1, f40: 'x' }), [2, 1, 512, 'x']);
    });

    it('should concatenate fixed-width rows in flat', () => {
      const F = define(
        { array: { a: 'number', b: '?string', c: { x: 'number' } } },
        { ...options, layout: 'flat' },
      );
      assert.equal(F.layout, 'flat');
      const list = [
        { a: 1, c: { x: 1 } },
        { a: 2, b: 'y', c: { x: 2 } },
      ];
      const wire = F.encode(list);
      assert.deepEqual(wire, [1, null, [1], 2, 'y', [2]]);
      assert.deepEqual(F.decode(wire), [
        { a: 1, b: null, c: { x: 1 } },
        { a: 2, b: 'y', c: { x: 2 } },
      ]);
      assert.deepEqual(F.encode([]), []);
      assert.deepEqual(F.decode([]), []);
      // A null row is trusted, as any value: a row of nulls.
      for (const validate of [false, true]) {
        const LooseF = Schema.from(F, { ...options, layout: 'flat', validate });
        assert.deepEqual(LooseF.encode([null]), [null, null, null]);
      }
      assert.throws(() => F.decode([null, null, null]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: '[0].a',
      });
      assert.throws(() => F.decode([1]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '',
        message: 'Value has a wrong length',
      });
      assert.throws(() => F.decode('x'), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => F.decode([1, null, [1], 2, 'y', ['x']]), {
        path: '[1].c.x',
        code: 'ALX_ERR_DECODE_TYPE',
      });
      assert.deepEqual(F.decode(wire, { strict: true }), F.decode(wire));
      assert.throws(() => F.encode(5), {
        code: 'ALX_ERR_ENCODE_ARRAY',
        path: '',
        message: 'Value is not an array',
      });
      assert.throws(() => F.encode({}), {
        code: 'ALX_ERR_ENCODE_ARRAY',
        path: '',
        message: 'Value is not an array',
      });
      assert.throws(() => F.encode([list[0], 7]), { code: 'ALX_ERR_ENCODE_OBJECT', path: '[1]' });
      assert.throws(() => F.encode([{ a: 1, c: 7 }]), {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[0].c',
      });
    });

    it('should transpose the rows in columns', () => {
      const C = define({ array: { a: 'number', b: '?string' } }, { ...options, layout: 'columns' });
      assert.equal(C.layout, 'columns');
      const wire = C.encode([{ a: 1 }, { a: 2, b: 'y' }]);
      assert.deepEqual(wire, [
        [1, 2],
        [null, 'y'],
      ]);
      assert.deepEqual(C.decode(wire), [
        { a: 1, b: null },
        { a: 2, b: 'y' },
      ]);
      assert.deepEqual(C.encode([]), [[], []]);
      assert.deepEqual(C.decode([]), []);
      assert.deepEqual(C.decode([[], []]), []);
      for (const validate of [false, true]) {
        const LooseC = Schema.from(C, { ...options, layout: 'columns', validate });
        assert.deepEqual(LooseC.encode([null]), [[null], [null]]);
      }
      assert.throws(() => C.decode([[null], [null]]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: '[0].a',
      });
      assert.deepEqual(C.decode([[1, 2]]), [
        { a: 1, b: null },
        { a: 2, b: null },
      ]);
      // A column is named by its field, for every record.
      assert.throws(() => C.decode([[1, 2], [null]]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '[].b',
        message: 'Field "[].b" has a wrong length',
      });
      assert.throws(() => C.decode([[1], 'x']), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '[].b',
        message: 'Field "[].b" is not an array',
      });
      assert.throws(() => C.decode([[1], [5]]), { code: 'ALX_ERR_DECODE_TYPE', path: '[0].b' });
      assert.throws(() => C.decode('x'), { code: 'ALX_ERR_DECODE_STRUCTURE', path: '' });
      // A null column, explicit or missing, is a column of nulls; the count comes
      // from the first column present.
      assert.throws(() => C.decode([null, ['y']]), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: '[0].a',
      });
      assert.deepEqual(C.decode([null, null]), []);
      assert.deepEqual(C.decode([null]), []);
      assert.throws(() => C.decode([null, 'x']), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '[].b',
        message: 'Field "[].b" is not an array',
      });
      assert.throws(() => C.decode([[1], undefined]), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        path: '[].b',
      });
      assert.throws(() => C.encode(5), {
        code: 'ALX_ERR_ENCODE_ARRAY',
        path: '',
        message: 'Value is not an array',
      });
      assert.throws(() => C.encode({}), {
        code: 'ALX_ERR_ENCODE_ARRAY',
        path: '',
        message: 'Value is not an array',
      });
      assert.throws(() => C.encode([{ a: 1 }, 'x']), {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[1]',
      });
      assert.deepEqual(
        C.decode([
          [1, 2],
          [null, 'y'],
          [9, 9],
        ]),
        [
          { a: 1, b: null },
          { a: 2, b: 'y' },
        ],
      );
      assert.throws(
        () =>
          C.decode(
            [
              [1, 2],
              [null, 'y'],
              [9, 9],
            ],
            { strict: true },
          ),
        { code: 'ALX_ERR_DECODE_EXTRA' },
      );
    });
  });
}

// The segment boundaries: 31 fields fill one word, the 32nd starts a segment.
for (const [backend, options] of BACKENDS) {
  describe(`Layouts (${backend})`, () => {
    it('should handle sparse records at the segment boundaries', () => {
      for (const size of [31, 32, 62, 63, 64]) {
        const definition = {};
        for (let i = 0; i < size; i++) definition[`f${i}`] = '?number';
        const S = define(definition, { ...options, sparse: true });
        const last = `f${size - 1}`;
        const wire = S.encode({ [last]: 7 });
        const segments = Math.ceil(size / 31);
        assert.equal(wire.length, segments + 1, `${size} fields`);
        assert.equal(wire[wire.length - 2], 1 << ((size - 1) % 31), `${size} mask`);
        const decoded = S.decode(wire);
        assert.equal(decoded[last], 7);
        assert.equal(Object.keys(decoded).length, size);
        assert.deepEqual(S.decode(wire, { strict: true }), decoded);
        assert.deepEqual(S.encode({}), [0]);
        assert.deepEqual(S.encode({ f0: 1 }), [1, 1]);
        const Outer = define(
          { s: S.source, list: { array: S.source } },
          { ...options, sparse: ['s', 'list[]'] },
        );
        const outer = Outer.decode(Outer.encode({ s: { [last]: 7 }, list: [{ f0: 1 }] }));
        assert.equal(outer.s[last], 7);
        assert.equal(outer.list[0].f0, 1);
      }
    });
  });
}
