const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { Schema, DecodeError, EncodeError, encodeEach, decodeEach } = require('../../index.js');
const stream = require('../../stream.js');
const { BACKENDS, normalize } = require('../support/backends.js');
const { generate } = require('../support/generate.js');
const { define, named } = require('../support/schema.js');

const collect = async (iterable) => {
  const out = [];
  for await (const value of iterable) out.push(value);
  return out;
};

const rejects = async (iterable, expected) => {
  await assert.rejects(() => collect(iterable), expected);
};

const from = async function* (list) {
  for (const value of list) yield value;
};

// ReadableStream.from is newer than Node.js 18.
const streamOf = (list) =>
  new ReadableStream({
    start(controller) {
      for (const value of list) controller.enqueue(value);
      controller.close();
    },
  });

// The bytes of a text, cut into chunks of `size` bytes: multi-byte characters
// and escapes end up split between chunks.
const bytes = (text, size) => {
  const all = new TextEncoder().encode(text);
  const out = [];
  for (let i = 0; i < all.length; i += size) out.push(all.slice(i, i + size));
  return out;
};

for (const [backend, options] of BACKENDS) {
  const User = named('User', { id: 'number', name: '?string' }, options);

  describe(`Stream (${backend})`, () => {
    it('should encode and decode each item with encodeEach and decodeEach', async () => {
      assert.deepEqual([...User.encodeEach([{ id: 1 }, { id: 2, name: 'x' }])], [[1], [2, 'x']]);
      assert.deepEqual([...encodeEach(User, new Set([{ id: 3 }]))], [[3]]);
      assert.deepEqual(await collect(User.encodeEach(from([{ id: 4 }]))), [[4]]);
      assert.deepEqual(
        [...User.decodeEach([[1], [2, 'x']])],
        [
          { id: 1, name: null },
          { id: 2, name: 'x' },
        ],
      );
      assert.deepEqual(await collect(decodeEach(User, from([[5]]))), [{ id: 5, name: null }]);
      assert.throws(() => [...User.decodeEach([[1, 'x', 3]], { strict: true })], {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '[0]',
      });
      // An error names the index of its value, and the schema.
      const Owner = named('Owner', { id: 'number', home: { city: 'string' } }, options);
      assert.throws(
        () => [
          ...Owner.encodeEach([
            { id: 1, home: { city: 'K' } },
            { id: 2, home: 5 },
          ]),
        ],
        (error) => {
          assert.ok(error instanceof EncodeError);
          assert.equal(error.code, 'ALX_ERR_ENCODE_OBJECT');
          assert.equal(error.path, '[1].home');
          assert.equal(error.schema, 'Owner');
          return true;
        },
      );
      await rejects(User.decodeEach(from([[1], ['x']])), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1].id',
        schema: 'User',
      });
      assert.throws(() => [...User.encodeEach([null])], {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[0]',
      });
      // Lazy: nothing is converted before it is asked for.
      const lazy = User.encodeEach([{ id: 1 }, null]);
      assert.deepEqual(lazy.next().value, [1]);
      for (const bad of ['ab', 1, null, {}]) {
        assert.throws(() => User.encodeEach(bad), {
          code: 'ALX_ERR_ENCODE_ITERABLE',
          message: 'Value is not iterable',
          schema: 'User',
        });
        assert.throws(
          () => User.decodeEach(bad),
          (error) => {
            assert.ok(error instanceof DecodeError);
            assert.equal(error.code, 'ALX_ERR_DECODE_STRUCTURE');
            assert.equal(error.message, 'Value is not iterable');
            return true;
          },
        );
      }
    });

    it('should write and read NDJSON lines', async () => {
      const values = [{ id: 1 }, { id: 2, name: 'é"\n' }];
      const text = [...stream.stringifyLines(User, values)].join('');
      assert.equal(text, '[1]\n[2,"é\\"\\n"]\n');
      assert.deepEqual(await collect(stream.stringifyLines(User, from(values))), [
        '[1]\n',
        '[2,"é\\"\\n"]\n',
      ]);
      assert.throws(() => [...stream.stringifyLines(User, [{ id: 1 }, 5])], {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[1]',
        schema: 'User',
      });
      const decoded = [
        { id: 1, name: null },
        { id: 2, name: 'é"\n' },
      ];
      assert.deepEqual(await collect(stream.parseLines(User, text)), decoded);
      for (const size of [1, 2, 3, 7]) {
        assert.deepEqual(await collect(stream.parseLines(User, bytes(text, size))), decoded);
        assert.deepEqual(await collect(stream.parseLines(User, from(bytes(text, size)))), decoded);
      }
      // CRLF, blank lines and a last line without its newline.
      const crlf = '\r\n[1]\r\n  \n\n[2,"x"]';
      assert.deepEqual(await collect(stream.parseLines(User, [crlf])), [
        { id: 1, name: null },
        { id: 2, name: 'x' },
      ]);
      // A ReadableStream is read through its reader, async-iterable or not.
      const readable = streamOf(bytes(text, 3));
      const reader = { getReader: () => readable.getReader() };
      assert.deepEqual(await collect(stream.parseLines(User, reader)), decoded);
      // Errors name the value's index.
      await rejects(stream.parseLines(User, '[1]\n[2,'), (error) => {
        assert.equal(error.code, 'ALX_ERR_DECODE_JSON');
        assert.equal(error.path, '[1]');
        assert.ok(error.cause instanceof SyntaxError);
        return true;
      });
      await rejects(stream.parseLines(User, '[1]\n["x"]\n'), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1].id',
      });
      await rejects(stream.parseLines(User, '[1,null,2]\n', { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '[0]',
      });
      await rejects(stream.parseLines(User, [new Uint8Array([0x5b, 0xff, 0x5d])]), (error) => {
        assert.equal(error.code, 'ALX_ERR_DECODE_JSON');
        assert.ok(error.cause instanceof TypeError);
        return true;
      });
      // A multi-byte character cut off at the end.
      await rejects(stream.parseLines(User, [new Uint8Array([0x5b, 0x31, 0x5d, 0x0a, 0xc3])]), {
        code: 'ALX_ERR_DECODE_JSON',
      });
      assert.throws(() => stream.parseLines(User, 1), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        message: 'Value is not iterable',
      });
      assert.throws(() => stream.parseLines({}, ''), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
      assert.throws(() => stream.stringifyLines({}, []), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
    });

    it('should transform items with TransformStreams', async () => {
      const lines = await collect(
        streamOf([{ id: 1 }, { id: 2 }]).pipeThrough(stream.stringifyStream(User)),
      );
      assert.deepEqual(lines, ['[1]\n', '[2]\n']);
      const values = await collect(
        streamOf(bytes('[1]\n[2,"é"]\n[3]', 2)).pipeThrough(stream.parseStream(User)),
      );
      assert.deepEqual(values, [
        { id: 1, name: null },
        { id: 2, name: 'é' },
        { id: 3, name: null },
      ]);
      await rejects(streamOf([{ id: 1 }, 'x']).pipeThrough(stream.stringifyStream(User)), {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[1]',
      });
      await rejects(streamOf(['[1]\n["x"]']).pipeThrough(stream.parseStream(User)), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1].id',
      });
      await rejects(
        streamOf(['[1,null,9]\n']).pipeThrough(stream.parseStream(User, { strict: true })),
        { code: 'ALX_ERR_DECODE_EXTRA', path: '[0]' },
      );
      assert.throws(() => stream.stringifyStream({}), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
      assert.throws(() => stream.parseStream({}), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
    });

    it('should stream the items of a large array', async () => {
      const Users = User.list;
      const values = [{ id: 1, name: 'a,]"\\' }, { id: 2 }, { id: 3, name: '[{' }];
      const text = [...stream.stringifyItems(Users, values)].join('');
      assert.equal(text, Users.stringify(values));
      assert.deepEqual(await collect(stream.stringifyItems(Users, from(values))), [
        '[',
        '[1,"a,]\\"\\\\"]',
        ',[2]',
        ',[3,"[{"]',
        ']',
      ]);
      const decoded = Users.parse(text);
      for (const size of [1, 2, 5, 64]) {
        assert.deepEqual(await collect(stream.parseItems(Users, bytes(text, size))), decoded);
      }
      const spaced = ' \n[ [1 , "x"] ,\t[2] , [3,{"a":[1,{"b":"]"}]}] ]\r\n ';
      const Loose = define({ array: { id: 'number', name: '?json' } }, options);
      assert.deepEqual(await collect(stream.parseItems(Loose, spaced)), Loose.parse(spaced));
      assert.deepEqual(await collect(stream.parseItems(Users, '[]')), []);
      assert.deepEqual(await collect(stream.parseItems(Users, ['[', ' ', ']'])), []);
      // Items as the collection has them: required records, optional ones.
      await rejects(stream.parseItems(Users, '[[1],null]'), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1]',
        message: 'Field "[1]" is not of expected type: object',
      });
      const Optional = define({ array: { type: 'json', required: false } }, options);
      assert.deepEqual(await collect(stream.parseItems(Optional, '[null,1]')), [null, 1]);
      assert.deepEqual(
        [...stream.stringifyItems(Optional, [null, { a: 1 }])].join(''),
        '[null,{"a":1}]',
      );
      const Nullable = define({ array: { id: 'number' }, required: false }, options);
      assert.deepEqual([...stream.stringifyItems(User.list, [{ id: 1 }])].join(''), '[[1]]');
      // The values are trusted: a null record is written as stringify writes it.
      const holes = [{ id: 1 }, null];
      assert.equal([...stream.stringifyItems(Users, holes)].join(''), '[[1],null]');
      assert.equal(Users.stringify(holes), '[[1],null]');
      assert.deepEqual(Nullable.decode([[1]]), [{ id: 1 }]);
      // An error inside a record names it, in rows and in a flat collection.
      assert.throws(() => [...stream.stringifyItems(Users, [{ id: 1 }, 5])], {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[1]',
      });
      const Flat = define(
        { array: { id: 'number', at: { array: 'integer' } } },
        { ...options, layout: 'flat', delta: ['[].at'] },
      );
      assert.throws(
        () => [
          ...stream.stringifyItems(Flat, [
            { id: 1, at: [1] },
            { id: 2, at: [0.5] },
          ]),
        ],
        {
          code: 'ALX_ERR_ENCODE_TYPE',
          path: '[1].at',
        },
      );
      const Trusting = define({ array: { id: 'number' } }, { ...options, validate: false });
      assert.deepEqual([...stream.stringifyItems(Trusting, [null])].join(''), '[null]');
      assert.deepEqual(await collect(stream.parseItems(Trusting, '[null]')), [null]);
      await rejects(stream.parseItems(Users, '[[1],["x"]]'), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1].id',
      });
      await rejects(stream.parseItems(Users, '[[1,null,2]]', { strict: true }), {
        code: 'ALX_ERR_DECODE_EXTRA',
        path: '[0]',
      });
      for (const [bad, path] of [
        ['[[1],]', '[1]'],
        ['[,[1]]', '[0]'],
        ['[[1],,[2]]', '[1]'],
        ['[[1] [2]]', '[0]'],
        ['[[1],[2}]', '[1]'],
      ]) {
        await rejects(stream.parseItems(Users, bad), (error) => {
          assert.equal(error.code, 'ALX_ERR_DECODE_JSON', bad);
          assert.equal(error.path, path, bad);
          return true;
        });
      }
      for (const bad of ['[[1]', 'x[[1]]', '[[1]] x', '', '{}']) {
        await rejects(stream.parseItems(Users, bad), { code: 'ALX_ERR_DECODE_JSON', path: '' });
      }
      assert.throws(() => stream.parseItems(Users, null), { code: 'ALX_ERR_DECODE_STRUCTURE' });
      assert.throws(() => stream.stringifyItems(Users, 'x'), { code: 'ALX_ERR_ENCODE_ITERABLE' });
    });

    it('should stream flat collections and refuse what cannot stream', async () => {
      const Flat = define({ array: { a: 'number', b: '?string' } }, { ...options, layout: 'flat' });
      const values = [{ a: 1 }, { a: 2, b: 'x' }];
      const text = [...stream.stringifyItems(Flat, values)].join('');
      assert.equal(text, '[1,null,2,"x"]');
      assert.equal(text, Flat.stringify(values));
      assert.deepEqual(await collect(stream.parseItems(Flat, bytes(text, 3))), Flat.parse(text));
      await rejects(stream.parseItems(Flat, '[1,null,2]'), {
        code: 'ALX_ERR_DECODE_STRUCTURE',
        message: 'Value has a wrong length',
      });
      await rejects(stream.parseItems(Flat, '[1,null,"x",null]'), {
        code: 'ALX_ERR_DECODE_TYPE',
        path: '[1].a',
      });
      await rejects(stream.parseItems(Flat, '[1,null,2,"x}]'), {
        code: 'ALX_ERR_DECODE_JSON',
        path: '',
      });
      await rejects(stream.parseItems(Flat, '[1,null,2,x]'), {
        code: 'ALX_ERR_DECODE_JSON',
        path: '[1]',
      });
      // A null record is a row of nulls, as stringify writes it.
      assert.equal([...stream.stringifyItems(Flat, [null])].join(''), '[null,null]');
      assert.equal(Flat.stringify([null]), '[null,null]');
      assert.throws(() => [...stream.stringifyItems(Flat, [{ a: 1 }, 5])], {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: '[1]',
      });
      for (const schema of [
        define({ array: { a: 'number' } }, { ...options, layout: 'columns' }),
        define({ array: { a: 'string' } }, { ...options, intern: true }),
        User,
      ]) {
        assert.throws(() => stream.parseItems(schema, '[]'), {
          code: 'ALX_ERR_INVALID_OPTIONS',
          message:
            'Only a collection in rows or flat, without interned strings, streams item by item',
        });
      }
      assert.throws(() => stream.parseItems({}, '[]'), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
    });

    it('should agree between parseItems and parse on generated collections', async () => {
      for (let seed = 1; seed <= 30; seed++) {
        const { definition, options: shaped, value } = generate(seed);
        const List = define(definition, { ...shaped, ...options }).list;
        // An interned collection has one table for the whole payload: no items on their own.
        if (List.toString().includes('string*')) continue;
        const text = List.stringify([value, value]);
        assert.equal([...stream.stringifyItems(List, [value, value])].join(''), text);
        const items = await collect(stream.parseItems(List, bytes(text, 1 + (seed % 7))));
        assert.deepEqual(normalize(items), normalize(List.parse(text)), `seed ${seed}`);
      }
    });
  });
}

describe('Stream', () => {
  it('should install the functions as methods of Schema with register()', async () => {
    const User = define({ id: 'number' });
    assert.equal(User.parseLines, undefined);
    stream.register();
    stream.register();
    assert.equal(Object.keys(Schema.prototype).length, 0);
    assert.deepEqual([...User.stringifyLines([{ id: 1 }])], ['[1]\n']);
    assert.deepEqual(await collect(User.parseLines('[1]')), [{ id: 1 }]);
    assert.deepEqual([...User.list.stringifyItems([{ id: 2 }])], ['[', '[2]', ']']);
    assert.deepEqual(await collect(User.list.parseItems('[[2]]')), [{ id: 2 }]);
    assert.ok(User.stringifyStream() instanceof TransformStream);
    assert.ok(User.parseStream() instanceof TransformStream);
  });

  // The scanner finds where items end through escapes, quotes and brackets in
  // strings, whatever byte or character a chunk is cut at.
  it('should parse items at every split point of strings full of escapes', async () => {
    const List = define({ array: { a: 'string', b: '?json' } });
    const pool = ['', 'x', '\\', '"', '\\"', 'a\\\\b', '[', ']', '{', '}', ',', 'é', '\u{1F600}'];
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = () => pool[Math.floor(random() * pool.length)];
    for (let n = 0; n < 40; n++) {
      const count = 1 + Math.floor(random() * 3);
      const list = Array.from({ length: count }, () => ({
        a: pick() + pick(),
        b: random() < 0.5 ? null : { k: [pick()] },
      }));
      const text = List.stringify(list);
      const expected = List.parse(text);
      const all = new TextEncoder().encode(text);
      for (let cut = 0; cut <= all.length; cut++) {
        const parts = [all.slice(0, cut), all.slice(cut)];
        assert.deepEqual(await collect(stream.parseItems(List, parts)), expected, `${text} ${cut}`);
      }
      for (let cut = 0; cut <= text.length; cut++) {
        const parts = [text.slice(0, cut), text.slice(cut)];
        assert.deepEqual(await collect(stream.parseItems(List, parts)), expected, `${text} ${cut}`);
      }
    }
  });

  // An empty chunk, of text or of bytes, in the middle of a string: the escape
  // the chunk before ended on is still the next character's.
  it('should change nothing on an empty chunk, an escape pending included', async () => {
    const List = define({ array: { s: 'string' } });
    const text = List.stringify([{ s: 'a"b\\c' }, { s: '' }]);
    const expected = List.parse(text);
    for (let cut = 0; cut <= text.length; cut++) {
      for (const empty of ['', new Uint8Array(0)]) {
        const parts = [text.slice(0, cut), empty, empty, text.slice(cut)];
        assert.deepEqual(await collect(stream.parseItems(List, parts)), expected, `${cut}`);
      }
    }
    const Line = define({ s: 'string' });
    const lines = ['["a\\', '', '"b"]\n', new Uint8Array(0), '["c"]'];
    assert.deepEqual(await collect(stream.parseLines(Line, lines)), [{ s: 'a"b' }, { s: 'c' }]);
  });

  it('should fail at its index on a line or an item longer than maxLength', async () => {
    const Line = define({ s: 'string' });
    const List = define({ array: { s: 'string' } });
    const Flat = define({ array: { a: 'string', b: 'string' } }, { layout: 'flat' });
    const size = {
      code: 'ALX_ERR_DECODE_STRUCTURE',
      message: 'Field "[1]" is longer than maxLength allows',
    };
    const options = { maxLength: 10 };
    // Whole in one chunk, or growing chunk by chunk past the limit.
    for (const parts of [['["a"]\n["0123456789"]\n'], ['["a"]\n["0', '1234', '56789"]']]) {
      const found = [];
      await assert.rejects(async () => {
        for await (const value of stream.parseLines(Line, parts, options)) found.push(value);
      }, size);
      assert.deepEqual(found, [{ s: 'a' }]);
    }
    const piped = streamOf(['["a"]\n', '["0123456789"]\n']).pipeThrough(
      stream.parseStream(Line, options),
    );
    await rejects(piped, size);
    for (const parts of [['[["a"],["0123456789"]]'], ['[["a"],["0', '1234', '5678', '9"]]']]) {
      const found = [];
      await assert.rejects(async () => {
        for await (const value of stream.parseItems(List, parts, options)) found.push(value);
      }, size);
      assert.deepEqual(found, [{ s: 'a' }]);
    }
    // A flat collection names the record of the slot.
    await rejects(stream.parseItems(Flat, ['["a","b","c","0123456789"]'], options), size);
    // Up to the limit is fine, and the default holds 16 MiB.
    assert.deepEqual(await collect(stream.parseLines(Line, '["012345"]', { maxLength: 10 })), [
      { s: '012345' },
    ]);
    const long = 'x'.repeat(16 * 1024 * 1024);
    await rejects(stream.parseLines(Line, ['["', long, '"]']), {
      code: 'ALX_ERR_DECODE_STRUCTURE',
      message: 'Field "[0]" is longer than maxLength allows',
    });
    assert.equal(
      (await collect(stream.parseLines(Line, ['["', long.slice(10), '"]'])))[0].s.length,
      long.length - 10,
    );
    assert.equal(
      (await collect(stream.parseItems(List, ['[["', long, '"]]'], { maxLength: Infinity })))[0].s
        .length,
      long.length,
    );
    for (const maxLength of [0, -1, 1.5, '10', null, NaN]) {
      assert.throws(() => stream.parseLines(Line, '', { maxLength }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
        message: 'Invalid option "maxLength"',
      });
      assert.throws(() => stream.parseItems(List, '', { maxLength }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
      });
      assert.throws(() => stream.parseStream(Line, { maxLength }), {
        code: 'ALX_ERR_INVALID_OPTIONS',
      });
    }
  });

  it('should read the sources a parser takes and leave what remains of them', async () => {
    const Line = define({ n: 'number' });
    const List = define({ array: { n: 'number' } });
    // The whole text as bytes, a byte order mark dropped from text and bytes.
    const bom = '﻿[1]\n[2]\n';
    for (const source of [Buffer.from('[1]\n[2]\n'), Buffer.from(bom), bom, ['', bom]]) {
      assert.deepEqual(await collect(stream.parseLines(Line, source)), [{ n: 1 }, { n: 2 }]);
    }
    for (const source of [new TextEncoder().encode('[[1],[2]]'), '﻿[[1],[2]]']) {
      assert.deepEqual(await collect(stream.parseItems(List, source)), [{ n: 1 }, { n: 2 }]);
    }
    // A reader-only stream is cancelled by a consumer that stops early, after a
    // break or an error, as a stream's own iterator would be.
    const readerOnly = (chunks) => {
      const calls = { cancel: 0 };
      const readable = new ReadableStream({
        pull(controller) {
          if (chunks.length === 0) controller.close();
          else controller.enqueue(chunks.shift());
        },
        cancel() {
          calls.cancel += 1;
        },
      });
      return { source: { getReader: () => readable.getReader() }, calls };
    };
    const stopped = readerOnly(['[1]\n', '[2]\n', '[3]\n']);
    for await (const value of stream.parseLines(Line, stopped.source)) {
      assert.deepEqual(value, { n: 1 });
      break;
    }
    assert.equal(stopped.calls.cancel, 1);
    const failed = readerOnly(['[1]\n', '["x"]\n', '[3]\n']);
    await rejects(stream.parseLines(Line, failed.source), {
      code: 'ALX_ERR_DECODE_TYPE',
      path: '[1].n',
    });
    assert.equal(failed.calls.cancel, 1);
    const read = readerOnly(['[1]\n']);
    assert.deepEqual(await collect(stream.parseLines(Line, read.source)), [{ n: 1 }]);
    assert.equal(read.calls.cancel, 0);
    // A stream that errors is not cancelled again.
    const broken = new ReadableStream({
      pull() {
        throw new Error('the source failed');
      },
    });
    await rejects(stream.parseLines(Line, { getReader: () => broken.getReader() }), {
      message: 'the source failed',
    });
  });

  it('should name the record of an empty slot of a flat collection', async () => {
    const Flat = define({ array: { a: 'number', b: 'number' } }, { layout: 'flat' });
    await rejects(stream.parseItems(Flat, '[1,2,3,4,5,,6]'), (error) => {
      assert.equal(error.code, 'ALX_ERR_DECODE_JSON');
      assert.equal(error.path, '[2]');
      return true;
    });
  });

  it("should take an item's text from its record's own writer where it has one", () => {
    const { toSource } = require('../../standalone.js');
    const CODEC = Symbol.for('alexify.protoarray.codec');
    const Rows = define({ array: { id: 'integer', at: 'date' } });
    const items = define({ id: 'integer', at: 'date' })[CODEC];
    const written = [];
    const compiled = {
      canonical: Rows.toString(),
      codec: Rows[CODEC],
      items: {
        encode: items.encode,
        decode: items.decode,
        stringify: (value) => {
          written.push(value.id);
          return items.stringify(value);
        },
      },
    };
    const copy = define({ array: { id: 'integer', at: 'date' } }, { compiled });
    const values = [
      { id: 1, at: new Date(1) },
      { id: 2, at: new Date(2) },
    ];
    const text = Array.from(stream.stringifyItems(copy, [...values, null])).join('');
    assert.equal(text, JSON.stringify(Rows.encode([...values, null])));
    assert.deepEqual(written, [1, 2]);
    // An error in it names the item.
    compiled.items.stringify = () => {
      throw new EncodeError('Field "at" is not an object', {
        code: 'ALX_ERR_ENCODE_OBJECT',
        path: 'at',
      });
    };
    const failing = define({ array: { id: 'integer', at: 'date' } }, { compiled });
    assert.throws(() => Array.from(stream.stringifyItems(failing, values)), {
      code: 'ALX_ERR_ENCODE_OBJECT',
      path: '[0].at',
      message: 'Field "[0].at" is not an object',
    });
    // A message of the caller's own does not name the place: the path grows, the message stays.
    compiled.items.stringify = () => {
      throw new EncodeError('No time to write', { path: 'at' });
    };
    const own = define({ array: { id: 'integer', at: 'date' } }, { compiled });
    assert.throws(() => Array.from(stream.stringifyItems(own, values)), {
      code: 'ALX_ERR_ENCODE_TYPE',
      path: '[0].at',
      message: 'No time to write',
    });
    // A flat or columns collection writes its records' wire: no writer of
    // their text is generated for it.
    for (const layout of ['flat', 'columns']) {
      const laid = define({ array: { id: 'integer' } }, { layout, stringify: 'builder' });
      assert.doesNotMatch(toSource(laid), /function stringify\(/, layout);
      assert.equal(laid.stringify([{ id: 1 }]), JSON.stringify(laid.encode([{ id: 1 }])));
    }
    assert.match(
      toSource(define({ array: { id: 'integer' } }, { stringify: 'builder' })),
      /stringify/,
    );
  });
});
