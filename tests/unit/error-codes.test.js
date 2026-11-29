const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { ENCODE, DECODE } = require('../../src/errors.js');

const ROOT = path.join(__dirname, '..', '..');

// A Windows checkout writes the files with CRLF (`core.autocrlf`), and the
// tables of the errors guide are found by their heading's line: read as LF.
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');

// The text of every .js file under `dir`: walked by hand, since readdirSync
// takes `recursive` only from Node.js 18.17 and CI runs 18.12.
const sources = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .map((entry) => {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(name);
      return entry.name.endsWith('.js') ? read(name) : '';
    })
    .join('\n');

const matches = (text, pattern) => new Set([...text.matchAll(pattern)].map((match) => match[1]));

const union = (...sets) => new Set(sets.flatMap((set) => [...set]));

const sorted = (set) => [...set].sort();

// The codes thrown by src/: its `ALX_ERR_*` strings. An EncodeError's and a
// DecodeError's are the codes of the kinds the codecs throw by (ENCODE and
// DECODE of errors.js); a kind is the first argument of `refuse`/`E` and
// `fail`/`F` (the generated code's names for them) or of `encodeError`/
// `decodeError`, or a type node's `code`, which both backends pass on.
const SRC = sources('src');
const CODED = /^ALX_ERR_(?:ENCODE|DECODE)_/;
const NODE_KINDS = union(
  matches(read('src/types.js'), /\bcode: '([a-z]+)'/g),
  matches(read('src/types.js'), /\.code = '([a-z]+)'/g),
);
const KINDS = {
  encode: matches(SRC, /\b(?:refuse|E|encodeError)\(['"]([a-z]+)['"]/g),
  decode: union(matches(SRC, /\b(?:fail|F|decodeError)\(['"]([a-z]+)['"]/g), NODE_KINDS),
};
const THROWN = {
  schema: new Set([...matches(SRC, /'(ALX_ERR_[A-Z_]+)'/g)].filter((code) => !CODED.test(code))),
  encode: new Set(Object.values(ENCODE)),
  decode: new Set(Object.values(DECODE)),
  cli: matches(read('bin/protoarray.js'), /'(ALX_ERR_[A-Z_]+)'/g),
};

const declared = (name) => {
  const alias = read('index.d.ts').match(new RegExp(`export type ${name} =([^;]+);`));
  assert.ok(alias, `index.d.ts declares ${name}`);
  return matches(alias[1], /'([^']+)'/g);
};

// The codes in the first column of the first table under a heading of
// docs/guide/errors.md, several in a cell (`object`, `array`) included.
const documented = (heading) => {
  const text = read('docs/guide/errors.md');
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `errors.md has "## ${heading}"`);
  const next = text.indexOf('\n## ', start + 1);
  const section = text.slice(start, next === -1 ? text.length : next);
  const rows = section.split('\n').filter((line) => line.startsWith('| `'));
  return union(...rows.map((row) => matches(row.split('|')[1], /`([^`]+)`/g)));
};

describe('Error codes', () => {
  it('should declare and document every code of a SchemaDefinitionError', () => {
    assert.deepEqual(sorted(declared('SchemaErrorCode')), sorted(THROWN.schema));
    assert.deepEqual(sorted(documented('Schema errors')), sorted(THROWN.schema));
  });

  it('should declare and document every code of an EncodeError', () => {
    assert.deepEqual(sorted(declared('EncodeErrorCode')), sorted(THROWN.encode));
    assert.deepEqual(sorted(documented('Encode errors')), sorted(THROWN.encode));
  });

  it('should declare and document every code of a DecodeError', () => {
    assert.deepEqual(sorted(declared('DecodeErrorCode')), sorted(THROWN.decode));
    assert.deepEqual(sorted(documented('Decode errors')), sorted(THROWN.decode));
  });

  it('should document every code of the command line', () => {
    assert.deepEqual(sorted(documented('Command line')), sorted(THROWN.cli));
  });

  it('should give a code to every kind the codecs throw, and to no other', () => {
    assert.deepEqual(sorted(Object.keys(ENCODE)), sorted(KINDS.encode));
    assert.deepEqual(sorted(Object.keys(DECODE)), sorted(KINDS.decode));
  });

  it('should find the codes it holds the docs to', () => {
    assert.ok(THROWN.schema.has('ALX_ERR_INVALID_SNAPSHOT'));
    // Thrown only under src/binary/: the walk reaches the directories in src/.
    assert.ok(THROWN.schema.has('ALX_ERR_NO_BINARY_FORM'));
    assert.ok(KINDS.encode.has('required'));
    assert.ok(KINDS.encode.has('object'));
    assert.ok(KINDS.decode.has('structure'));
    assert.ok(KINDS.decode.has('schema'));
    assert.ok(NODE_KINDS.has('enum'));
    assert.ok(THROWN.cli.has('ALX_ERR_USAGE'));
  });
});
