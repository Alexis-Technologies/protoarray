const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema, SchemaDefinitionError, EncodeError, DecodeError } = require('../../index.js');
const { BACKENDS } = require('../support/backends.js');
const { define, named } = require('../support/schema.js');

// wrpc's packets: the discriminator `type` lives inside every branch. A
// struct that starts with `type` reads as the long form in metaschema, so
// each branch names its kind first.
const Call = {
  Struct: {},
  type: { enum: ['call'] },
  id: 'string',
  method: 'string',
  args: '?json',
};
const Event = { Struct: {}, type: { enum: ['event'] }, name: 'string', data: '?json' };
const Ping = { Struct: {}, type: { enum: ['ping', 'pong'] } };

// A definition metaschema reads and protoarray refuses: the errors of the
// definition itself are metaschema's.
const invalid = (definition, code, message, options) => {
  assert.throws(
    () => named('T', definition, options),
    (error) => {
      assert.ok(error instanceof SchemaDefinitionError);
      assert.equal(error.code, code);
      if (message !== undefined) assert.equal(error.message, message);
      return true;
    },
  );
};

for (const [backend, options] of BACKENDS) {
  const Packet = named('Packet', { union: [Call, Event, Ping], discriminator: 'type' }, options);

  describe(`Union (${backend})`, () => {
    it('should lead with the tag and not carry the discriminator twice', () => {
      assert.equal(Packet.backend, backend);
      const call = { type: 'call', id: '7', method: 'auth/signIn', args: ['a', 'b'] };
      assert.deepEqual(Packet.encode(call), [0, '7', 'auth/signIn', ['a', 'b']]);
      assert.deepEqual(Packet.decode([0, '7', 'auth/signIn', ['a', 'b']]), call);
      assert.deepEqual(Packet.encode({ type: 'event', name: 'chat/msg' }), [1, 'chat/msg']);
      assert.deepEqual(Packet.decode([1, 'chat/msg']), {
        type: 'event',
        name: 'chat/msg',
        data: null,
      });
      // A branch with several values: the tag is the value's place among all of them.
      assert.deepEqual(Packet.encode({ type: 'ping' }), [2]);
      assert.deepEqual(Packet.encode({ type: 'pong' }), [3]);
      assert.deepEqual(Packet.decode([3]), { type: 'pong' });
      assert.equal(Packet.stringify({ type: 'pong', extra: 1 }), '[3]');
      assert.deepEqual(Packet.parse('[1,"n",{"a":1}]'), {
        type: 'event',
        name: 'n',
        data: { a: 1 },
      });
    });

    it("should keep the branch's key order in decoded objects", () => {
      const Shape = define(
        {
          union: [
            { r: 'number', kind: { enum: ['circle'] } },
            { w: 'number', h: '?number', kind: { enum: ['rect'] } },
          ],
          discriminator: 'kind',
        },
        options,
      );
      const circle = Shape.decode([0, 2]);
      assert.deepEqual(Object.keys(circle), ['r', 'kind']);
      assert.deepEqual(circle, { r: 2, kind: 'circle' });
      assert.deepEqual(Object.keys(Shape.decode([1, 3])), ['w', 'h', 'kind']);
      assert.deepEqual(Shape.encode({ kind: 'rect', w: 3 }), [1, 3]);
      assert.deepEqual(Shape.keys, []);
      assert.equal(Shape.layout, 'dense');
      assert.equal(
        Shape.toString(),
        'union(kind)[{r:number,kind:enum(circle)}|{w:number,h:?number,kind:enum(rect)}]',
      );
    });

    it('should carry a union as a field, an array item and a list', () => {
      const Envelope = define(
        { v: 'number', packet: Packet.source, batch: { array: Packet.source, required: false } },
        options,
      );
      const value = {
        v: 1,
        packet: { type: 'ping' },
        batch: [
          { type: 'event', name: 'x' },
          { type: 'call', id: '1', method: 'm' },
        ],
      };
      const wire = [
        1,
        [2],
        [
          [1, 'x'],
          [0, '1', 'm'],
        ],
      ];
      assert.deepEqual(Envelope.encode(value), wire);
      assert.deepEqual(Envelope.decode(wire), {
        v: 1,
        packet: { type: 'ping' },
        batch: [
          { type: 'event', name: 'x', data: null },
          { type: 'call', id: '1', method: 'm', args: null },
        ],
      });
      assert.deepEqual(Envelope.encode({ v: 1, packet: { type: 'pong' } }), [1, [3]]);
      // A wrpc batch: an array of packets, each one an array that starts with a number.
      assert.deepEqual(Packet.list.encode(value.batch), wire[2]);
      assert.deepEqual(Packet.list.decode(wire[2]), Envelope.decode(wire).batch);
      assert.equal(Packet.list.toString(), `[${Packet.toString()}]`);
      const Inline = define(
        { p: { union: [Ping, Event], discriminator: 'type', required: false } },
        options,
      );
      assert.deepEqual(Inline.encode({}), []);
      assert.deepEqual(Inline.decode([]), { p: null });
      assert.deepEqual(Inline.encode({ p: { type: 'event', name: 'n' } }), [[2, 'n']]);
    });

    it('should let a branch refer to the union by name', () => {
      const Node = named(
        'Node',
        {
          union: [
            { Struct: {}, type: { enum: ['leaf'] }, v: 'number' },
            { Struct: {}, type: { enum: ['pair'] }, left: 'Node', right: 'Node' },
          ],
          discriminator: 'type',
        },
        options,
      );
      const tree = {
        type: 'pair',
        left: { type: 'leaf', v: 1 },
        right: { type: 'pair', left: { type: 'leaf', v: 2 }, right: { type: 'leaf', v: 3 } },
      };
      const wire = [1, [0, 1], [1, [0, 2], [0, 3]]];
      assert.deepEqual(Node.encode(tree), wire);
      assert.deepEqual(Node.decode(wire), tree);
      assert.throws(() => Node.decode([1, [0, 1], [1, [0, 2], [7]]]), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'right.right.type',
      });
      assert.throws(() => Node.decode([1, [0, 'x'], [0, 3]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'left.v',
      });
      assert.throws(() => Node.encode({ ...tree, left: { type: 'nope' } }), {
        code: 'ALX_ERR_ENCODE_UNION',
        path: 'left.type',
      });
    });

    it('should build anew the branches given as schemas', () => {
      const CallSchema = named('Call', Call, { ...options, validate: false });
      const EventSchema = named('Event', Event, options);
      const Mixed = define(
        { union: [CallSchema.source, EventSchema.source], discriminator: 'type' },
        options,
      );
      assert.deepEqual(Mixed.encode({ type: 'event', name: 'n' }), [1, 'n']);
      assert.deepEqual(Mixed.decode([0, 'i', 'm']), {
        type: 'call',
        id: 'i',
        method: 'm',
        args: null,
      });
      // The union's options apply to its branches, not those of the schemas they came from.
      assert.throws(() => Mixed.decode([0, 1, 'm']), { code: 'ALX_ERR_DECODE_TYPE', path: 'id' });
      assert.equal(
        Mixed.toString(),
        define({ union: [Call, Event], discriminator: 'type' }).toString(),
      );
    });

    it('should always check the discriminator and the tag', () => {
      const loose = Schema.from(Packet, { ...options, validate: false });
      for (const schema of [Packet, loose]) {
        for (const value of [{}, { type: 'nope' }, { type: null }, { type: 'Call' }]) {
          assert.throws(
            () => schema.encode(value),
            (error) => {
              assert.ok(error instanceof EncodeError);
              assert.equal(error.code, 'ALX_ERR_ENCODE_UNION');
              assert.equal(error.path, 'type');
              assert.equal(error.schema, 'Packet');
              assert.equal(error.message, 'Field "type" is not of union: call, event, ping, pong');
              return true;
            },
          );
        }
        for (const wire of [[], [4], [-1], [1.5], ['0'], [null, 'x']]) {
          assert.throws(
            () => schema.decode(wire),
            (error) => {
              assert.ok(error instanceof DecodeError);
              assert.equal(error.code, 'ALX_ERR_DECODE_UNION');
              assert.equal(error.path, 'type');
              return true;
            },
          );
        }
        assert.throws(() => schema.encode(5), { code: 'ALX_ERR_ENCODE_OBJECT', path: '' });
        assert.throws(() => schema.decode('x'), { code: 'ALX_ERR_DECODE_STRUCTURE', path: '' });
      }
      // Without validation the fields themselves are trusted, as in any struct.
      assert.deepEqual(loose.decode([0, 1]), { type: 'call', id: 1, method: null, args: null });
      assert.deepEqual(loose.encode({ type: 'call' }), [0, null, null]);
      // The other fields of a value are trusted on the way in, whatever validate says.
      assert.deepEqual(Packet.encode({ type: 'call' }), [0, null, null]);
      assert.throws(() => Packet.decode([0, 1, 'm']), { code: 'ALX_ERR_DECODE_TYPE', path: 'id' });
    });

    it('should trim trailing optionals down to the tag', () => {
      assert.deepEqual(Packet.encode({ type: 'event', name: 'n', data: null }), [1, 'n']);
      const Optional = define(
        {
          union: [{ Struct: {}, type: { enum: ['a'] }, x: '?number', y: '?number' }],
          discriminator: 'type',
        },
        options,
      );
      assert.deepEqual(Optional.encode({ type: 'a' }), [0]);
      assert.deepEqual(Optional.encode({ type: 'a', x: 1 }), [0, 1]);
      assert.deepEqual(Optional.encode({ type: 'a', y: 1 }), [0, null, 1]);
      assert.deepEqual(Optional.decode([0]), { type: 'a', x: null, y: null });
    });

    it('should count the tag in strict decoding', () => {
      assert.deepEqual(Packet.decode([1, 'n', 1, 'future']), {
        type: 'event',
        name: 'n',
        data: 1,
      });
      assert.deepEqual(Packet.decode([1, 'n', 1], { strict: true }).data, 1);
      assert.throws(() => Packet.decode([1, 'n', 1, 'future'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '',
      });
      assert.throws(() => Packet.decode([2, 'x'], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
      });
    });

    it('should carry the path of errors inside a branch', () => {
      const Envelope = define({ batch: { array: Packet.source } }, options);
      assert.throws(
        () =>
          Envelope.decode([
            [
              [0, '1', 'm'],
              [1, 2],
            ],
          ]),
        {
          code: 'ALX_ERR_DECODE_TYPE',
          path: 'batch[1].name',
        },
      );
      assert.throws(() => Envelope.decode([[[0, '1', 'm'], [9]]]), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'batch[1].type',
      });
      assert.throws(() => Envelope.decode([[[0, '1', 'm'], null]]), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: 'batch[1]',
        message: 'Field "batch[1]" is not of expected type: object',
      });
      // On the way in only the tag is looked up: the rest of the value is trusted.
      assert.deepEqual(Envelope.encode({ batch: [{ type: 'call', id: '1', method: 'm' }, null] }), [
        [[0, '1', 'm'], null],
      ]);
      assert.deepEqual(Envelope.encode({ batch: [{ type: 'event' }] }), [[[1, null]]]);
      assert.throws(() => Envelope.encode({ batch: [{ type: 'x' }] }), {
        code: 'ALX_ERR_ENCODE_UNION',
        path: 'batch[0].type',
      });
    });
  });
}

describe('Union', () => {
  it('should refuse invalid definitions', () => {
    // metaschema reads a union without a discriminator; protoarray has no wire for it.
    invalid({ union: [Call, Event] }, 'ALX_ERR_INVALID_UNION', 'A union needs a discriminator');
    invalid(
      { union: ['string', 'number'] },
      'ALX_ERR_INVALID_UNION',
      'A union needs a discriminator',
    );
    // The tag is the index of a value among all of them: 1 and '1' would share it.
    invalid(
      {
        union: [
          { Struct: {}, type: { enum: [1] } },
          { Struct: {}, type: { enum: ['1'] } },
        ],
        discriminator: 'type',
      },
      'ALX_ERR_INVALID_UNION',
      'The values of the discriminator must be unique',
    );
    // A sparse branch would put its mask where the tag goes.
    invalid(
      { union: [Event, Call], discriminator: 'type' },
      'ALX_ERR_INVALID_OPTIONS',
      'Option "sparse" takes no branch of a union at "[1]"',
      {
        sparse: ['[1]'],
      },
    );
    invalid(
      {
        union: [Call, { Struct: {}, type: { enum: ['x'] }, next: 'Missing' }],
        discriminator: 'type',
      },
      'ALX_ERR_UNKNOWN_REFERENCE',
      'Unknown reference "Missing" at "[1].next"',
    );
    invalid({ union: [Call], discriminator: 'type' }, 'ALX_ERR_INVALID_OPTIONS', undefined, {
      sparse: true,
    });
    invalid(
      { array: { union: [Call], discriminator: 'type' } },
      'ALX_ERR_INVALID_OPTIONS',
      undefined,
      {
        layout: 'flat',
      },
    );
    // A key named `union` after the first one is a field like any other.
    assert.deepEqual(define({ id: 'number', union: 'string' }).keys, ['id', 'union']);
  });

  it('should follow the branches and their order in the id', () => {
    const a = define({ union: [Call, Event], discriminator: 'type' });
    const b = define({ union: [Event, Call], discriminator: 'type' });
    const c = define({ union: [Call, Event], discriminator: 'type' }, { codegen: false });
    assert.notEqual(a.id, b.id);
    assert.equal(a.id, c.id);
    assert.match(a.toString(), /^union\(type\)\[\{type:enum\(call\),id:string/);
  });
});

// Numeric discriminator values, unions inside layouts and sparse records, and
// hostile discriminator keys: the tag is an index, whatever the values are.
for (const [backend, options] of BACKENDS) {
  describe(`Union (${backend})`, () => {
    it('should match numeric discriminator values exactly', () => {
      const Code = define(
        {
          union: [
            { Struct: {}, code: { enum: [1] }, a: 'string' },
            { Struct: {}, code: { enum: [2, 3] } },
          ],
          discriminator: 'code',
        },
        options,
      );
      assert.deepEqual(Code.encode({ code: 1, a: 'x' }), [0, 'x']);
      assert.deepEqual(Code.encode({ code: 3 }), [2]);
      assert.deepEqual(Code.decode([2]), { code: 3 });
      for (const value of ['1', '3', 1.5, true, [1], { valueOf: () => 1 }]) {
        assert.throws(() => Code.encode({ code: value }), {
          code: 'ALX_ERR_ENCODE_UNION',
          path: 'code',
        });
      }
      assert.throws(() => Code.decode([3]), { code: 'ALX_ERR_DECODE_UNION', path: 'code' });
    });

    it('should carry unions inside layouts and sparse records', () => {
      const Packet = named(
        'Packet',
        { union: [Call, Event, Ping], discriminator: 'type' },
        options,
      );
      const value = [{ p: { type: 'call', id: '1', method: 'm' } }, { p: { type: 'ping' } }];
      for (const layout of ['rows', 'flat', 'columns']) {
        const Grid = define({ array: { p: Packet.source, n: '?number' } }, { ...options, layout });
        const wire = Grid.encode(value);
        assert.deepEqual(Grid.decode(wire), [
          { p: { type: 'call', id: '1', method: 'm', args: null }, n: null },
          { p: { type: 'ping' }, n: null },
        ]);
        assert.deepEqual(Grid.decode(wire, { strict: true }), Grid.decode(wire));
        assert.throws(() => Grid.encode([{ p: { type: 'nope' } }]), {
          code: 'ALX_ERR_ENCODE_UNION',
          path: '[0].p.type',
        });
      }
      const Flat = define({ array: { p: Packet.source } }, { ...options, layout: 'flat' });
      assert.throws(() => Flat.decode([[2, 'extra']], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '[0].p',
      });
      const Sparse = define(
        { a: '?number', p: { union: [Call, Ping], discriminator: 'type', required: false } },
        { ...options, sparse: true },
      );
      assert.deepEqual(Sparse.encode({ p: { type: 'pong' } }), [2, [2]]);
      assert.deepEqual(Sparse.decode([2, [2]]), { a: null, p: { type: 'pong' } });
      assert.throws(() => Sparse.decode([2, [2, 'x']], { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: 'p',
      });
      assert.throws(() => Sparse.decode([2, [7]]), {
        code: 'ALX_ERR_DECODE_UNION',
        path: 'p.type',
      });
    });

    it('should handle hostile discriminator keys and values', () => {
      const LS = String.fromCharCode(0x2028);
      const key = `t"\\${LS}`;
      const values = ['a"b', `c\\${LS}`, 'd*/e'];
      const Hostile = define(
        {
          union: [
            { [key]: { enum: values.slice(0, 2) }, v: 'string' },
            { [key]: { enum: values.slice(2) } },
          ],
          discriminator: key,
        },
        options,
      );
      assert.deepEqual(Hostile.encode({ [key]: values[1], v: 'x' }), [1, 'x']);
      assert.deepEqual(Hostile.decode([2]), { [key]: 'd*/e' });
      assert.deepEqual(Hostile.decode([0, 'y']), { [key]: 'a"b', v: 'y' });
      assert.throws(() => Hostile.encode({ [key]: 'nope' }), {
        code: 'ALX_ERR_ENCODE_UNION',
        path: key,
        message: `Field "${key}" is not of union: ${values.join(', ')}`,
      });
    });
  });
}
