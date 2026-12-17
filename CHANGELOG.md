# Changelog

All notable changes to **`@alexify/protoarray`** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.1.0] - 2026-12-17

3.1 halves the bytes of long ASCII strings on the binary wire: `strings: 'utf8'` writes a uuid, a
URL or an English sentence as UTF-8 where the default writes UTF-16. The choice is the writer's
alone. Every reader since 2.1 reads the bytes, so either end can be upgraded first; the default
bytes, the text wire, the canonical form and the ids are those of 3.0. The release also reads
malformed UTF-8 as the platform does and runs its tests on Node.js 26.

### Added

- **`strings: 'utf8'`**: the binary wire writes a string past 21 characters in the shorter of its
  two forms, UTF-8 or UTF-16, rather than always in UTF-16.
  - ASCII takes half the bytes and is faster both ways: a record of a uuid, a sentence and a URL
    goes from 313 bytes to 157, ×1.2 to write and ×1.4 to read (Node.js 24, the `long strings` rows
    of `pnpm bench`).
  - Text in a two-byte script (Cyrillic, Greek, Hebrew, Arabic) saves its spaces and digits and is
    transcoded, at about two thirds of the speed. Chinese, Japanese, Korean or Thai text is shorter
    in UTF-16 and stays so, so a message is never longer than without the option. Leave the default
    where most of the text is in such a script and speed matters more than size.
  - It is for every string the wire writes: the text of a `json` or a `bigint` slot and the keys of
    a dictionary too. A string with a lone surrogate, which UTF-8 has no form for, stays UTF-16.
  - The schema `toBinary` is called on decides for the whole message. A standalone module carries the
    option of its schemas; an `import` module of such a schema needs 3.1 at run time (ABI 3), and an
    older runtime refuses it with `ALX_ERR_COMPILED_MISMATCH`. A module without the option is
    written for ABI 2, as 3.0 wrote it, and loads on 2.1 and 3.0.
  - The `./binary` subpath grows by 0.5 KB min+gzip, and so does an inline module written with
    `binary`; the core by 0.1 KB.
  - `tests/fixtures/golden-binary-utf8.json` holds its bytes, as `golden-binary.json` holds the
    default's. See [Binary wire](https://protoarray.vercel.app/guide/binary#long-strings).

### Fixed

- **`fromBinary` reads malformed UTF-8 as `TextDecoder` and `Buffer` do**, on U+FFFD, at any length.
  A string of up to 64 bytes that began with a non-ASCII byte was read by a loop that took the bytes
  as well-formed: `C0 AF` came out as `/`, and `C3 41` took the `A` with it, so whatever checked
  the bytes on the way could see another string than the reader gave. Well-formed messages read as
  before, at the same speed.

### Documentation

- **With wrpc** shows the official codec of wrpc 4.0, `@alexify/wrpc/protoarray`: negotiated per
  connection, with the envelope's codecs as a standalone module this library wrote, and typed
  payloads. The hand-built codec for wrpc 3.x stays below it, marked legacy.

### Tooling

- CI tests Node.js 26, on Linux and Windows.

## [3.0.0] - 2026-11-29

3.0 gives every error a code of the form every Alexis library uses, `ALX_ERR_*`, and `Error`'s
constructor, `(message, options = {})`, as alexiskills 1.2 asks of every library and metaschema
4.0 does; every `DecodeError` has one shape, `id` and `offset` included, and the command line
answers `--version` and names `ALX_ERR_MODULE` for a module that throws without a code. Beyond
that and three fixes, among them `compatible()` in linear time on a list with many changes, a
consumer sees nothing change: the wire, text and binary, the canonical form, the ids, the options and the
subpaths are those of 2.1, and a standalone module written by 2.x with the `import` runtime still
loads. The repository moves to the lint, the layout, the names and the test style of alexiskills
1.1 and 1.2, and the package checks what it ships: its packing list, a size budget per entry and
its types as a consumer imports them.

### Changed (breaking)

- **Every error code is `ALX_ERR_*`.** A `SchemaDefinitionError`'s takes the prefix
  (`ERR_INVALID_SNAPSHOT` is `ALX_ERR_INVALID_SNAPSHOT`), so the seven codes protoarray shares
  with metaschema read the same as metaschema 4.0's; an `EncodeError`'s and a `DecodeError`'s
  name the side, since the two shared words (`object` is `ALX_ERR_ENCODE_OBJECT`, `structure`
  `ALX_ERR_DECODE_STRUCTURE`, `type` `ALX_ERR_ENCODE_TYPE` or `ALX_ERR_DECODE_TYPE`); the command
  line's are `ALX_ERR_USAGE` and `ALX_ERR_REFUSED`, in its messages and in the `error.code` of
  `--json`. The unions of `index.d.ts` hold the new names. The codecs still throw by a short
  kind inside (the text generated code spells, unchanged), so an `import` module written by 2.x
  throws the new codes; an `inline` one carries its own runtime and throws the old codes until
  it is written again.
- **The command line's `--json` failure of a module that throws without a code is
  `ALX_ERR_MODULE`**, with the `name` of the error (`SyntaxError`, `TypeError`) or the type of
  what was thrown beside it, where 2.x wrote that name, or the thrown value itself, as the
  `code`. A code the error has (protoarray's, metaschema's, one of Node.js) is written as
  before.
- **Every `DecodeError` has `id` and `offset`**, `undefined` where they do not apply, where
  2.x set them only on an envelope's error and an error of the binary wire: every decode error
  has one shape, as alexiskills asks of every object. Test the value, not the key
  (`error.id !== undefined`); `DecodeErrorOptions` takes `offset` too.
- **The error classes take `(message, options = {})`, as `Error` does:**
  `new SchemaDefinitionError(message, { code, schema, field, cause })`,
  `new EncodeError(message, { code, path, schema, cause })` and
  `new DecodeError(message, { code, path, schema, id, cause })`, where they took
  `(code, message, schema, field, cause)`, `(code, path, detail)` and
  `(code, path, detail, cause)` in 2.x. The message is the one given (2.x wrote it from the code,
  the path and a detail), `options` goes to `Error` whole, so `cause` is set only when given, and
  a code left out is `ALX_ERR_INVALID_DEFINITION`, `ALX_ERR_ENCODE_TYPE` or
  `ALX_ERR_DECODE_TYPE`. The id of an `ALX_ERR_DECODE_SCHEMA` error is the option `id`, where 2.x
  took it from the detail. `DefinitionErrorOptions`, `EncodeErrorOptions` and
  `DecodeErrorOptions` type the options. An error thrown inside a nested value gets the longer
  path on its way out as before; its message names it too where it begins with the place it
  names (`Value …`, `Field "x" …`), and stays as written otherwise.

### Added

- **`protoarray --version`** (and `-v`) prints the version of the package.

### Changed

- **The depth error of an exhausted stack has the engine's error as its `cause`** (a
  `RangeError`, or SpiderMonkey's `InternalError`), as alexiskills asks of an error that crosses
  a layer; one `maxDepth` counts has none. The command line's refusal of a baseline it cannot
  read or parse has the error behind it as its `cause` too.
- **The command line's errors are `UsageError` and `RefusedError`** by `name` (the second was
  `Refusal`, and both were `Error`), with `Error`'s constructor.

### Fixed

- **`compatible()` takes linear time on a list with many changes.** Each removal or insertion
  in an enum, the names of flags, a union's values or a record's fields walked the rest of the
  list to name what it moves, so an enum of 100,000 values losing every other one took 46
  seconds, and a record of 60,000 fields losing half of them 22. Two tables built once per list
  answer each problem now: the same enum takes 0.1 s, one of 1,000,000 values a second. The
  messages are the same text.
- **A `$` in an enum or union value reads as itself in a message.** The value went into the
  message through `String.prototype.replace`, which read `$&` and `$'` as patterns:
  `Field "role" is not of enum: a$&b, c` came out as `a%b, , c`.
- **Every error code is declared.** `SchemaErrorCode` lacked the code of a place with no binary
  form (`ALX_ERR_NO_BINARY_FORM` now), which the binary wire and `toSource(…, { binary: true })`
  throw, and `EncodeErrorCode` lacked the one of a `null` root (`ALX_ERR_ENCODE_REQUIRED`),
  which `toBinary` throws (a test of the types held it out since 2.0, when the text wire stopped
  throwing it). Both are in the unions and in the tables of the
  [errors guide](https://protoarray.vercel.app/guide/errors) now, and a test holds the codes
  `src/` throws, the unions and the tables to one set.

### Documentation

- **The errors guide** has the codes above, a table of the codes of the command line
  (`ALX_ERR_USAGE`, exit code 2, and `ALX_ERR_REFUSED`, exit code 3) and how an error is built.
- **[Migrating from 2.x](https://protoarray.vercel.app/guide/migrating-from-2)**: every code
  of 2.x and its name in 3.0, and the constructors before and after.

### Tooling

- **The skills come from `@alexify/metaskills` 1.2.0** (a devDependency), linked into
  `.claude/skills` by the `prepare` script in place of the seven copies of metarhia/metaskills
  1.0.5; what two of them said of protoarray alone is in CLAUDE.md.
- **The tests run on metaschema 4.0** (the devDependency moves from 3.4); protoarray reads the
  snapshot of 3.4 and of 4.0 alike, through the same structural contract.
- **The lint of alexiskills 1.1:** strict comparisons with `null` included, `func-style`,
  `no-nested-ternary` and `max-depth` everywhere, and in `src/` no array iteration method, the
  unicorn rules and `max-lines-per-function`; a disable directive that suppresses nothing is an
  error. `src/` and `bin/` follow it with no behaviour change: about 100 array iteration
  methods became loops in one pass, 51 loose comparisons strict ones, 39 `let`s without a value
  bound ones, 12 nested ternaries `if`s, and the generated code of both backends is the same
  text as before. A loop in place of `every` passes over a hole as `every` did (alexiskills
  1.1.2), so a sparse array decoded in process, the words of a flags mask or the string table
  of an interned payload, reads as in 2.1. The loops cost the core about 850 bytes (the Node.js
  entry from 22.7 to 23.6 KB min+gzip, the browser one from 22.6 to 23.4), past the 23 KB gate
  of 2.1.
- **The layout of alexiskills 1.2 in `src/` and `bin/`**, with no behaviour change and the
  generated code of both wires the same text: each module's literal constants come before its
  functions and its classes after them, its exports in the order it declares them, its requires
  in three groups (Node.js, packages, the project's own); a condition that wraps is a named
  boolean, an arrow whose body does not fit on its line a block of named steps, and a fixed table
  keyed by input a `{ __proto__: null }` literal. `./resolve`'s `register()` is the
  `registrar` the other subpaths use.
- **The names of alexiskills 1.2 in `src/`**: a boolean, a local or a field of a plan node, is
  `is…`, `has…`, `can…` (`isRequired`, `isSparse`, `isItemRequired`, `hasNumbers`), a name is a
  word (`writer` and `reader`, not `w` and `r`; `defaultValue`, not `def`), and a numeric
  constant names its unit (`RETAIN_BYTES`, `WORD_BITS`). `id-length` in the lint of `src/`
  keeps it so. What a standalone module of 2.x passes to the runtime keeps its name (a node's
  `delta`, the `decode` of `validate`, the `interned` of `R.nested`), so it still loads, and
  the generated code of both wires is the same text as before.
- **The tests are `describe` and `it('should …')`** with `node:assert/strict`: the 302 flat
  `test()` calls, 566 tests before and after.
- **The tests read no clock**: the bound of a binary count is its `offset` (the reader refuses a
  count past the bytes left where the count ends, before an item), and the three linear-time
  tests run under the runner's `timeout` instead of comparing `Date.now()`, through `bounded`
  of `tests/support`: the timeout races only an async test, once the event loop turns, so a
  synchronous test past it passed; `bounded` waits for a timer after the work. Every error a
  test expects is matched by its `name` and its `code` or `message`, never by its class alone,
  and every `let` of the tests and the benchmarks starts with a value.
- **`bench/arrays.js`** measures every array a codec fills by index, one case per process, and
  `--root` another checkout with the same cases: it is what the comments citing their numbers
  at those `new Array(n)` come from. `pnpm bench` of this tree against 2.1.0's, three runs in
  turns, moved its 146 rows by −0.4% at the median, within the noise of the reference rows.
- **`pnpm bench` runs every scenario in a process of its own** and keeps what the measured
  function returns in a sink: in one process the harness's call of the measured function saw
  all 146 scenarios and turned megamorphic, which skewed each one after the first. Its numbers
  are not comparable with 2.1's, so `bench/baseline.json` is measured again.
- **The comparison, the cold start, the bundle sizes and every release are measured again** for
  3.0, each in one run: on the same machine under a newer macOS every library is about a third
  faster than in the tables of 2.1, protoarray as much as the others, and 3.0 is within 6% of
  2.1 on every scenario, backend and wire.
- **A release is `pnpm publish`**: the `release` script is gone.
- **The package says it is CommonJS** (`"type": "commonjs"`, which Deno needs to read `.js`
  as such) and leaves notes for agents out of the tarball (`"!**/CLAUDE.md"` in `files`).
- **`pnpm check:pack`** reads pnpm's packing list and fails on a file that stays in the
  repository (notes for agents, tests, docs, benchmarks, scripts) or a file `package.json`
  names that does not ship; `prepublishOnly` and CI run it.
- **Every entry of the `exports` map has a size budget** in `scripts/size-budgets.json`, which
  `pnpm size` enforces in CI: the core's is 25 KB min+gzip (the gate of 2.1 was 23 KB), each
  subpath's holds it with the core it requires, and an entry without a budget fails too. The
  loops of the lint took the core past 23 KB, the names of alexiskills 1.2 past 24 (the Node.js
  entry from 24,469 to 24,687 bytes): it is 24.1 KB, the browser one 23.9 KB.
- **`pnpm test:consumer`** type-checks a consumer that imports the package and its six subpaths
  by name under `nodenext`, as ES module and as CommonJS, through the `exports` map, which tsd
  and `check:dts` never read.
- **CI** fails its aggregate job on a skipped job too, and tests Node.js 18.12.0, the lowest
  version pnpm 10 installs on, next to the newest 18.x, 20, 22 and 24; `engines` stays
  `>=18.0.0` (CLAUDE.md says what 18.0 to 18.11 leave untested).

### Upgrading from 2.1

The wire did not change, so a 3.0 peer and a 2.x peer talk to each other while they upgrade. What
changes is the errors (the [migration guide](https://protoarray.vercel.app/guide/migrating-from-2)
lists every code):

1. Compare `error.code` with the new names: search for `'ERR_` and for the lowercase words
   (`'structure'`, `'type'`, `'required'`, …), and give an encode or a decode code by the side
   (`ALX_ERR_ENCODE_TYPE`, `ALX_ERR_DECODE_TYPE`). TypeScript points at every comparison left.
2. A program that builds a protoarray error writes its message first and the code in `options`:
   `new DecodeError('type', 'id', 'number')` is `new DecodeError('Field "id" is not of expected
   type: number', { code: 'ALX_ERR_DECODE_TYPE', path: 'id' })`.
3. Write the standalone modules of the `inline` runtime again (`protoarray compile`): they carry
   the codes of the version that wrote them. Modules of the `import` runtime need nothing.
4. A script that reads the command line's `--json` reads `ALX_ERR_USAGE` and `ALX_ERR_REFUSED`,
   and `ALX_ERR_MODULE` with a `name` where a module threw without a code of its own; the exit
   codes are the same.
5. Code that tells an envelope's error or a binary one by its keys (`'id' in error`,
   `Object.hasOwn(error, 'offset')`) tests the values: every `DecodeError` has both keys,
   `undefined` where they do not apply.

## [2.1.0] - 2026-10-21

2.1 puts the same schema on a binary wire (`@alexify/protoarray/binary`), checks the versions of a
schema against the evolution rules in CI (`@alexify/protoarray/evolve`, `protoarray snapshot` and
`protoarray check`), widens the fingerprint to 64 bits on request, and makes the closures backend
decode wide and sparse records several times faster. The text wire, the canonical form and the
ids of 2.0 do not change; a standalone module written by 2.0 still loads.

### Added

- **A built-in 64-bit fingerprint.** The `fingerprint` option names the hash `id` is of the
  signature: `'fnv1a32'`, the default, unchanged (eight hex digits, the same ids as before), or
  `'fnv1a64'`, the 64-bit FNV-1a over the same UTF-16 code units as sixteen hex digits, for a
  registry of many schemas, where 32 bits collide (two of 65,536 schemas share an id with
  probability 39%; one in 10¹⁰ with 64 bits). The name travels where a function cannot:
  `schema.list`, the entities references reach and a resolved schema hash with it, a standalone
  module writes it (the `list` of a module's schema hashed with the default before), and
  `ERR_ID_COLLISION` names it as the remedy where both schemas are on the default hash (schemas
  on a wider hash or on one of their own are told to use another). A function of the signature
  is accepted as before; anything else is `ERR_INVALID_OPTIONS` ("fnv1a32, fnv1a64 or a
  function"). The 64-bit hash runs on two 32-bit halves: no BigInt a code unit (eight times
  slower) and no BigInt literal in the core, which every bundler's target would have to take.
- **`@alexify/protoarray/evolve`**: `compatible(previous, next, { strict? })` checks two versions
  of a schema by position, the way the evolution rules read, and reports every place where the
  newer one reads an older payload differently: `{ ok, problems }`, each problem with its `path`,
  the `rule` it breaks (`inserted`, `moved`, `removed`, `renamed`, `required`, `retired`, `type`,
  `optional`, `appended`, `wire`, `flat`, `default`, `fingerprint`), its `severity` (`error`,
  `warning`, `info`) and the canonical forms of the two nodes (once per place for the values of
  an enum, flags or a union); `ok` is false on an error, with `strict` on a warning too. A slot
  that becomes optional or retired is a warning (the newer writer may send what an older
  validating reader refuses: deploy readers first), two versions on different fingerprints are
  told apart (`fingerprint`, info: their ids are not comparable). Fields, tuple elements, enum
  values, flag names and a union's values compare by position; references by the entity they
  reach, once per pair; a record written in place and one reached by a reference are the same
  wire; a field that moved is compared where it stands too; a key that changes where neither key
  is anywhere else is a rename, any other shift is an error. A message names five keys or values
  at most and counts the rest, so a wide enum compares in its time. `baseline(schemas)` writes
  schemas as JSON, sorted by name (their snapshots, the options that shape their wire, their
  canonical forms, signatures and ids, and the version of protoarray that wrote the file) and
  `restore(source)` builds them again, taking only the options of the wire from the file and
  refusing one that does not rebuild to what it was written with (`ERR_INVALID_SNAPSHOT`, naming
  what differs with both values); `register()` installs `Schema.compatible`. The core does not
  carry it.
- **`protoarray snapshot <module> [--only A,B] [--out <file>]`** writes the baseline of the
  schemas a module exports, and **`protoarray check <module> --against <baseline.json> [--only
  A,B] [--strict] [--json]`** compares the module with it, by export name: the ids of the two
  versions and one line per problem for each schema with problems, then a summary of what was
  compared, what the module no longer exports (`missing`, a warning) and what the baseline lacks
  (`new`); `--json` writes `{ ok, schemas: { Name: { ok, problems, previous: { id }, next: { id }
  } } }`, or `{ ok: false, error: { code, message } }` when the check could not run. Exit codes:
  0 compatible, 1 incompatible, 2 a wrong command line, 3 the module, its schemas or the baseline
  could not be used. An option takes its value as the next word or after `=`, never another
  option. The usage of the command names every command now, and `--out` refuses to write over
  the module it reads however it was named (`./schemas` for `schemas.js`, a link to it).
- **The binary wire**, `@alexify/protoarray/binary`: `toBinary(schema, value)` gives the bytes of
  a value as a `Uint8Array`, `fromBinary(schema, bytes)` the value back, `register()` installs
  them as `schema.toBinary` and `schema.fromBinary`, for a schema or its `list`. The same plan is
  compiled a second time, by the backend the schema runs (generated code through the one compile
  primitive of `codegen.js`, closures elsewhere; both write the same bytes), with the same errors
  and paths. Decode checks the structure of the wire on every message, whatever `validate` says
  (the bounds of every read, a count against the bytes left, a bitmap, a string, a presence byte,
  a union's tag, a varint's eight bytes at most, the text of a `json` or `bigint` slot), and the
  values behind `validate`: whatever the bytes, `fromBinary` throws `DecodeError` and nothing
  else, in linear time, allocating no array longer than eight times the message; a message is
  read whole (`extra` past it) and the error says where the reader stood (`DecodeError.offset`).
  Encode refuses, besides what the text wire refuses, a string slot without a string, a `bytes`
  slot without a `Uint8Array` and an `integer` slot without a safe integer (`type`), which the
  wire has no form for. A message of up to 128 bytes is decoded without a `DataView` of its own,
  which would cost about as much as reading sixteen doubles: it is copied into a buffer the reader
  keeps, whose view is made once. `maxDepth` counts on the binary wire as on the text one.
  `tests/fixtures/golden-binary.json` holds the bytes of every vector: the wire is a contract,
  a change to it a new major. A record is a header of presence bits (the
  booleans in it) and its fields; integers, dates and decimals are zigzag varints, a `number` a
  float64, an enum index a byte, a string UTF-8 up to 21 characters and UTF-16 past them (copied,
  not transcoded), the rest as in the wire format page. Both sides need the same schema, or a
  schema from `resolve`, which reads what another version wrote and writes for it on the binary
  wire as on the text one: the writer's wire under the reader's keys, order and defaults, a field
  only the writer has read and dropped, or absent when written, the same bridges and errors, in
  both backends. Interned strings, lists of differences and the `flat` and `columns` layouts have
  no binary form (`SchemaDefinitionError` `ERR_NO_BINARY_FORM`, naming the place); the registry
  envelope and streaming stay on the text wire. See The Binary Wire in the guide and the
  benchmarks.
- **Standalone modules carry the binary wire**: `toSource(schemas, { binary: true })` and
  `protoarray compile --binary` write each schema's generated binary codec next to its text
  codec. An import module's schemas carry it in their `compiled` option (`compiled.binary`), which
  `toBinary` and `fromBinary` of `./binary` run instead of building one, so a module loaded under
  a strict CSP serves both wires at the speed of generated code; an inline module embeds the wire
  kernel and its schemas get `toBinary` and `fromBinary` of their own; a recursive schema's
  `maxDepth` counts on the module's codec, slots included. A schema with no binary form, one
  reached by a reference included, is refused when the module is written
  (`ERR_NO_BINARY_FORM`). Without the option a module carries nothing of the binary wire.

### Changed

- **The closures backend decodes faster.** A decoded object starts as a copy of a template that
  holds every field at its default, so a field that is missing costs no store: a sparse record of
  70 fields with three set decodes about four times faster. A nested value is one call instead of
  two, and the loop reads each field by a kind decided when the schema is built. The same template
  serves `flags`, where only the set bits are stored now: a record of 70 flags decodes about four
  and a half times faster on both backends. The wire, the decoded objects and the errors did not
  change. What remains is structural: the closures store each present field through one keyed
  store, about 60 ns a field on decode against 30 in generated code (see
  [Runtimes and CSP](https://protoarray.vercel.app/guide/runtimes)).
- `pnpm bench` measures a record of 128 fields, and the new `pnpm bench:sweep` prints the cost per
  field from 4 to 256 fields for JSON and both backends, each point in a fresh process
  (`bench/results/sweep.json`, which `pnpm bench:report` renders into the table of the runtimes
  guide).
- **The benchmarks measure the binary wire next to the text one.** The comparison has a
  `binary wire` row on every payload (the fastest round trip of every library on all seven), as
  do the cold start and the bundle size; `pnpm bench` measures `toBinary` and `fromBinary` of
  every shape on both backends and of the thousand records (the engine chart of the docs has a
  text and a binary wire, the layouts chart a binary row), and `pnpm bench:releases` the binary
  wire of a release that has one, on generated code.
- The runtime twins (`src/runtime/node.js`, `browser.js`) carry the string functions of the
  binary wire next to base64 (Buffer's in Node.js, `TextDecoder` and loops in a browser; a
  runtime whose Buffer lacks one of Node's own string methods gets the browser twin's loops,
  decided when the twin loads, and the browser's decoder keeps a byte order mark as Buffer's
  does), and
  `DecodeError` `structure` has a `bytes` detail ("is not a Uint8Array") and a `presence` one
  ("is not a presence byte").
- The ABI of standalone modules is 2 (the binary codec next to the text one, `R.depth`, the
  slots' `write` and `read`, the recipe `T.isBytes`). A module generated by 2.0 (ABI 1) still
  loads: the ABI moves only when something is added, never when something is removed or changes
  shape, which would be a new major; a module written for a later ABI is refused with
  `ERR_COMPILED_MISMATCH`, which names both numbers. The `./standalone` subpath brings the
  generator of the binary wire and the wire kernel, +8.8 KB min+gzip over the core where it was
  +2.4 KB; an inline module without `binary` grows by about 0.3 KB min+gzip (the string functions
  of the runtime and the depth guard, which its kernels carry whole), with it by 2.5 KB.
- The core is 22.7 KB min+gzip (the Node.js entry, which carries the browser twin's loops as
  the fallback above) and 22.6 KB (the browser entry) with the string functions of the binary
  wire in the runtime twins and the 64-bit fingerprint; the bundle budget is 23 KB
  (`pnpm size --max-gzip 23` in CI).

### Fixed

- **A record of 128 fields or more decoded seven times slower on closures than one of 127** (26 µs
  against 7 µs): the template was parsed from JSON, which V8 hands over in dictionary mode from 128
  keys on, and a copy of such an object costs a transition per key. The template is built with
  `Object.fromEntries` now and keeps fast properties up to the engine's limit; both backends stay
  linear in the number of fields. The same applied to `flags` of 128 names or more on either
  backend.

## [2.0.0] - 2026-10-16

2.0 hands the definition of a schema to `@alexify/metaschema` and keeps the wire to protoarray.
Schemas are metaschema's: protoarray reads the snapshot a metaschema `Schema` or `Model` writes
(format 1, plain JSON) into the plan its backends compile, so one definition validates with
metaschema and travels with protoarray, and a client that receives a snapshot needs no
metaschema at all. protoarray still depends on nothing: metaschema is recognised by its brand,
and injected through an option where a definition has to be read. The options that shape the
wire (`delta`, `intern`, `sparse`, `layout`) name their places by path; checking the values
given to encode is metaschema's. Versions that cannot follow the append-only rules read each
other through `resolve` and a registry of schemas by id; collections stream item by item and
shrink further with delta-encoded integers and interned strings; generated code can be written
into a module for runtimes without code generation. The wire did not change: a schema of the
same shape writes the same wire as in 1.x and every 1.x payload decodes the same way; its
canonical form and id are the same too, unless it references another schema by name or a name
in it holds the canonical form's punctuation (see Changed).

### Removed

- **The definition DSL.** A plain object is no longer a protoarray definition: `new Schema(name,
  definition)` and `Schema.from(definition)` read a metaschema `Schema`, a metaschema `Model`'s
  entity, a snapshot, or a definition with metaschema injected (`{ metaschema }`). Definition
  errors are metaschema's (its own `SchemaDefinitionError`).
- **`options.schemas`**: a reference by name reaches an entity of a metaschema `Model` (or of the
  snapshot), and a schema reaches its own name for a recursion.
- **`Schema.keys`**: a struct of `any` fields, `{ x: 'any', y: 'any' }`, is the same schema.
- **Checking the values given to encode**: `validate: 'encode' | 'both' | 'decode'`,
  `schema.check(value)` and `check(schema, value)`. `validate` is a boolean again and only says
  whether the wire is checked on decode; encode trusts its values, as 1.0 did, and metaschema's
  `check` and `parse` validate them (`schema.source` is the metaschema Schema it was built from).
  Encode still throws for what has no wire at all: a value of the wrong shape, a union's
  discriminator outside the union, a cycle, a value a list of differences cannot hold.
- **A protoarray `Schema` used by value inside a definition**: embed the metaschema schema (it is
  inlined, with the options of the schema around it), or reference an entity by name (it keeps the
  options given for it in `entities`).
- **`schema.definition`**: `schema.snapshot` is what it was read from, `schema.source` the
  metaschema Schema, if any.

### Added

- **Schemas from metaschema.** `Schema.from(metaschemaSchema, options?)` builds the schema of a
  metaschema `Schema` (`toSnapshot()`, metaschema 3.4 or newer), typed by its Standard Schema
  props; `Schema.from(snapshot, options?)` from a snapshot, with `entity` naming the entity of a
  model's; `Schema.from(definition, { metaschema })` from a definition, reading it with the
  metaschema module given (`@alexify/metaschema` or `@alexify/metaschema/definition`, which does
  not validate); `Schema.from(schema, options?)` the same schema with other options; and
  `Schema.fromModel(modelOrSnapshot, options?)` every entity of a `Model`, by name, references
  between them reaching one another, a recursion between two entities included. Every form of
  metaschema's language has its wire form: `integer`, `any`, `unknown` and `null`; sets (the
  array of their elements), maps (flat key-value pairs), dictionaries (their keys as JSON keys);
  tuples of any elements; `bytes`, `flags` and `decimals`, built in to metaschema since 3.4;
  aliases of types down their chain; calculated fields and functions left out. A reference
  travels as metaschema's check reads it: a stored kind's id, a memory kind's record, as the
  field's `embed` says, or as the new option `references: 'kind' | 'embed' | 'id'` says for every
  reference. A custom type with a check of its own travels as the wire type the new option
  `types` gives it. A stored kind's id field (`<entity>Id`) is a trailing optional field, as in
  metaschema.
- **The snapshot is read as untrusted input**: its format, entity and every form are checked,
  nesting is limited, a `__proto__` or integer-like key is refused (`ERR_RESERVED_KEY`,
  `ERR_INTEGER_KEY`), and a broken one is `SchemaDefinitionError` `ERR_INVALID_SNAPSHOT` with the
  path, so a snapshot sent by a server can define a client's schemas.
- **Options by path**, named as the errors name a place (`address.city`, `orders[].sku`,
  `scores{}`, `pair[1]`, `''` for the root): `sparse: true | paths` and `layout: layout | { path:
  layout }` reach structs and collections inside a record (such a collection is compiled as a codec
  of its own), `intern: true | paths` and `delta: paths` (see below). A path that names no place
  of the schema, or a place of another kind, is `ERR_INVALID_OPTIONS`. `entities` gives the
  entities a reference reaches options of their own.
- **`@alexify/protoarray/resolve`**: `resolve(writer, reader, options?)` reads what `writer` wrote
  as `reader` objects and writes `reader` objects the way `writer` does, for versions that the
  append-only rules cannot bridge; `register()` installs it as `Schema.resolve`. Its wire, id,
  canonical form and layout are the writer's; its keys, key order, types and defaults the
  reader's. Fields match by key, by the reader's `aliases` (metaschema's own option) or by the
  `aliases` option, keyed by reader path (`'address.city': 'town'`, `'orders[].sku'`). The reader
  may drop writer fields (skipped on decode, null on encode), add optional or defaulted ones,
  reorder and rename, widen `integer` to `number` or `bigint` and `decimals` to more decimals or a
  plain number, read an enum by value (a dropped value becomes the default, null when optional,
  an error otherwise), an enum as a string and a string as an enum, flags by name, and anything as
  `json`; union branches pair up by their discriminator values. What cannot be read throws
  `SchemaDefinitionError` `ERR_INCOMPATIBLE`. The result is compiled by the same backends,
  recursion included, so it runs at the speed of a schema of its own.
- **`@alexify/protoarray/registry`**: `SchemaRegistry`, schemas by id and by name, and the
  envelope `[id, payload]` that tells a receiver which version wrote a payload.
  `registry.decode(envelope, reader?)` reads it as its writer wrote it or as any reader schema
  (through `resolve`, once per pair), `registry.encode(schema, value, { as: id })` writes for a
  peer on another version, `stringify` and `parse` do the same with text, and
  `SchemaRegistry.from(modelOrSnapshot, options?)` holds every entity of a model. An unknown id is
  a `DecodeError` with the new code `schema`, a value that is not `[id, payload]` a `structure`
  error; two different schemas under one id (a fingerprint too narrow for the registry) throw
  `ERR_ID_COLLISION` when added.
- **`@alexify/protoarray/standalone`**: a schema's generated code as the source of a module, for
  runtimes that forbid compiling source text (a strict CSP, Cloudflare Workers, Vercel Edge),
  where schemas otherwise run on the slower closures backend. `toSource(schemas, { runtime,
  format })` writes a CommonJS or ES module with the code of the schemas given and every entity
  they reach: one schema as the default export, a record of them as named exports. `runtime:
  'import'` (the default) imports this package and builds real `Schema` instances from the
  snapshots they were read from with the new `{ compiled }` option, whose `backend` is
  `'standalone'`; `runtime: 'inline'` carries its own runtime (the source of the package's error
  classes, type table, layouts and base64) and imports nothing. Neither needs metaschema. A
  generated module compiles no source text while it loads: an `import` module embeds only the
  entities its schemas reach (as `JSON.parse` of their text), with the generated codec of each
  one, of a collection in a layout of its own and of the records of a rows collection (for the
  stream helpers); `{ compiled }` throws `ERR_COMPILED_MISMATCH` when the snapshot no longer
  matches the code, and the module itself when it was generated by another version of protoarray
  (generate it again). `register()` adds `schema.toSource(options)`.
- **The `protoarray` command**: `protoarray compile <module> [--out <file>] [--format cjs|esm]
  [--runtime import|inline] [--only <A,B>]` loads a module (CommonJS or ES) of protoarray schemas,
  metaschema Schemas or metaschema Models (their entities by name; a Model as the whole module
  too) and writes their standalone module. `--out` makes the directory it names and never writes
  over the module it reads; an error names its code, schema and field, a module that does not load
  its file and line. Exit codes: 0 done (`--help` included), 1 not compiled, 2 a wrong command
  line.
- **`stringify` writes the text itself where that is faster**: generated code builds the JSON
  text as it encodes instead of encoding an array and handing it to `JSON.stringify`. The text is
  the text of the wire, byte for byte (a property-based test holds the two together). The new
  option `stringify` says when: `'auto'` (the default) for records whose leaves are booleans,
  enums, flags, dates, integers or decimals, nested records of them included, which measured ×1.0
  to ×1.85 against the native path on Node.js 18 to 24; `'builder'` for any schema, which pays on
  older engines (×1.2 to ×1.8 on Node.js 20) but is up to 30% slower on string-heavy records since
  Node.js 22, whose `JSON.stringify` got a fast path; `'native'` never. Collections longer than 64
  records always take `JSON.stringify`.
- **Streaming.** `schema.encodeEach(values)` and `schema.decodeEach(arrays, options?)` (and the
  free functions of the same names) convert an iterable lazily, a generator for an iterable and
  an async generator for an async one; an error names the index of its value (`[3].name`). The
  `@alexify/protoarray/stream` subpath adds, without any Node builtin:
  - `stringifyLines(schema, values)` and `parseLines(schema, source, options?)`: NDJSON, one
    payload per line, from a string, an iterable or async iterable of strings or UTF-8 bytes, or a
    `ReadableStream`; CRLF and blank lines are accepted, invalid UTF-8 and a line that is not JSON
    are `DecodeError` `json`;
  - `stringifyStream(schema)` and `parseStream(schema, options?)`: the same as `TransformStream`s;
  - `stringifyItems(collection, values)` and `parseItems(collection, source, options?)`: one large
    JSON array of a collection in rows or flat, written a piece per item and read item by item
    while the text arrives, with the collection's rules for null items and errors that name the
    item;
  - `register()`, which installs the six as methods of `Schema`.

  A value that is not iterable is `EncodeError` `iterable` or `DecodeError` `structure`. A
  parser holds one line or one item at a time and no more than `maxLength` characters of it (16
  MiB by default, `Infinity` the longest string the engine builds): a longer one is
  `DecodeError` `structure` at its index, the lines or items before it read. A source may also
  be the whole text as bytes; a byte order mark is dropped; an empty chunk changes nothing; a
  `ReadableStream` read through its reader is cancelled when the consumer stops early. An item's
  text comes from the generated writer of its record where it has one.
- **`delta`**, opt-in by path: an `integer`, a `number`, a `date` or decimals column of a `columns`
  collection travels as its first value and the differences between neighbours (`[100, 1, 2]` for
  ids 100, 101, 103; nulls keep their places), and a list of them anywhere does the same
  (`delta: ['ids', '[].at']`). Only integers have exact differences, so a value that is not one is
  an `EncodeError` `type`. The canonical form marks it (`id:integer~`, `~[date]`), so it changes
  the id.
- **`intern`**, opt-in: `{ intern: true }` for every string of the schema, or the paths of the
  strings to intern. The payload becomes `[table, body]`: the message's distinct interned strings
  in the order they first appear, then the usual wire with each of them as its index. One table
  serves the whole message, the entities it reaches, the records of a collection and recursion
  included. A broken table is a `DecodeError` `structure`, an index outside it `type`. The
  canonical form marks it (`city:string*`).
- **`maxDepth`**, opt-in: `{ maxDepth: 512 }` has every entity a recursion goes through count its
  levels and refuse a value or a payload nested deeper (`EncodeError` `depth`, `DecodeError`
  `structure`, with the path), at the same depth on either backend and in generated modules,
  before the stack runs out. By default nothing is counted, as in 1.x: the call stack is the
  limit, which the closures backend reaches sooner than generated code (on Node.js 24, about
  1,800 levels of a linked list against 3,500). A schema without a recursion is never
  wrapped; one with a limit encodes about 8% and decodes about 3.5% slower on deep trees. The
  entities a reference reaches, a `list` and a resolved schema (the reader's) take it.

### Changed

- **The id covers the entities a schema references.** `schema.id` is the fingerprint of the
  canonical form followed by the canonical form of every other entity the schema reaches by
  reference (`;Address={city:string}`, by name); the `fingerprint` option receives that text. A
  reference prints as a name, so in 1.x two versions whose referenced schema changed had one id,
  and a registry or `resolve` took them for one version and misread the payload. A schema that
  references no other schema (a recursion to its own name included) keeps its 1.x id; one that
  does gets a new one. `toString()` is unchanged.
- **TypeScript**: a schema is typed by the metaschema Schema it is built from, through its
  Standard Schema props (`~standard.types`) read by their shape: `Schema<Output, Input>`, the
  output as decode gives it (`Decoded<T>`: every key present, the missing ones `null`), the input
  as metaschema's. The definition-literal types (`Definition`, `Infer`, `Input`, `Encoded`,
  `FieldDefinition` and their kin) are gone. `EncodeErrorCode` loses `required` and `enum`;
  `SchemaErrorCode` gains `ERR_INVALID_SNAPSHOT`, `ERR_COMPILED_MISMATCH`, `ERR_ID_COLLISION` and
  `ERR_UNKNOWN_SCHEMA`; `DecodeError` gains `id`, `SchemaDefinitionError` `cause`; `Backend` gains
  `'standalone'`.
- `encode`, `decode`, `stringify` and `parse` as free functions are typed after the methods of
  the schema they get (`Parameters`/`ReturnType`), which accepts any schema or collection.
- **The core is larger**, about 21.5 KB min+gzip (the bundle budget is 22 KB): the wire forms of
  metaschema's whole language, the text builder, the compaction options and the assembly of a
  snapshot's entities. The registry, streaming, resolve and standalone extras are subpaths that
  add 1.8 to 2.5 KB each to a bundle that uses them.
- **The entities of one snapshot are read together, then compiled**: every entity a reference
  reaches is read from a list (a chain of thousands of entities reads in linear time and never
  exhausts the stack), whether a payload carries a string table and whether a recursion goes
  through an entity are then decided over the whole graph, and each is compiled last, an alias
  after the entity it stands for. An entity in a recursion with interned strings writes one wire,
  whichever entity is built first. An alias (an entity that is a reference to another) encodes,
  decodes, resolves and has the keys and layout of what it stands for; references that come back
  to themselves with no record between them are `ERR_INVALID_SNAPSHOT`.
- **Names in the canonical form**: a key, an enum value, a flag name, a discriminator or an entity
  name that holds the form's punctuation (`:,{}[]()|?=@;*~<>`), begins with a quote or is empty
  prints as a JSON string, and so does a string enum value that reads as a number (`enum("1")`
  against `enum(1)`): two schemas that printed the same with different wires now have different
  ids. Every 1.x form without such names is unchanged. The list of a recursive schema has the id
  of its canonical form again, as in 1.x.
- **Paths**: a dictionary's key, which the payload gives, is written as a plain name or as a quoted
  JSON string cut to 64 characters (`scores["a b"]`), the same on both backends; a record's key
  that holds a path's punctuation (`.`, brackets, braces), begins with a quote or is empty is
  quoted the same way (`["a.b"].c`), in the paths of options too; a column of a `columns`
  collection is named by its field (`[].price`, was `[2]`). A path keeps 64 levels at most, both
  ends, and is written once: an error deep in a payload no longer costs an error per level.
- **Errors**: the registry's `decode` and `parse` throw only `DecodeError`; an envelope's id is
  the error's `id` and no longer part of its message (`Value is not of a schema this reader can
  read`), and a version the reader cannot resolve is that error too, the `ERR_INCOMPATIBLE` its
  `cause` (tried once per pair). Writing `as` an id the registry does not know is
  `ERR_UNKNOWN_SCHEMA`. A union without a discriminator is `ERR_INVALID_UNION`, `sparse` on a
  union's branch `ERR_INVALID_OPTIONS`. An error in an entity a reference reached says which
  (`(reached from "A" at "b")`); an enum's expected values are its first 16; what breaks the
  reader unchecked is `ERR_INVALID_SNAPSHOT` with the error as its `cause`; `throw null` from a
  getter passes through encode as it is. The error classes declare their constructors.
- **Options are checked**: `entities` names entities of the snapshot, each one's options are
  checked whether a reference reaches it or not and may not hold `entity`, `entities` or
  `metaschema`, and one an entity leaves undefined is the shared one; `layout: 'rows'` takes an
  array; an `aliases` path of `resolve` names a field of the reader; `fingerprint` returns a
  non-empty string; `entity` with a metaschema Schema names its own entity; a flag name like an
  integer is `ERR_INTEGER_KEY`. A schema keeps copies of the lists and records it was built
  with.
- **Values**: a `decimals` number that scales past the safe integers (NaN and the infinities
  too) is `EncodeError` `type` whatever `validate` says, since no decoder reads its wire; a
  validated `date` decodes whole milliseconds within ±8.64e15 only, in lists of differences too;
  a `BigInt` or a `Symbol` as a date encodes as `null`; a Map, a Set or a Date is told by its
  brand, not by a tag it claims; a safe integer given to a `bigint` field travels as its decimal
  string; the text builder calls `toJSON` once, as `JSON.stringify` does (a BigInt's too). A
  default of another type than its field is metaschema's, never decoded; a hole in a list of the
  snapshot is a missing element. A schema built again for another entity of its snapshot has no
  metaschema `source`.
- **resolve**: a root scalar that only changes its optionality resolves; a writer's union branch
  whose values the reader partly dropped resolves, the dropped ones a `DecodeError` `union`; a
  resolved schema is no input of `resolve` or of a registry (`ERR_SCHEMA_EXPECTED`); a resolved
  schema has the writer's id whatever its fingerprint, and the reader's `stringify`; long enums
  and many branches resolve in linear time; interned strings inside a recursion resolve; a chain
  of references too long for the stack is `ERR_INCOMPATIBLE`, not a `RangeError`.
- **Code generation is tried once a schema may use it**: `{ codegen: false }` and the schemas of
  a generated module never call `new Function`, so a strict or report-only CSP reports nothing.
  `stringify` is as fast as in 1.1 where it writes through `JSON.stringify`, and no text writer
  is generated for the records of a flat or columns collection.

### Upgrading from 1.x

The wire did not change: a 2.0 schema of the shape of a 1.x schema writes its payloads and has
its id (unless it references another schema by name, whose shape the id now covers, or a name in
it holds the canonical form's punctuation, which it now quotes), so the two versions talk to each
other. What changes is how a schema is defined:

- Define the schema in metaschema and build the protoarray schema from it:
  `Schema.from(new metaschema.Schema('User', definition))`, or keep the definition literal and
  inject metaschema: `Schema.from(definition, { metaschema })`. The spelling of the 1.x DSL is
  metaschema's, so most definitions stay as they are.
- `'?User'` with `options.schemas` becomes an entity of a `Model` (`Schema.fromModel(model)`);
  a schema reaches its own name without one.
- Reading as metaschema does differs where 1.x went its own way: a reference to a stored kind
  (`Entity`, …) travels as its id unless the field says `embed: true` (or the option
  `references: 'embed'`); a stored kind adds its trailing id field (`<entity>Id`, `id` when
  anonymous), which replaces a field of that name and moves when a field is appended after it, so
  declare it (`userId: '?string'`) to keep its position; a struct whose first key is a type name
  needs a kind first, `{ Struct: {}, type: … }`.
- A protoarray schema used by value with its own `layout` or `sparse` becomes the path option of
  the schema around it, `{ layout: { items: 'flat' } }`.
- `Schema.keys(['x', 'y'])` becomes a definition of `any` fields.
- `{ validate: 'both' }` and `check()` become metaschema's `check` or `parse` before `encode`.

## [1.1.0] - 2026-10-15

Unions for tagged messages such as wrpc's packets, binary data, fixed-point numbers, records and
flags past 31 slots, validation of the values given to encode on request, and `check`. Every 1.0
payload decodes the same way, a payload that uses none of the new constructs is byte for byte what
1.0 writes, and a 1.0 caller sees no change: encoding trusts its values by default, as it did.

### Added

- **Unions**, in metaschema's spelling: `{ union: [Call, Event], discriminator: 'type' }`, where
  every branch is a struct whose `type` field is a required enum. A value travels as `[tag, ...the
  other fields of its branch]`, the tag being the index of the discriminator value among the values
  of all branches, so wrpc-style packets (`{ type: 'call', id, method, args }`) lose both their keys
  and the repeated discriminator. A union can be the whole schema, a field or an array item;
  branches can be inline, `Schema` instances or names; `Infer` gives the union of the branches,
  narrowed by the discriminator. An unknown discriminator or tag is an `EncodeError` /
  `DecodeError` with code `union`, whatever `validate` says; a broken union is
  `SchemaDefinitionError` `ERR_INVALID_UNION`.
- **`schema.check(value)`** and `check(schema, value)`: the `EncodeError` that encoding the value
  with validation would throw, or `null`, without throwing over the data. It validates whatever
  `validate` the schema and the schemas it embeds were built with, through a codec compiled once on
  the first call.
- **Validation of the values given to encode, on request.** `validate` takes a direction: `true`
  (the default) or `'decode'` checks the wire on decode and trusts the values, as 1.0 did;
  `'both'` checks the values too: a missing required field or tuple element throws `EncodeError`
  `required`, a value of the wrong type (`NaN`, the infinities, an invalid date, anything but a
  `Uint8Array` for `bytes`) `type`, a value outside an enum `enum` (an exact match: `'20'` is not
  `20`), a `null` record in a `flat` or `columns` collection `type`, each with a path such as
  `orders[1].sku`; `'encode'` checks only the values; `false` trusts both sides. The checks are
  compiled into the codec, so one that does not ask for them carries none. A `date` accepts a
  `Date` or a timestamp, a `bigint` a BigInt, a safe integer or a string of digits.
- **Sparse records past 31 fields**: one `[mask, ...present values]` segment per 31 fields,
  trailing empty segments left off. Up to 31 fields the wire is the 1.0 form, so a sparse record
  can grow past 31 fields without breaking older decoders, which read the first segment.
- **`bytes`**: a `Uint8Array` (a `Buffer` or a subclass too) travels as standard base64 with
  padding and decodes as a plain `Uint8Array` with a buffer of its own, in Node.js as in browsers.
  Only canonical base64 decodes (the text must encode back to itself), the same on every platform.
  Node.js converts through `Buffer`, browsers through `Uint8Array.prototype.toBase64` where they
  have it and `btoa`/`atob` elsewhere: a runtime twin, `src/runtime/node.js` and
  `src/runtime/browser.js`, mapped by the package.json `browser` field.
- **Decimals**: `{ type: 'number', decimals: n }` (n from 0 to 15) travels as
  `Math.round(value × 10ⁿ)` and decodes as that integer ÷ 10ⁿ, so `19.99` is `1999` on the wire
  and `0.1 + 0.2` is `30`. It is a valid metaschema long form; 1.0 ignores the option, so a field
  using it needs 1.1 on both sides, and its canonical form (`number(2)`) gives it another id.
- **Flags past 31 names**: the bitmask becomes an array of 31-bit words once a name past 31 is
  set, and stays one integer while none is, so a decoder of up to 31 names keeps reading the
  payload until then. A 1.0 decoder does not read the array form: deploy decoders before setting
  the new names.
- **The fallback cause**: `schema[Symbol.for('alexify.protoarray.fallback')]` holds the error that
  made the automatic backend choice fall back to closures (a CSP's `EvalError`), off the public
  surface, so a fallback can be told from a choice.
- **Docs**: a [wrpc guide](https://protoarray.vercel.app/guide/wrpc) with a packet codec built on
  a union, and a `packets` scenario in the benchmarks (100 mixed wrpc packets).

### Changed

- **The bundle** is 10.8 KB (Node.js entry) and 10.9 KB (browser entry) min+gzip, up from 7.7 KB;
  the CI budget is 11 KB.
- A cyclic value, or one nested deeper than the call stack, throws `EncodeError` `depth` instead
  of a `RangeError`; any other `RangeError` passes through as it is.
- An array given where a record is expected is `EncodeError` `object`, like any other non-object.
- A sparse mask must be a non-negative 31-bit integer; a negative one is `DecodeError`
  `structure`.
- A struct whose first key is `union` holding an array is now a union, as metaschema reads it, and
  one whose first key is `union` holding anything else throws `ERR_UNKNOWN_TYPE` like any struct
  starting with a type name.
- **TypeScript**: `EncodeErrorCode` gains `required`, `type`, `enum`, `union` and `depth`, and
  `DecodeErrorCode` gains `union`, which an exhaustive `switch` over them will notice; a
  capitalised key holding plain metadata (`{ Entity: {}, … }`, metaschema's kind) is no longer a
  field in `Infer` and `Input`; `SchemaOptions.validate` is `boolean | 'decode' | 'encode' |
  'both'`. The typings need TypeScript 5.0 or newer, as in 1.0.
- The third constructor parameter of `EncodeError` is the detail of the message (the expected
  type), as `DecodeError`'s is, not the schema name.
- The closures backend encodes 9–26% faster than 1.0 (one loop per record shape, the type's own
  check per field), a validated `bytes` field decodes once instead of twice, and the generated
  source of a codegen codec is produced again when read through the codec symbol instead of
  being kept in memory.

### Fixed

- Decoding without validation no longer throws a `TypeError` for a BigInt in a `date` or `flags`
  slot, and leaves a non-number in a `date` slot as it is instead of making an invalid `Date`.
- `check`, and `encode` with its values checked, never throw a raw `TypeError` over the value: an
  enum or union lookup takes only strings and numbers, and only a real `Uint8Array` view (from any
  realm, a subclass included) is `bytes`, whatever its `Symbol.toStringTag` says.

### Upgrading from 1.0

Nothing changes by default: the wire is checked on decode and the values given to encode are
trusted, as before. To have `encode` check its values, build the schema with
`{ validate: 'both' }`; to check a value without throwing, call `schema.check(value)`. Code that
switches on `EncodeErrorCode` or `DecodeErrorCode` exhaustively needs the new codes.

## [1.0.0] - 2026-10-14

The first release of the format: objects travel as positional JSON arrays under a schema both
sides share, so keys never go over the wire and `JSON.parse` has less to do.

### Added

- **`Schema`**: `new Schema(name, definition, options?)`, `Schema.from(definition, options?)` and
  `Schema.keys([...])` compile a definition once into a codec with `encode`, `decode`,
  `stringify` and `parse`, plus `keys`, `id` (a fingerprint of the canonical form), `list` (the
  same records as rows), `backend`, `layout` and `toString()`.
- **Definition DSL**, a subset of `@alexify/metaschema`: `'string'`, `'number'`, `'boolean'`,
  `'bigint'`, `'json'`, the new `'date'`, optional fields as `'?type'`, `'key?'` or
  `{ type, required: false }`, `default` values, nested structs, `{ array: T }`, tuples,
  `{ enum: [...] }` of any size, the new `{ flags: [...] }` of up to 31 names, schemas used by
  value, references by name (`'User'`) through `options.schemas` or the schema's own name for
  recursion.
- **Wire rules**: one field per position in declaration order; `undefined`, `null` and a missing
  key all travel as `null`; trailing `null`s are trimmed; `enum` travels as its index, `date` as
  epoch milliseconds, `bigint` as a decimal string, `flags` as a bitmask; decoded objects carry
  every key in schema order with `null` for what was missing.
- **Layouts**: `{ sparse: true }` encodes a struct as `[mask, ...present values]`;
  `{ layout: 'flat' | 'columns' }` for collections of records next to the default rows.
- **Validation on decode** (default on, `{ validate: false }` to trust the wire): structure, types,
  required fields and enum ranges, reported as `DecodeError` with a `code`, a path such as
  `orders[1].sku` and the `schema` name; `{ strict: true }` rejects elements beyond the schema.
  Whatever the input, `decode` and `parse` throw nothing but `DecodeError`: a recursive schema's
  payload nested deeper than the call stack is a `structure` error, and without validation a
  value with no wire form of its type is passed through, never converted. `EncodeError` (with
  `code`, `path` and `schema`) for a record that is not an object or a collection or tuple that
  is not an array; `SchemaDefinitionError` for a broken definition or options.
- **Schemas inside schemas**: a `Schema` used by value or by name is called through its own
  compiled codec, so it keeps its own options, `layout` and `sparse` and is compiled once;
  `schema.list` reuses the codec and the name the same way.
- **`fingerprint` option**: `(canonical) => string` replaces the default FNV-1a 32-bit `id` with
  any synchronous function of the canonical form, for registries that need more than 32 bits.
- **Two backends**: generated code through `new Function` where the runtime allows it, composed
  closures otherwise (CSP without `unsafe-eval`, Cloudflare Workers, Vercel Edge); `{ codegen }`
  picks one explicitly, and in automatic mode a schema whose function the runtime still rejects
  falls back to closures. Both are run through the same test suite and a property-based parity
  suite. The generated source is kept on the codec, reachable through
  `Symbol.for('alexify.protoarray.codec')`, for debugging.
- **Schema evolution** by construction: append fields at the end, never reorder; a newer decoder
  reads older payloads (missing fields are `null` or their default), an older decoder ignores
  the extra positions of newer ones.
- **TypeScript**: `Infer<D>` (what decode returns) and `Input<D>` (what encode accepts) inferred
  from the definition literal, with `const` type parameters.
- **Benchmarks**: `pnpm bench` for the engine (the median of five rounds, with its spread) and
  `pnpm bench:compare` against JSON, protobufjs, avsc, msgpackr, @msgpack/msgpack, cbor-x and
  fast-json-stringify, with payload sizes raw, gzip and brotli; `pnpm bench:report` writes the
  tables into the README and the docs.
- **Documentation site** at [protoarray.vercel.app](https://protoarray.vercel.app/): schema,
  types, optional fields, collections, evolution, errors, TypeScript, runtimes, compression,
  wrpc, wire format and the API reference.

### Changed

- The placeholder `encode(schema, value)` and `decode(schema, array)` now take a `Schema`
  instance; `stringify` and `parse` join them.
- The bundle-size gate moved from 4 KB to 8 KB min+gzip; the library is 7.7 KB.

## [0.0.1] - 2026-10-09

### Added

- **Package scaffold** set up like the other Alexis libraries: plain CommonJS with no build step,
  a hand-written `index.d.ts`, a closed `exports` map with a `browser` entry, and zero runtime
  dependencies.
- **Tooling:** pnpm, oxlint and oxfmt, `node:test` suites with c8 coverage gates, tsd type tests,
  an export-parity check between the runtime and `index.d.ts`, bundle tests through esbuild, a
  bundle-size budget (`pnpm size`) and a zero-dependency benchmark harness (`pnpm bench`).
- **CI** on GitHub Actions and a VitePress documentation site at
  [protoarray.vercel.app](https://protoarray.vercel.app/).

[unreleased]: https://github.com/Alexis-Technologies/protoarray/compare/v3.1.0...HEAD
[3.1.0]: https://github.com/Alexis-Technologies/protoarray/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/Alexis-Technologies/protoarray/compare/v2.1.0...v3.0.0
[2.1.0]: https://github.com/Alexis-Technologies/protoarray/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/Alexis-Technologies/protoarray/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/Alexis-Technologies/protoarray/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Alexis-Technologies/protoarray/compare/v0.0.1...v1.0.0
[0.0.1]: https://github.com/Alexis-Technologies/protoarray/releases/tag/v0.0.1
