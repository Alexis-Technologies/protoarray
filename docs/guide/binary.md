# The Binary Wire

protoarray's wire is JSON text: a positional array the engines print and parse natively, which is
what makes it fast on records, strings and tagged messages, readable in logs and at home on any
channel that carries JSON. Where a channel carries bytes and the payload is numbers, booleans,
enums and dates, text is the slower form: a double prints as up to 17 characters where 8 bytes
would do, and every value is parsed back from decimal text. `@alexify/protoarray/binary` puts the
same schema on a binary wire. Nothing about the schema changes: the same plan is compiled a second
time, into a writer and a reader of bytes, with the same checks on decode and the same errors.

```js
import { Schema } from '@alexify/protoarray';
import { toBinary, fromBinary } from '@alexify/protoarray/binary';
import { Schema as Definition } from '@alexify/metaschema';

const Reading = Schema.from(
  new Definition('Reading', { sensor: 'string', at: 'date', values: { array: 'number' } }),
);

const bytes = toBinary(Reading, { sensor: 'a1', at: new Date(), values: [20.5, 20.7, 21.1] });
// Uint8Array(…): the header, 'a1', the timestamp as a varint, three float64s
fromBinary(Reading, bytes);
// { sensor: 'a1', at: 2026-10-19T…, values: [20.5, 20.7, 21.1] }
```

`toBinary` gives a `Uint8Array` of its own, `fromBinary` takes one (a Node.js `Buffer` is one).
The codec is compiled from the schema's plan on first use and kept on the schema, by the backend
the schema runs: generated code, or closures where the runtime has none (see
[Runtimes](/guide/runtimes)). `register()` installs the two as methods:

```js
import { register } from '@alexify/protoarray/binary';

register(); // once per process
Reading.toBinary(value);
Reading.fromBinary(bytes);
Reading.list.toBinary([value, value]); // the rows of a list, through the same codec
```

## When to use it

The choice is the channel's and the payload's, not a question of which wire is "faster": over a
round trip the binary wire is ahead of the text wire on every payload of the
[comparison](/guide/benchmarks#compared-with-other-libraries), from ×1.2 on one record and on
long strings to ×6 on 32 doubles, and it has the fastest round trip of every library
measured there on all seven payloads, the binary codecs written in JavaScript included. It writes
fewer bytes than the text wire before compression on every payload but long strings, which past 21
characters travel as UTF-16 unless the schema says `strings: 'utf8'` ([below](#long-strings)). What
it does not speed up: a `json` (`any`) slot travels as its JSON text inside the bytes, at about half
the speed of the text wire, and encoding a record of a few fields returns a `Uint8Array` of its
own, about 25 ns that the text wire's string does not cost, so such a record encodes at ×0.8 to
×0.9 of the text wire ([`pnpm bench`](/guide/benchmarks#protoarray-on-its-two-backends)). Decoding
such a record pays no such price: a message of up to 128 bytes is copied into a buffer the reader
keeps, whose `DataView` is made once, rather than given a view of its own, which costs about as
much as reading sixteen doubles. A record of nothing but long ASCII strings, which the engine
writes as JSON text natively, encodes at ×0.4 of the text wire and decodes at ×0.6 of it (×0.5 and
×0.85 with `strings: 'utf8'`). What the text wire keeps is everything that makes it JSON.

- **Text** when the payload has to be readable (logs, a debugger, a REST client), travels over a
  channel that carries text (a JSON API, a WebSocket text frame, NDJSON, `localStorage`, a
  JSON-RPC envelope), is read by a side that only has JSON and the schema, or streams: the
  [registry](/guide/resolve#the-registry) and [streaming](/guide/streaming) are the text wire's.
  Through a text channel the bytes would need base64, which costs a third more and the time to
  write and read it, and after gzip or brotli the two wires are close in size (on a list of
  records the text wire is even smaller).
- **Binary** when the channel carries bytes (a WebSocket binary frame, `fetch` with an
  `ArrayBuffer`, a file, an IPC pipe) and the payload is numeric, or many short records a second:
  32 doubles are 260 bytes against 582 of text and six times the round trip; a record of enums,
  booleans and dates 26 bytes against 36.
- **In a browser** the text wire leans on the engine's native `JSON.parse`, while the binary
  wire's strings go through `TextDecoder`; on records of strings the text wire stays ahead or
  level there, and the binary wire wins on numbers. The numbers of the comparison are Node's,
  where strings go through `Buffer`, as protobufjs and avsc do.

## Long strings as UTF-8 {#long-strings}

By default a string past 21 characters is written as UTF-16: two bytes a character, copied through
the runtime's own call. `strings: 'utf8'` writes the shorter of the two forms instead, which for
ASCII (a uuid, a URL, an English sentence) is UTF-8 at half the bytes:

```js
const Project = Schema.from(ProjectDefinition, { strings: 'utf8' });
toBinary(Project, { id: 'b1f0c9d2-4c1a-4a56-9d7e-2f3a4b5c6d7e', title: '…' });
```

What it costs depends on the script. A record of a uuid and two sentences of 50 to 60 characters,
in Node.js 24 (the `long strings` rows of `pnpm bench`, speed against the default):

| The sentences | Bytes, UTF-16 | Bytes, `'utf8'` | `toBinary` | `fromBinary` |
| --- | --- | --- | --- | --- |
| English and a URL | 313 | 157 | ×1.2 | ×1.4 |
| Cyrillic | 307 | 251 | ×0.65 | ×0.6 |
| Chinese, Japanese | 285 | 248 | ×0.5 | ×1.3 |

- **Set it** for ids, URLs, tokens and text that is mostly ASCII: half the bytes, and faster both
  ways.
- **Leave it** where most of the text is in another script and speed matters more than size: UTF-8
  is transcoded there, where UTF-16 is copied. Two-byte scripts (Cyrillic, Greek, Hebrew, Arabic)
  save only their spaces and digits; in Chinese, Japanese, Korean or Thai, three bytes a character,
  UTF-16 is the shorter form and is what is written, after the UTF-8 was tried (the 37 bytes saved
  in the last row are the uuid's).
- Node.js 18 counts a string before writing it, having no `String.prototype.isWellFormed`, and
  writes ASCII at about half the speed of the default.

The option is the writer's alone. Every reader of the binary wire, back to 2.1, reads both forms
at any length, so the bytes go to a peer that has not set it, or runs an older release, as they
are; the id, the canonical form and the text wire do not change. It is for every string the wire
writes: a `string` slot, the text of a `json` or a `bigint` slot, the keys of a dictionary or a map.
The schema `toBinary` is called on decides for the whole message, the schemas it reaches included. A
string with a lone surrogate, which UTF-8 has no form for, is written as UTF-16 either way.

A standalone module written with `binary` carries the option of its schemas. An `import` module of
such a schema needs protoarray 3.1 at run time: an older one refuses it with
`ALX_ERR_COMPILED_MISMATCH`. Writing UTF-8 takes room for three bytes a character while the string
is written, so a string past about 350,000 characters (520,000 in UTF-16) grows the writer's buffer
past the mebibyte it keeps between messages, and the next such message makes it again.

## The wire

The normative table is in [Wire Format](/guide/wire-format#the-binary-wire). In short, little-endian:

- a **record** is a header bitset (a presence bit per field, then the value of every boolean
  field) in whole bytes, and its present fields in declaration order; a `sparse` record is no
  different, since every record has a header;
- a **union** is its tag (a byte, a varint past 256 values) and the branch's record without the
  discriminator;
- a **collection** is its count, a presence bitmap when its items may be `null`, and its items; a
  map its entries, a dictionary its keys and values, a tuple a bitmap and its elements;
- a **`number`** is a float64; an `integer`, a `date` (milliseconds) and a `decimals` number
  (scaled) are zigzag varints; an enum index is a byte (a varint past 256 values); a flags mask one
  varint per 31 names; a boolean outside a record a byte;
- a **string** travels behind its byte length, doubled, whose low bit says its form: UTF-8 for
  one of up to 21 characters, UTF-16 for a longer one, copied rather than transcoded, which is what
  keeps long strings within reach of the text wire, or the shorter of the two with
  `strings: 'utf8'` ([above](#long-strings)); a lone surrogate is kept, as JSON keeps it;
  `bytes` travel as they are behind their length, a `bigint` as its decimal digits, `json` as its
  text; `null` writes nothing.

## Both sides need the schema

Positions, header bits and tags are the schema's, so the reader needs the writer's schema, as an
Avro reader needs the writer's. There is no trimming of trailing optionals and nothing beyond the
schema is tolerated: a message is read whole, a byte past it is an `ALX_ERR_DECODE_EXTRA`, and a
message of another version of the schema is a `DecodeError`, with or without validation, not a
partially understood one. Hand the snapshot to the other side, or agree on it through `schema.id`
in a handshake (see [Schema Evolution](/guide/evolution#telling-versions-apart)).

A message of another version is read through [`resolve`](/guide/resolve), as on the text wire: the
resolved schema has the writer's wire under the reader's keys, types and defaults, so it reads the
writer's bytes into the reader's shape and writes a reader's object as the writer's bytes.

```js
import { resolve } from '@alexify/protoarray/resolve';

const Read = resolve(V1, V2); // what V1 wrote, as V2 objects
fromBinary(Read, toBinary(V1, v1)); // the reader's keys, order and defaults, conversions applied
toBinary(Read, v2); // V1's wire, which a V1 peer reads
```

A field only the writer has is read and dropped, and absent when the reader's object is written
(a V1 peer that requires it then refuses the message, as it refuses the `null` the text wire
writes there); a field only the reader has takes its default; an `integer` reads as a `bigint`,
an enum by value, flags by name, as [the table](/guide/resolve#how-fields-are-matched) says, with
the same errors; a union value the reader dropped is an `ALX_ERR_DECODE_UNION`. The bytes carry no
id, so the side that reads still has to know which version wrote a message: the `[id, payload]`
envelope of the registry is the text wire's in this release.

## Validation and errors

Decode checks the structure of the wire on every message, whatever `validate` says, as the text
wire checks its arrays: the bounds of every read (a truncated message is a `DecodeError`
`structure`), that a count fits the bytes left (so a message of a few bytes cannot make the
reader allocate past itself), a bitmap and a string their length, a presence byte and a union's
tag their values, a varint its eight bytes at most, and that the text of a `json` or a `bigint`
slot parses. Behind the schema's `validate` option (`true` by default) it checks the values: the
range of an enum index, a date, a boolean, an integer within the safe range, the words of a flags
mask, a required field's presence (`ALX_ERR_DECODE_REQUIRED`). Whatever the bytes, `fromBinary` throws
`DecodeError` and nothing else, in time linear in their length, and builds no array longer than
eight times it (a list of nullable items, a bit each). Errors carry the schema's name and a path,
as `decode` writes them (`orders[1].sku`), and `offset`: where the reader stood when it refused
the message, the start of the slot that did not fit or the byte after a wrong value. With
`maxDepth` a recursive schema refuses a payload at the same depth on both wires and both backends;
without it the call stack is the limit, as on the text wire (`ALX_ERR_DECODE_STRUCTURE`,
`ALX_ERR_ENCODE_DEPTH`).

Encode trusts its values, as `encode` does (checking them is metaschema's), and throws
`EncodeError` only for what has no form on the wire: `null` at the root
(`ALX_ERR_ENCODE_REQUIRED`), a record that is not an object, a collection that is not an array, a
`Set` or a `Map` (`ALX_ERR_ENCODE_OBJECT`, `ALX_ERR_ENCODE_ARRAY`, `ALX_ERR_ENCODE_SET`,
`ALX_ERR_ENCODE_MAP`), a `null` item of a list of required items (`ALX_ERR_ENCODE_TYPE`), a union value outside the union (`ALX_ERR_ENCODE_UNION`),
a `decimals` number past the safe integers (`ALX_ERR_ENCODE_TYPE`), and, unlike the text wire,
which carries anything as it is, a string slot that does not hold a string, a `bytes` slot that
does not hold a `Uint8Array` and an `integer` slot that does not hold a safe integer
(`ALX_ERR_ENCODE_TYPE`): an
infinity would never end a varint, and a fraction or a larger integer would read back as another
number. A value JSON has no text for in a `json` slot (a function) travels as `null`, as on the
text wire. A `number` travels as its float64, `NaN`, the infinities and `-0` included, where the
text wire writes `null` for the first two; a `bigint` travels as its decimal digits, a string like
any other: past 21 of them UTF-16, or UTF-8 with `strings: 'utf8'`.

The bytes are a contract, as the text wire's arrays are: `tests/fixtures/golden-binary.json`
holds the bytes of every vector of the wire format and of the edges of this wire,
`golden-binary-utf8.json` those of `strings: 'utf8'`, and a change to either is a new major version
of protoarray, never a patch.

## What has no binary form

The options that shape the text wire shape text: an interned string (`intern`), a list or a
column of differences (`delta`) and the `flat` and `columns` layouts (a collection nested with a
layout of its own included). `toBinary` and `fromBinary` of such a schema throw
`SchemaDefinitionError` with code `ALX_ERR_NO_BINARY_FORM`, naming the place by its path, and so do
those of a schema from `resolve` whose writer has one, since it reads the writer's wire:

```js
const Users = Schema.from(definition, { metaschema, layout: 'columns', intern: ['[].city'] });
toBinary(Users, users);
// SchemaDefinitionError [ALX_ERR_NO_BINARY_FORM]: The binary wire has no form for the columns layout
```

Numbers need no `delta` on this wire, booleans and small enums are already bits and bytes, and a
`number` is eight bytes whatever its value.

## Backends, runtimes and size

The binary codec follows `schema.backend`: generated code where the schema has it, closures
elsewhere, both writing the same bytes (the test suite holds them to each other on random
schemas, as it does the text backends). Under a strict CSP the closures are what runs, unless a
[standalone module](/guide/standalone#the-binary-wire) written with `--binary` brings the
generated codec along: an import module's schemas then carry it for `toBinary` and `fromBinary`,
an inline module's have the two as methods of their own. In Node.js the strings go through
`Buffer`'s own UTF-8 and UTF-16, in a browser through `TextDecoder`, `TextEncoder` and a loop, by the same
runtime twin that handles base64. The subpath adds about 10 KB min+gzip to a bundle that uses
it; the core is unchanged.

Every benchmark of the repository measures the binary wire next to the text one: the
[comparison](/guide/benchmarks#compared-with-other-libraries) with other libraries, the cold
start and the bundle size (the `binary wire` rows), `pnpm bench` on both backends and every shape
([protoarray on its two backends](/guide/benchmarks#protoarray-on-its-two-backends), the *Binary
wire* switch, and the binary row of the layouts) and the
[release over release](/guide/benchmarks#release-over-release) table from 2.1 on.
