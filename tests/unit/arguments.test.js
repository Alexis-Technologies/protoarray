const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema, DecodeError } = require('../../index.js');
const { SchemaRegistry } = require('../../registry.js');
const { resolve } = require('../../resolve.js');
const stream = require('../../stream.js');
const { ms, define, named, model } = require('../support/schema.js');

const collect = async (iterable) => {
  const out = [];
  for await (const value of iterable) out.push(value);
  return out;
};

const User = named('User', { id: 'number', name: '?string' });

describe('Absent arguments: null as undefined', () => {
  it('should encode an envelope with null options as without options', () => {
    const registry = new SchemaRegistry([User]);
    const value = { id: 1, name: 'a' };
    assert.deepEqual(registry.encode(User, value, null), registry.encode(User, value));
  });

  it('should decode an envelope with a null reader as its writer wrote it', () => {
    const registry = new SchemaRegistry([User]);
    const envelope = registry.encode(User, { id: 1 });
    assert.deepEqual(registry.decode(envelope, null, null), registry.decode(envelope));
    assert.throws(() => registry.decode(['nope', []], null), {
      code: 'ALX_ERR_DECODE_SCHEMA',
      schema: '',
      id: 'nope',
    });
  });

  it('should build every entity of a snapshot with null options', () => {
    const snapshot = new ms.Model({}, new Map([['User', { Struct: {}, id: 'number' }]])).toJSON();
    const schemas = Schema.fromModel(snapshot, null);
    assert.deepEqual(Object.keys(schemas), ['User']);
    assert.deepEqual(schemas.User.encode({ id: 1 }), [1]);
  });

  it('should refuse undefined as the values of encodeEach and decodeEach', () => {
    assert.throws(() => User.encodeEach(undefined), {
      code: 'ALX_ERR_ENCODE_ITERABLE',
      schema: 'User',
    });
    assert.throws(
      () => User.decodeEach(undefined),
      (error) => error instanceof DecodeError && error.code === 'ALX_ERR_DECODE_STRUCTURE',
    );
  });

  it('should refuse undefined as the source of the stream parsers', () => {
    assert.throws(() => stream.parseLines(User, undefined), { code: 'ALX_ERR_DECODE_STRUCTURE' });
    assert.throws(() => stream.parseItems(User.list, undefined), {
      code: 'ALX_ERR_DECODE_STRUCTURE',
    });
  });

  it('should parse streams with null options as without options', async () => {
    assert.deepEqual(await collect(stream.parseLines(User, '[1]\n', null)), [
      { id: 1, name: null },
    ]);
    assert.deepEqual(await collect(stream.parseItems(User.list, '[[1,null,2]]', null)), [
      { id: 1, name: null },
    ]);
  });

  it('should write an undefined item of a collection as null', () => {
    const values = [{ id: 1 }, undefined];
    const text = [...stream.stringifyItems(User.list, values)].join('');
    assert.equal(text, '[[1],null]');
    assert.equal(text, User.list.stringify(values));
  });
});

describe('Edge cases of the options', () => {
  it('should refuse a layout record whose place holds a record', () => {
    const layout = { orders: { items: 'columns' } };
    assert.throws(() => define({ orders: { array: { sku: 'string' } } }, { layout }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
    });
  });

  it('should skip a hole in a list of paths, which names no place', () => {
    const sparse = [];
    sparse[1] = '';
    assert.throws(() => define({ a: 'number' }, { sparse }), {
      code: 'ALX_ERR_INVALID_OPTIONS',
      message: /names no place of the schema/,
    });
  });
});

describe('Ids of resolved schemas', () => {
  it('should compute the id of a resolved list through an inner recursion', () => {
    const node = { Struct: {}, id: 'number', next: '?Node' };
    const writer = model({ Node: node, Head: { Struct: {}, head: 'Node' } }).Head;
    const reader = model({
      Node: { ...node, tag: '?string' },
      Head: { Struct: {}, head: 'Node' },
    }).Head;
    const list = resolve(writer, reader).list;
    assert.equal(typeof list.id, 'string');
  });
});
