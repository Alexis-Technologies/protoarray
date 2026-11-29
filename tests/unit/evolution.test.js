const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { BACKENDS } = require('../support/backends.js');
const { define } = require('../support/schema.js');

for (const [backend, options] of BACKENDS) {
  describe(`Evolution (${backend})`, () => {
    const V1 = define({ id: 'number', name: 'string' }, options);
    const V2 = define(
      { id: 'number', name: 'string', email: '?string', score: { type: 'number', default: 0 } },
      options,
    );

    it('should let a newer decoder read an older payload', () => {
      const wire = V1.encode({ id: 1, name: 'Alex' });
      assert.deepEqual(V2.decode(wire), { id: 1, name: 'Alex', email: null, score: 0 });
      assert.deepEqual(V2.decode(wire, { strict: true }), {
        id: 1,
        name: 'Alex',
        email: null,
        score: 0,
      });
    });

    it('should let an older decoder read a newer payload', () => {
      const wire = V2.encode({ id: 1, name: 'Alex', email: 'a@b.c', score: 5 });
      assert.deepEqual(wire, [1, 'Alex', 'a@b.c', 5]);
      assert.deepEqual(V1.decode(wire), { id: 1, name: 'Alex' });
      assert.throws(() => V1.decode(wire, { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '',
      });
    });

    it('should break on a new required field without a default', () => {
      const V3 = define({ id: 'number', name: 'string', org: 'string' }, options);
      assert.throws(() => V3.decode(V1.encode({ id: 1, name: 'x' })), {
        code: 'ALX_ERR_DECODE_REQUIRED',
        path: 'org',
      });
    });

    it('should grow nested records and arrays of records the same way', () => {
      const A1 = define({ items: { array: { sku: 'string' } }, home: { city: 'string' } }, options);
      const A2 = define(
        {
          items: { array: { sku: 'string', qty: '?number' } },
          home: { city: 'string', zip: '?string' },
        },
        options,
      );
      const value = { items: [{ sku: 'A' }], home: { city: 'Kyiv' } };
      assert.deepEqual(A2.decode(A1.encode(value)), {
        items: [{ sku: 'A', qty: null }],
        home: { city: 'Kyiv', zip: null },
      });
      const newer = A2.encode({
        items: [{ sku: 'A', qty: 2 }],
        home: { city: 'Kyiv', zip: '01001' },
      });
      assert.deepEqual(A1.decode(newer), value);
      assert.throws(() => A1.decode(newer, { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: 'items[0]',
      });
    });

    it('should grow sparse records the same way', () => {
      const S1 = define({ a: '?number', b: '?number' }, { ...options, sparse: true });
      const S2 = define({ a: '?number', b: '?number', c: '?number' }, { ...options, sparse: true });
      const newer = S2.encode({ a: 1, c: 3 });
      assert.deepEqual(newer, [5, 1, 3]);
      assert.deepEqual(S1.decode(newer), { a: 1, b: null });
      assert.throws(() => S1.decode(newer, { strict: true }), { code: 'ALX_ERR_DECODE_EXTRA' });
      assert.deepEqual(S2.decode(S1.encode({ b: 2 })), { a: null, b: 2, c: null });
    });

    it('should grow sparse records past 31 fields', () => {
      const narrow = {};
      for (let i = 0; i < 31; i++) narrow[`f${i}`] = '?number';
      const wide = { ...narrow };
      for (let i = 31; i < 40; i++) wide[`f${i}`] = '?number';
      const N = define(narrow, { ...options, sparse: true });
      const W = define(wide, { ...options, sparse: true });
      // An older decoder reads the first segment and ignores the next one.
      const wire = W.encode({ f0: 1, f35: 2 });
      assert.deepEqual(wire, [1, 1, 16, 2]);
      assert.equal(N.decode(wire).f0, 1);
      assert.throws(() => N.decode(wire, { strict: true }), { code: 'ALX_ERR_DECODE_EXTRA' });
      // A newer decoder reads an older payload as is.
      assert.deepEqual(W.decode(N.encode({ f30: 7 })).f30, 7);
      assert.deepEqual(W.encode({ f30: 7 }), N.encode({ f30: 7 }));
    });

    it('should grow flags past 31 names', () => {
      const names = Array.from({ length: 40 }, (_, i) => `n${i}`);
      const Narrow = define({ p: { flags: names.slice(0, 31) } }, options);
      const Wide = define({ p: { flags: names } }, options);
      // While no name past 31 is set the wire is the one integer of 1.0, which
      // any decoder reads; a set name past 31 makes it an array of words, which
      // only a 1.1 decoder reads (a 1.0 one rejects it, or reads every flag as
      // false without validation).
      assert.deepEqual(Wide.encode({ p: { n1: true } }), Narrow.encode({ p: { n1: true } }));
      assert.deepEqual(Wide.encode({ p: { n1: true, n35: false } }), [2]);
      const wire = Wide.encode({ p: { n1: true, n35: true } });
      assert.deepEqual(wire, [[2, 16]]);
      assert.deepEqual(Narrow.decode(wire).p.n1, true);
      assert.deepEqual(Wide.decode([2]).p.n35, false);
    });

    it('should grow columns the same way', () => {
      const C1 = define({ array: { a: 'number' } }, { ...options, layout: 'columns' });
      const C2 = define(
        { array: { a: 'number', b: '?string' } },
        { ...options, layout: 'columns' },
      );
      const newer = C2.encode([{ a: 1, b: 'x' }, { a: 2 }]);
      assert.deepEqual(C1.decode(newer), [{ a: 1 }, { a: 2 }]);
      assert.throws(() => C1.decode(newer, { strict: true }), { code: 'ALX_ERR_DECODE_EXTRA' });
      assert.deepEqual(C2.decode(C1.encode([{ a: 1 }])), [{ a: 1, b: null }]);
    });

    it('should break on reordering positions', () => {
      const X = define({ a: 'string', b: 'string' }, options);
      const Y = define({ b: 'string', a: 'string' }, options);
      assert.deepEqual(Y.decode(X.encode({ a: 'A', b: 'B' })), { b: 'A', a: 'B' });
      assert.notEqual(X.id, Y.id);
    });

    it('should need the decoders first for appended enum values', () => {
      const E1 = define({ r: { enum: ['a', 'b'] } }, options);
      const E2 = define({ r: { enum: ['a', 'b', 'c'] } }, options);
      assert.deepEqual(E2.decode(E1.encode({ r: 'b' })), { r: 'b' });
      assert.throws(() => E1.decode(E2.encode({ r: 'c' })), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'r',
      });
    });

    it('should grow a union at the end, its branches like structs', () => {
      const call = { Struct: {}, type: { enum: ['call'] }, id: 'string' };
      const U1 = define({ union: [call], discriminator: 'type' }, options);
      const U2 = define(
        {
          union: [
            { ...call, timeout: '?number' },
            { Struct: {}, type: { enum: ['event'] }, name: 'string' },
          ],
          discriminator: 'type',
        },
        options,
      );
      // A newer decoder reads every older packet; an older one reads the old
      // branches of a newer sender and ignores their new fields.
      assert.deepEqual(U2.decode(U1.encode({ type: 'call', id: '1' })), {
        type: 'call',
        id: '1',
        timeout: null,
      });
      assert.deepEqual(U1.decode(U2.encode({ type: 'call', id: '1', timeout: 5 })), {
        type: 'call',
        id: '1',
      });
      // A new branch needs the decoders first, like an appended enum value.
      assert.throws(() => U1.decode(U2.encode({ type: 'event', name: 'x' })), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'type',
      });
      // A branch inserted before the others moves every later tag: breaking.
      const Moved = define(
        {
          union: [{ Struct: {}, type: { enum: ['event'] }, name: 'string' }, call],
          discriminator: 'type',
        },
        options,
      );
      assert.deepEqual(Moved.decode(U1.encode({ type: 'call', id: '1' })), {
        type: 'event',
        name: '1',
      });
      assert.notEqual(Moved.id, U2.id);
    });

    it('should keep the wire and change the id on renaming', () => {
      const Old = define({ name: 'string' }, options);
      const New = define({ fullName: 'string' }, options);
      assert.deepEqual(New.decode(Old.encode({ name: 'Alex' })), { fullName: 'Alex' });
      assert.notEqual(Old.id, New.id);
      assert.equal(Old.id, define({ name: 'string' }, { codegen: !options.codegen }).id);
    });
  });
}
