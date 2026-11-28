const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema, SchemaDefinitionError } = require('../../index.js');
const { resolve, register } = require('../../resolve.js');
const { BACKENDS, normalize } = require('../support/backends.js');
const { bounded } = require('../support/bounded.js');
const { define, named, model } = require('../support/schema.js');

const incompatible = (writer, reader, expected, options) => {
  assert.throws(
    () => resolve(writer, reader, options),
    (error) => {
      assert.ok(error instanceof SchemaDefinitionError);
      assert.equal(error.code, 'ALX_ERR_INCOMPATIBLE');
      if (expected.field !== undefined) assert.equal(error.field, expected.field);
      if (expected.message !== undefined) assert.equal(error.message, expected.message);
      return true;
    },
  );
};

for (const [backend, options] of BACKENDS) {
  describe(`Resolve (${backend})`, () => {
    it("should read the writer's wire under the reader's keys", () => {
      const definition = { id: 'number', fullName: 'string', legacy: '?string' };
      const V1 = define(definition, options);
      const V2 = named(
        'User',
        {
          email: { type: 'string', default: 'none' },
          id: 'number',
          name: { type: 'string', aliases: ['fullName'] },
          nick: '?string',
        },
        options,
      );
      const R = resolve(V1, V2);
      assert.equal(R.backend, backend);
      assert.equal(R.name, 'User');
      assert.deepEqual(R.keys, ['email', 'id', 'name', 'nick']);
      assert.equal(R.id, V1.id);
      assert.equal(R.toString(), V1.toString());
      assert.equal(R.layout, 'dense');
      const wire = V1.encode({ id: 1, fullName: 'Alex', legacy: 'x' });
      const decoded = R.decode(wire);
      assert.deepEqual(decoded, { email: 'none', id: 1, name: 'Alex', nick: null });
      assert.deepEqual(Object.keys(decoded), R.keys);
      // Written back as the writer writes: its positions, the reader's values.
      assert.deepEqual(R.encode({ id: 2, name: 'Bo', email: 'e' }), [2, 'Bo']);
      assert.deepEqual(V1.decode(R.encode(decoded)), { id: 1, fullName: 'Alex', legacy: null });
      assert.equal(R.stringify(decoded), '[1,"Alex"]');
      assert.deepEqual(R.parse('[1,"Alex","x"]'), decoded);
      assert.throws(() => R.decode([1, 'Alex', 'x', 4], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
      });
      assert.throws(() => R.decode([1]), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'name' });
      assert.throws(() => R.decode(['x', 'y']), { code: 'ALX_ERR_DECODE_TYPE', path: 'id' });
      // The same canonical form: nothing to resolve.
      const Same = define(definition, options);
      assert.equal(resolve(Same, V1), V1);
      // A collection of resolved records reads the writer's rows.
      assert.equal(R.list.id, V1.list.id);
      assert.deepEqual(R.list.decode([wire, [3, 'C']]), [
        decoded,
        { email: 'none', id: 3, name: 'C', nick: null },
      ]);
    });

    it("should follow the reader's options for validation", () => {
      const W = define({ a: 'number', b: '?string', c: 'string' }, options);
      const R = resolve(W, define({ a: 'number', b: 'string' }, options));
      // Required on decode is the reader's.
      assert.throws(() => R.decode([1, null, 'x']), { code: 'ALX_ERR_DECODE_REQUIRED', path: 'b' });
      // Encode trusts the values: c, required by the writer, has no value in
      // the reader's object and is written as null.
      assert.deepEqual(R.encode({ a: 1, b: 'x' }), [1, 'x', null]);
      const Loose = resolve(W, define({ a: 'number' }, { ...options, validate: false }));
      assert.deepEqual(Loose.decode(['x']), { a: 'x' });
    });

    it('should convert scalars', () => {
      const W = define(
        {
          i: 'integer',
          big: 'integer',
          d: { type: 'number', decimals: 2 },
          wide: { type: 'number', decimals: 2 },
          e: { enum: ['a', 'b', 'c'] },
          s: { enum: ['x', 'y'] },
          choice: 'string',
          f: { flags: ['read', 'write', 'old'] },
          gone: '?string',
          any: 'date',
        },
        options,
      );
      const R = resolve(
        W,
        define(
          {
            i: 'number',
            big: 'bigint',
            d: 'number',
            wide: { type: 'number', decimals: 4 },
            e: { enum: ['c', 'a'], required: false },
            s: 'string',
            choice: { enum: ['x', 'y'], default: 'y' },
            f: { flags: ['admin', 'write', 'read'] },
            gone: 'null',
            any: 'json',
          },
          options,
        ),
      );
      const wire = W.encode({
        i: 3,
        big: 2 ** 40,
        d: 1.25,
        wide: 2.5,
        e: 'b',
        s: 'y',
        choice: 'q',
        f: { read: true, old: true },
        gone: 'x',
        any: new Date(5),
      });
      assert.deepEqual(wire, [3, 2 ** 40, 125, 250, 1, 1, 'q', 5, 'x', 5]);
      const decoded = R.decode(wire);
      assert.deepEqual(normalize(decoded), {
        i: 3,
        big: { $bigint: String(2 ** 40) },
        d: 1.25,
        wide: 2.5,
        // An enum value the reader dropped: the default, else null when optional.
        e: null,
        s: 'y',
        choice: 'y',
        f: { admin: false, write: false, read: true },
        gone: null,
        any: { $date: 5 },
      });
      assert.deepEqual(R.decode([3, 1, 1, 1, 0, 0, 'x', 0, null, 1]).e, 'a');
      // Encoding goes through the writer's types.
      const back = R.encode({ ...decoded, e: 'a', choice: 'x', f: { write: true, admin: true } });
      assert.deepEqual(back, [3, 2 ** 40, 125, 250, 0, 1, 'x', 2, null, 5]);
      const valid = { ...decoded, e: 'a' };
      assert.deepEqual(R.encode({ ...valid, big: 7n })[1], 7);
      assert.deepEqual(R.encode({ ...valid, big: 7 })[1], 7);
      // The reader's null for a value the writer requires is written as null.
      assert.deepEqual(R.encode(decoded)[4], null);
      assert.throws(() => R.decode([1.5, 1, 1, 1, 0, 0, 'x', 0, null, 1]), { path: 'i' });
      assert.throws(() => R.decode([1, 1.5, 1, 1, 0, 0, 'x', 0, null, 1]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'big',
        message: 'Field "big" is not of expected type: integer',
      });
      assert.throws(() => R.decode([1, 1, 1, 1, 7, 0, 'x', 0, null, 1]), {
        code: 'ALX_ERR_DECODE_ENUM',
        message: 'Field "e" is not of enum: c, a',
      });
      assert.throws(() => R.decode([1, 1, 1, 1, 0, 7, 'x', 0, null, 1]), {
        code: 'ALX_ERR_DECODE_ENUM',
        message: 'Field "s" is not of enum: x, y',
      });
      assert.throws(() => R.decode([1, 1, 1, 1, 0, 0, 1, 0, null, 1]), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'choice',
      });
      assert.throws(() => R.decode([1, 1, 1, 1, 0, 0, 'x', 'x', null, 1]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'f',
      });
      // A value the reader cannot place in a required slot is an error.
      const Strict = resolve(W, define({ e: { enum: ['a'] } }, options));
      assert.throws(() => Strict.decode([1, 1, 1, 1, 1]), {
        code: 'ALX_ERR_DECODE_ENUM',
        path: 'e',
      });
      assert.deepEqual(Strict.decode([1, 1, 1, 1, 0]), { e: 'a' });
      // Trusted, the writer's value passes through.
      const Loose = resolve(W, define({ e: { enum: ['a'] } }, { ...options, validate: false }));
      assert.deepEqual(Loose.decode([1, 1, 1, 1, 1]), { e: 'b' });
      assert.deepEqual(Loose.decode([1, 1, 1, 1, 9]), { e: 9 });
      const LooseBig = resolve(W, define({ big: 'bigint' }, { ...options, validate: false }));
      assert.deepEqual(LooseBig.decode([1, 'x']), { big: 'x' });
      // The writer's required fields after it keep their places as nulls.
      assert.deepEqual(LooseBig.encode({ big: 'x' }), [null, 'x', ...Array(8).fill(null)]);
      const LooseFlags = resolve(
        W,
        define({ f: { flags: ['old'] } }, { ...options, validate: false }),
      );
      assert.deepEqual(LooseFlags.decode([1, 1, 1, 1, 0, 0, 'x', 'z']), { f: 'z' });
      assert.deepEqual(LooseFlags.decode([1, 1, 1, 1, 0, 0, 'x', [4]]), { f: { old: true } });
    });

    it('should convert without validation', () => {
      const W = define(
        { big: 'integer', e: { enum: ['a', 'b'] }, s: 'string', gone: '?string' },
        options,
      );
      const loose = { ...options, validate: false };
      const R = resolve(
        W,
        define({ big: 'bigint', e: { enum: ['a'] }, s: { enum: ['x'] }, gone: 'null' }, loose),
      );
      assert.deepEqual(R.decode([1, 0, 'x', 'dropped']), {
        big: 1n,
        e: 'a',
        s: 'x',
        gone: null,
      });
      assert.deepEqual(R.decode([1, 1, 'q']), { big: 1n, e: 'b', s: 'q', gone: null });
      assert.deepEqual(R.encode({ big: 2n, e: 'b', s: 'x', gone: 'any' }), [2, 1, 'x']);
      // The reader's null slot holds nothing: whatever it is given, it writes null.
      const Optional = define({ big: 'integer', gone: '?string' }, options);
      const Dropped = resolve(Optional, define({ gone: 'null', big: 'number' }, options));
      assert.deepEqual(Dropped.encode({ big: 1, gone: 'x' }), [1]);
      assert.deepEqual(Dropped.decode([1, 'x']), { gone: null, big: 1 });
      // One schema used twice resolves once, and both places share it.
      const twice = { Struct: {}, home: 'Address', work: 'Address' };
      const { Twice } = model({ Address: { Struct: {}, city: 'string' }, Twice: twice }, options);
      const Reader = model(
        {
          Address: { Struct: {}, city: 'string', zip: '?string' },
          Twice: { ...twice, note: '?string' },
        },
        options,
      ).Twice;
      const RT = resolve(Twice, Reader);
      assert.notEqual(RT, Reader);
      assert.equal(RT.toString(), '{home:@Address,work:@Address}');
      assert.deepEqual(RT.decode([['a'], ['b']]), {
        home: { city: 'a', zip: null },
        work: { city: 'b', zip: null },
        note: null,
      });
      assert.throws(() => RT.decode([['a'], [1]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'work.city',
      });
      assert.deepEqual(RT.encode({ home: { city: 'a', zip: 'z' }, work: { city: 'b' } }), [
        ['a'],
        ['b'],
      ]);
    });

    it('should resolve collections, tuples and nested records', () => {
      const W = define(
        {
          list: { array: { a: 'number', b: '?string' } },
          tags: { set: 'string' },
          seen: { map: { string: 'integer' } },
          prices: { object: { string: 'integer' } },
          pair: ['number', 'string', '?boolean'],
          short: ['number'],
          nested: { x: '?number', y: '?number' },
        },
        options,
      );
      const R = resolve(
        W,
        define(
          {
            nested: { y: '?number', z: { type: 'string', default: 'z' } },
            list: { set: { b: '?string', a: 'number' } },
            tags: { array: 'string' },
            seen: { map: { string: 'number' } },
            prices: { object: { string: 'bigint' } },
            pair: ['number', 'string'],
            short: ['number', '?string', { type: 'number', default: 3 }],
          },
          options,
        ),
      );
      const wire = W.encode({
        list: [{ a: 1 }, { a: 2, b: 'x' }],
        tags: ['t'],
        seen: new Map([['k', 4]]),
        prices: { tea: 5 },
        pair: [1, 'p', true],
        short: [9],
        nested: { x: 1, y: 2 },
      });
      const decoded = R.decode(wire);
      assert.deepEqual(normalize(decoded), {
        nested: { y: 2, z: 'z' },
        list: {
          $set: [
            { b: null, a: 1 },
            { b: 'x', a: 2 },
          ],
        },
        tags: ['t'],
        seen: { $map: [['k', 4]] },
        prices: { tea: { $bigint: '5' } },
        pair: [1, 'p'],
        short: [9, null, 3],
      });
      const back = R.encode(decoded);
      assert.deepEqual(back, [
        [[1], [2, 'x']],
        ['t'],
        ['k', 4],
        { tea: 5 },
        [1, 'p', null],
        [9],
        [null, 2],
      ]);
      assert.throws(
        () => R.decode([[[1], ['x']], ['t'], ['k', 4], { tea: 5 }, [1, 'p', true], [9], [1]]),
        {
          code: 'ALX_ERR_DECODE_TYPE',
          path: 'list[1].a',
        },
      );
      assert.throws(() => R.encode({ ...decoded, list: new Set([5]) }), {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: 'list[0]',
      });
      assert.throws(() => R.encode({ ...decoded, seen: { k: 1 } }), {
        code: 'ALX_ERR_ENCODE_MAP',
        path: 'seen',
      });
      // The writer's third element of `pair` is optional: the reader's two
      // elements leave it null.
      assert.deepEqual(R.encode(decoded)[4], [1, 'p', null]);
    });

    it('should pair the branches of unions by their values', () => {
      const W = define(
        {
          union: [
            { k: { enum: ['a'] }, x: 'number' },
            { k: { enum: ['b', 'c'] }, y: 'string' },
            { k: { enum: ['z'] }, n: '?number' },
          ],
          discriminator: 'k',
        },
        options,
      );
      const R = resolve(
        W,
        define(
          {
            union: [
              { y: '?string', k: { enum: ['c', 'b'] } },
              { k: { enum: ['a'] }, x: 'number', extra: { type: 'number', default: 9 } },
            ],
            discriminator: 'k',
          },
          options,
        ),
      );
      assert.deepEqual(R.decode(W.encode({ k: 'a', x: 1 })), { k: 'a', x: 1, extra: 9 });
      const c = R.decode(W.encode({ k: 'c', y: 'q' }));
      assert.deepEqual(c, { y: 'q', k: 'c' });
      assert.deepEqual(Object.keys(c), ['y', 'k']);
      assert.deepEqual(R.encode({ k: 'b', y: 'w' }), [1, 'w']);
      // The writer's branch the reader has no values of cannot be read, and the
      // reader cannot write a value the writer does not know.
      assert.throws(() => R.decode([3]), { code: 'ALX_ERR_DECODE_UNION', path: 'k' });
      assert.throws(() => R.decode(W.encode({ k: 'z' })), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'k',
      });
      assert.throws(() => R.encode({ k: 'z' }), { code: 'ALX_ERR_ENCODE_UNION', path: 'k' });
      assert.throws(() => R.encode({ k: 'q' }), { code: 'ALX_ERR_ENCODE_UNION', path: 'k' });
      const List = resolve(W.list, R.list);
      assert.deepEqual(List.decode([[0, 1]]), [{ k: 'a', x: 1, extra: 9 }]);
    });

    it('should resolve recursion and schemas reached by a reference', () => {
      const T1 = named('Tree', { v: 'number', kids: { array: 'Tree' }, x: '?string' }, options);
      const T2 = named(
        'Tree',
        { value: { type: 'number', aliases: ['v'] }, kids: { array: 'Tree' } },
        options,
      );
      const RT = resolve(T1, T2);
      const tree = { v: 1, kids: [{ v: 2, kids: [], x: 'a' }] };
      const read = { value: 1, kids: [{ value: 2, kids: [] }] };
      assert.deepEqual(RT.decode(T1.encode(tree)), read);
      assert.deepEqual(RT.encode(read), [1, [[2, []]]]);
      // Errors name the reader's keys, through the recursion.
      assert.throws(() => RT.decode([1, [['x', []]]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'kids[0].value',
      });
      // A recursion inside a schema reached by a reference compiles a codec of its own.
      const node = { Struct: {}, id: 'number', next: '?Node' };
      const head = { Struct: {}, head: 'Node', size: 'number' };
      const H1 = model({ Node: node, Head: head }, options).Head;
      const H2 = model(
        { Node: { ...node, tag: '?string' }, Head: { Struct: {}, size: 'number', head: 'Node' } },
        options,
      ).Head;
      const RH = resolve(H1, H2);
      const wire = H1.encode({ head: { id: 1, next: { id: 2 } }, size: 2 });
      const value = { id: 1, next: { id: 2, next: null, tag: null }, tag: null };
      assert.deepEqual(RH.decode(wire), { size: 2, head: value });
      assert.deepEqual(RH.encode({ size: 2, head: value }), wire);
      assert.throws(() => RH.decode([[1, ['x']], 2]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'head.next.id',
      });
      // The reader's maxDepth counts the levels of either recursion.
      const levels = (depth) => (depth === 1 ? [1, []] : [1, [levels(depth - 1)]]);
      const chain = (depth) => (depth === 1 ? [1] : [depth, chain(depth - 1)]);
      const short = { ...options, maxDepth: 3 };
      const ST = resolve(T1, Schema.from(T2, short));
      assert.deepEqual(ST.decode(levels(3)), RT.decode(levels(3)));
      assert.throws(() => ST.decode(levels(4)), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.equal(JSON.stringify(RT.encode(RT.decode(levels(600)))), JSON.stringify(levels(600)));
      const SH = resolve(H1, model({ Node: node, Head: head }, short).Head);
      assert.equal(SH.decode([chain(3), 3]).head.next.next.id, 1);
      assert.throws(() => SH.decode([chain(4), 4]), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.equal(RH.decode([chain(600), 600]).size, 600);
      // A layout inside a record reads the writer's layout.
      const P1 = define(
        { items: { array: { a: 'number' } } },
        { ...options, layout: { items: 'flat' } },
      );
      const P2 = define({ items: { array: { a: 'number', b: '?number' } } }, options);
      const RP = resolve(P1, P2);
      const items = [
        { a: 1, b: null },
        { a: 2, b: null },
      ];
      assert.deepEqual(RP.decode([[1, 2]]), { items });
      assert.deepEqual(RP.encode({ items }), [[1, 2]]);
      assert.throws(() => RP.decode([[1, 'x']]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'items[1].a',
      });
      // A reader json slot takes the writer's decoded value.
      const RJ = resolve(P1, define({ items: 'json' }, options));
      assert.deepEqual(RJ.decode([[1, 2]]), { items: [{ a: 1 }, { a: 2 }] });
      const Root = resolve(H1, define('json', options));
      assert.deepEqual(Root.decode(wire), {
        head: { id: 1, next: { id: 2, next: null } },
        size: 2,
      });
      assert.equal(Root.toString(), H1.toString());
    });

    it('should take layouts and sparse records from the writer', () => {
      const S1 = define({ a: '?number', b: '?string', c: '?number' }, { ...options, sparse: true });
      const RS = resolve(S1, define({ c: '?number', a: '?number' }, options));
      assert.equal(RS.layout, 'sparse');
      assert.deepEqual(RS.decode(S1.encode({ a: 1, b: 'x', c: 3 })), { c: 3, a: 1 });
      assert.deepEqual(RS.encode({ c: 5 }), [4, 5]);
      const C1 = define({ array: { a: 'number', b: 'string' } }, { ...options, layout: 'columns' });
      const RC = resolve(
        C1,
        define({ array: { b: 'string', a: 'number', z: '?string' } }, options),
      );
      assert.equal(RC.layout, 'columns');
      const rows = [
        { a: 1, b: 'x' },
        { a: 2, b: 'y' },
      ];
      assert.deepEqual(RC.decode(C1.encode(rows)), [
        { b: 'x', a: 1, z: null },
        { b: 'y', a: 2, z: null },
      ]);
      assert.deepEqual(RC.encode(rows), C1.encode(rows));
      // A wide sparse record skips the reader's missing fields in every segment.
      const wide = {};
      for (let i = 0; i < 40; i++) wide[`f${i}`] = '?number';
      const W = define(wide, { ...options, sparse: true });
      const RW = resolve(W, define({ f35: '?number', f2: '?number' }, options));
      assert.deepEqual(RW.decode(W.encode({ f1: 1, f2: 2, f31: 3, f35: 4 })), {
        f35: 4,
        f2: 2,
      });
      assert.deepEqual(RW.encode({ f2: 1, f35: 2 }), [4, 1, 16, 2]);
      assert.throws(() => RW.decode([1, 1, 7], { strict: true }), { code: 'ALX_ERR_DECODE_EXTRA' });
    });

    it('should resolve root scalars and tuples', () => {
      const R = resolve(define('?integer', options), define('bigint', options));
      assert.equal(R.decode(5), 5n);
      assert.throws(() => R.decode(null), { code: 'ALX_ERR_DECODE_REQUIRED' });
      assert.equal(R.encode(null), null);
      assert.equal(R.encode(7n), 7);
      const W = define(['number', 'string'], options);
      const T = resolve(W, define(['number'], options));
      assert.deepEqual(T.decode([1, 'x']), [1]);
      // The element the writer requires and the reader does not have is written as null.
      assert.deepEqual(T.encode([1]), [1, null]);
      const Required = resolve(define('integer', options), define('number', options));
      assert.equal(Required.decode(3), 3);
      assert.throws(() => Required.decode(null), { code: 'ALX_ERR_DECODE_REQUIRED' });
      assert.equal(Required.encode(null), null);
    });
  });
}

for (const [backend, options] of BACKENDS) {
  describe(`Resolve (${backend})`, () => {
    it("should write the writer's text from a resolved schema", () => {
      const W = define(
        {
          union: [
            { k: { enum: ['a'] }, n: 'integer', gone: 'integer' },
            { k: { enum: ['z'] }, at: 'date' },
          ],
          discriminator: 'k',
        },
        options,
      );
      for (const stringify of ['auto', 'builder']) {
        for (const validate of [true, false]) {
          const R = resolve(
            W,
            define(
              { union: [{ k: { enum: ['a'] }, n: 'integer' }], discriminator: 'k' },
              { ...options, stringify, validate },
            ),
          );
          const value = { k: 'a', n: 1 };
          const expected = (fn) => {
            try {
              return fn();
            } catch (error) {
              return `${error.code} ${error.path}`;
            }
          };
          assert.equal(
            expected(() => R.stringify(value)),
            expected(() => JSON.stringify(R.encode(value))),
          );
          assert.equal(
            expected(() => R.stringify({ k: 'z', at: new Date(1) })),
            expected(() => JSON.stringify(R.encode({ k: 'z', at: new Date(1) }))),
          );
        }
      }
    });
  });
}

describe('Resolve', () => {
  it('should read aliases in the option by reader path', () => {
    const W = define({ address: { town: 'string' }, orders: { array: { code: 'string' } } });
    const reader = define({ address: { city: 'string' }, orders: { array: { sku: 'string' } } });
    incompatible(W, reader, { field: 'address.city' });
    const R = resolve(W, reader, {
      aliases: { 'address.city': 'town', 'orders[].sku': ['old', 'code'] },
    });
    assert.deepEqual(R.decode([['Kyiv'], [['A-1']]]), {
      address: { city: 'Kyiv' },
      orders: [{ sku: 'A-1' }],
    });
    // A writer field is claimed once: the first reader field to name it wins.
    // metaschema refuses one alias on two fields, the option does not.
    const Twice = resolve(
      define({ a: 'string' }),
      define({ x: { type: 'string', aliases: ['a'] }, y: '?string' }),
      { aliases: { y: 'a' } },
    );
    assert.deepEqual(Twice.decode(['v']), { x: 'v', y: null });
    const Option = resolve(define({ a: 'string' }), define({ x: 'string', y: '?string' }), {
      aliases: { x: 'a', y: 'a' },
    });
    assert.deepEqual(Option.decode(['v']), { x: 'v', y: null });
    // A path no field of the reader is at would lose the value without a word.
    for (const path of ['adress.city', 'orders.sku', 'address.city.x']) {
      const aliases = { 'address.city': 'town', 'orders[].sku': 'code', [path]: 'x' };
      assert.throws(() => resolve(W, reader, { aliases }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        field: path,
        message: `Option "aliases" names no field of the reader at "${path}"`,
      });
    }
    for (const options of [
      1,
      { other: 1 },
      { aliases: [] },
      { aliases: { a: 1 } },
      { aliases: { a: [''] } },
    ]) {
      assert.throws(() => resolve(W, reader, options), { code: 'ALX_ERR_INVALID_OPTIONS' });
    }
    assert.equal(resolve(W, Schema.from(W), {}).toString(), W.toString());
    assert.equal(resolve(W, Schema.from(W), { aliases: undefined }).id, W.id);
    // Both sides are protoarray schemas: a metaschema one is built first.
    for (const [writer, other] of [
      [W, {}],
      [null, W],
      [W.source, W],
      [W, reader.source],
    ]) {
      assert.throws(() => resolve(writer, other), {
        code: 'ALX_ERR_SCHEMA_EXPECTED',
        message: 'Schema instance expected',
      });
    }
  });

  it('should install Schema.resolve with register()', () => {
    const W = define({ id: 'number', fullName: 'string' });
    const reader = define({ id: 'number', name: { type: 'string', aliases: ['fullName'] } });
    assert.equal(Schema.resolve, undefined);
    register();
    register();
    assert.equal(Schema.resolve, resolve);
    assert.ok(!Object.keys(Schema).includes('resolve'));
    assert.deepEqual(Schema.resolve(W, reader).decode([1, 'A']), { id: 1, name: 'A' });
  });

  it('should refuse what cannot be read when resolving', () => {
    const from = (definition) => define(definition);
    incompatible(from({ a: 'string' }), from({ a: 'string', b: 'number' }), {
      field: 'b',
      message: 'Field "b" is required and the writer does not have it at "b"',
    });
    incompatible(from({ a: 'number' }), from({ a: 'integer' }), {
      message: 'Cannot read number as integer at "a"',
    });
    incompatible(
      from({ a: { type: 'number', decimals: 4 } }),
      from({ a: { type: 'number', decimals: 2 } }),
      {
        field: 'a',
      },
    );
    incompatible(from({ a: 'number' }), from({ a: { type: 'number', decimals: 2 } }), {
      field: 'a',
    });
    incompatible(from({ a: { enum: [1, 2] } }), from({ a: 'string' }), { field: 'a' });
    incompatible(from({ a: 'string' }), from({ a: { x: 'string' } }), {
      message: 'Cannot read string as {x:string} at "a"',
    });
    incompatible(from({ a: { x: 'string' } }), from({ a: ['string'] }), { field: 'a' });
    incompatible(
      from({ a: { map: { string: 'number' } } }),
      from({ a: { map: { number: 'number' } } }),
      {
        field: 'a',
      },
    );
    incompatible(from({ a: 'null' }), from({ a: 'string' }), {
      message: 'The writer always sends null where the reader requires a value at "a"',
    });
    incompatible(from({ t: ['number'] }), from({ t: ['number', 'string'] }), {
      message: 'A required element the writer does not have at "t[1]"',
    });
    incompatible(
      from({ union: [{ k: { enum: ['a'] } }], discriminator: 'k' }),
      from({ union: [{ j: { enum: ['a'] } }], discriminator: 'j' }),
      { message: 'Cannot read a union on "k" as one on "j"' },
    );
    incompatible(
      from({ union: [{ k: { enum: ['a', 'b'] } }], discriminator: 'k' }),
      from({ union: [{ k: { enum: ['a'] } }, { k: { enum: ['b'] } }], discriminator: 'k' }),
      { message: 'The values a, b are split between branches' },
    );
    // A value of a branch the reader dropped is an error on decode, whichever
    // place it has in the branch; the others read as the reader's branch.
    for (const values of [
      ['a', 'b'],
      ['b', 'a'],
    ]) {
      const writer = from({ union: [{ k: { enum: values }, n: 'number' }], discriminator: 'k' });
      const reader = from({ union: [{ k: { enum: ['b'] }, n: 'number' }], discriminator: 'k' });
      const resolved = resolve(writer, reader);
      const at = values.indexOf('b');
      assert.deepEqual(resolved.decode([at, 1]), { k: 'b', n: 1 });
      assert.throws(() => resolved.decode([1 - at, 1]), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'k',
      });
      assert.deepEqual(resolved.encode({ k: 'b', n: 2 }), [at, 2]);
      assert.deepEqual(writer.decode(resolved.encode({ k: 'b', n: 2 })), { k: 'b', n: 2 });
    }
    // A null slot on the reader's side drops the writer's value; on the writer's
    // side it fills an optional reader slot.
    assert.deepEqual(resolve(from({ a: 'null' }), from({ a: '?string' })).decode([null]), {
      a: null,
    });
    assert.deepEqual(resolve(from({ a: { x: 'string' } }), from({ a: 'null' })).decode([['x']]), {
      a: null,
    });
  });

  it('should read through a referenced entity that changed', () => {
    const versions = [
      { city: 'string', street: 'string' },
      { street: 'string', city: 'string' },
    ].map(
      (address) =>
        model({ Address: { Struct: {}, ...address }, User: { Struct: {}, home: 'Address' } }).User,
    );
    const [writer, reader] = versions;
    const resolved = resolve(writer, reader);
    assert.notEqual(resolved, reader);
    assert.equal(resolved.id, writer.id);
    const wire = writer.encode({ home: { city: 'Kyiv', street: 'Main' } });
    assert.deepEqual(resolved.decode(wire), { home: { street: 'Main', city: 'Kyiv' } });
    // The same version, references and all: the reader itself.
    const same = Schema.from(writer);
    assert.equal(resolve(writer, same), same);
  });

  it('should resolve through an alias to the entity it stands for', () => {
    const versions = [{}, { 'y?': 'number' }].map(
      (more) =>
        model({
          Point: { Struct: {}, x: 'number', ...more },
          Spot: 'Point',
          Holder: { Struct: {}, p: 'Spot' },
        }).Holder,
    );
    const resolved = resolve(versions[0], versions[1]);
    assert.deepEqual(resolved.decode([[1]]), { p: { x: 1, y: null } });
    assert.deepEqual(resolved.encode({ p: { x: 1, y: 2 } }), [[1]]);
  });

  it("should give a resolved schema the writer's id, whatever its fingerprint", () => {
    const fingerprint = (text) => `v${text.length}`;
    const writer = define({ a: 'number' }, { fingerprint });
    const resolved = resolve(writer, define({ a: 'number', 'b?': 'string' }));
    assert.equal(resolved.id, writer.id);
    assert.equal(resolved.id, 'v10');
    const SIGNATURE = Symbol.for('alexify.protoarray.signature');
    assert.equal(resolved[SIGNATURE], writer[SIGNATURE]);
  });

  it("should hash a resolved schema with the writer's built-in fingerprint", () => {
    const writer = define({ a: 'number' }, { fingerprint: 'fnv1a64' });
    const resolved = resolve(writer, define({ a: 'number', 'b?': 'string' }));
    assert.equal(resolved.id, writer.id);
    assert.match(resolved.id, /^[0-9a-f]{16}$/);
    // What it derives hashes with the same width.
    assert.equal(resolved.list.id, writer.list.id);
    assert.match(resolved.list.id, /^[0-9a-f]{16}$/);
  });

  it('should fail with an error, not a RangeError, on a chain too long for the stack', () => {
    const chain = (extra) => {
      const entities = {};
      for (let i = 0; i < 10000; i++) {
        entities[`E${i}`] = {
          fields: { n: { type: `E${i + 1}`, one: `E${i + 1}`, required: false } },
        };
      }
      entities.E10000 = { fields: { v: { type: 'number' }, ...extra } };
      return Schema.from({ format: 1, root: 'E0', entities }, { codegen: false });
    };
    const writer = chain({});
    const reader = chain({ w: { type: 'string', required: false } });
    incompatible(writer, reader, { message: 'The schemas are nested too deeply to resolve' });
  });

  it('should resolve a root scalar that changes its optionality only', () => {
    const pairs = [
      ['string', '?string'],
      ['?string', 'string'],
    ];
    for (const [w, r] of pairs) {
      const writer = define(w);
      const reader = define(r);
      const resolved = resolve(writer, reader);
      assert.equal(resolved.decode('x'), 'x');
      assert.equal(resolved.id, writer.id);
    }
    assert.equal(resolve(define('string'), define('?string')).decode(null), null);
    assert.throws(() => resolve(define('?string'), define('string')).decode(null), {
      code: 'ALX_ERR_DECODE_REQUIRED',
    });
  });

  it('should not make a resolved schema a version of its own', () => {
    const { SchemaRegistry } = require('../../registry.js');
    const writer = define({ a: 'number' });
    const reader = define({ a: 'number', 'b?': 'string' }, { stringify: 'native' });
    const resolved = resolve(writer, reader);
    for (const [w, r] of [
      [resolved, reader],
      [writer, resolved],
    ]) {
      assert.throws(() => resolve(w, r), {
        code: 'ALX_ERR_SCHEMA_EXPECTED',
        message: 'A resolved schema is no version to resolve: give its writer or its reader',
      });
    }
    assert.throws(() => new SchemaRegistry([resolved]), {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
      message: 'A resolved schema is no version of its own: give its writer or its reader',
    });
    // It keeps the reader's options: here, no text builder.
    const SETTINGS = Symbol.for('alexify.protoarray.settings');
    assert.equal(resolved[SETTINGS].stringify, 'native');
  });

  // Linear, this takes a fraction of a second; quadratic, it takes minutes, past the runner's
  // timeout, which fails it (`bounded`).
  const reversed = () => {
    const values = Array.from({ length: 200_000 }, (_, i) => `v${i}`);
    const enums = (list) => define({ e: { enum: list } });
    const resolved = resolve(enums(values), enums(values.slice().reverse()));
    assert.deepEqual(resolved.decode([3]), { e: 'v3' });
  };
  it(
    'should resolve long enums and many branches in linear time',
    { timeout: 20_000 },
    bounded(reversed),
  );
});
