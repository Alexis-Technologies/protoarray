# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

**protoarray** (npm package `@alexify/protoarray`) is a fast, zero-dependency schema-based compact
serialization library for JavaScript, a lightweight alternative to Protocol Buffers. A payload such as
`{ name: 'Alex', age: 27 }` travels as the positional array `['Alex', 27]`; the client and the
server share a schema of keys and positions, so the receiver knows that position `0` is `name` and
position `1` is `age`. The payload is still plain JSON. It has zero runtime dependencies and runs
in Node.js ≥ 18 and browsers.

It is maintained by Alexis Technologies and set up like the sibling libraries
`@alexify/metaschema`, `@alexify/kerberos` and `@alexify/migronaut`. `origin` is
`Alexis-Technologies/protoarray`. **Since 2.0 schemas are metaschema's:** protoarray has no
definition DSL of its own; it reads the snapshot (format 1) a metaschema `Schema` or `Model`
writes (`toSnapshot()`, `toJSON()`, metaschema ≥ 3.4) into its plan, so one definition validates
with metaschema and travels with protoarray. 1.0 and 1.1 (on npm) had their own DSL; the wire,
the canonical form and the ids did not change.

Package manager is **pnpm** (pinned in `packageManager`).

## Commands

```bash
pnpm install                       # also links the alexiskills skills into .claude/skills (prepare)
pnpm test                          # node --test tests/unit/*.test.js
node --test tests/unit/codec.test.js   # a single file
node --test --test-name-pattern="Layouts" tests/unit/*.test.js   # filter by name
pnpm run test:coverage             # c8 over src/ and bin/, gated at 100 lines/statements/branches/functions per file
pnpm run test:types                # tsd: tests/types/*.test-d.ts against index.d.ts and the subpath d.ts files
pnpm run check:dts                 # tsc --noEmit --strict over every d.ts on its own
pnpm run test:consumer             # tsc -p tests/consumer: the package by its name under nodenext, ESM and CJS
pnpm run check:pack                # pnpm's packing list: nothing that stays in the repo ships, every file package.json names does
pnpm run lint                      # oxlint src tests scripts bench bin, unused disable directives are errors
pnpm run format                    # oxfmt src tests scripts bench bin (format:check in CI)
pnpm size [--budgets <file>]       # esbuild min+gzip of every exports entry (and what each subpath adds), each held to its budget in scripts/size-budgets.json
node bin/protoarray.js compile <module> [--out f] [--format cjs|esm] [--runtime import|inline] [--only A,B] [--binary]   # the CLI
node bin/protoarray.js snapshot <module> [--only A,B] [--out f]   # the baseline of ./evolve
node bin/protoarray.js check <module> --against <baseline.json> [--only A,B] [--strict] [--json]
node bin/protoarray.js --version    # also --help
pnpm bench [filter] [--json] [--save] [--compare]   # engine ops/sec of both backends on both wires (median of 5 rounds ± spread), each scenario in a process of its own (--scenario <name>), manual only; --save writes bench/baseline.json
pnpm bench:compare [--scenarios a,b] [--adapters x,y] [--no-cold-start] [--save]   # against JSON and 11 codecs, plus the cold start; --save merges into bench/results/compare.json
pnpm bench:sweep [--widths 4,8,…] [--standalone] [--json] [--save]   # ns per field by record width, each (backend, width) point in a fresh process; --save writes bench/results/sweep.json
node bench/arrays.js [filter] [--root <checkout>] [--json]   # the arrays filled by index (`new Array(n)`), one case per process; --root measures another checkout
pnpm bench:releases [--ref v1.0.0] # a release (a tag, via git archive) or the current tree on the compare scenarios, both backends and the binary wire (2.1 on); merges into bench/results/releases.json
pnpm size:compare [--save]         # browser bundle of one record's round trip per library, bench/results/size.json
pnpm bench:report                  # the SVG charts (docs/public/benchmarks/) and the tables of README.md and docs/guide/benchmarks.md
pnpm docs:comparison               # renders docs/comparison.json (the feature matrix) into README.md and docs/guide/comparison.md
pnpm run docs:dev                  # VitePress dev server for docs/ (docs:build, docs:preview)
```

`prepublishOnly` runs lint + format:check + test:coverage + test:types + test:consumer + check:dts +
check:pack. Treat it as the pre-merge gate. There is no build step.

## No build step: CommonJS + hand-written types

- `src/` is plain CommonJS (`require`/`module.exports`) and ships as is. No TypeScript syntax, no
  `import`/`export`, no `'use strict'`.
- The root `index.js` is a one-line shim over `src/index.js`. `browser.js` intentionally mirrors
  it. Do not deduplicate the two (see "Platform"). `exports` has seven subpaths: six of code,
  `./registry`, `./resolve`, `./stream`, `./standalone`, `./evolve` and `./binary`, and
  `./package.json`. The six are one-line shims (`registry.js`, `resolve.js`, `stream.js`,
  `standalone.js`, `evolve.js`, `binary.js`) over `src/` modules of the same names, each with its
  own d.ts; they hold what the core does not need, as free functions with the schema first, and
  `register()` installs the methods (`Schema.prototype`, or `Schema.resolve` and
  `Schema.compatible`, non-enumerable) through `registrar` of `schema.js`, once per process. Their
  d.ts declare those methods by module augmentation of `Schema`.
- `src/index.js` lists every export **by name** (`module.exports = { Schema, encode, … }`), never by
  spreading module objects. cjs-module-lexer only sees named keys, and ESM
  `import { Schema } from '@alexify/protoarray'` depends on it.
- `index.d.ts` is the only source of the public types, written by hand. A public API change touches
  `src/index.js`, `index.d.ts` and a test together. `tests/unit/export-parity.test.js` compares
  runtime exports with the declared value exports for both entries and imports every name from ESM.
  `tests/types/*.test-d.ts` (tsd) pin signatures and the inference. `check:dts` needs `--target
  es2022` because there is no tsconfig. **The typings import nothing of metaschema** (not even
  types: a consumer without it must compile): `Schema<Output, Input>` takes its types from a
  source's Standard Schema props (`'~standard'.types`, read by their shape: `Typed`, `InputOf`,
  `OutputOf`), the output through `Decoded<T>` (optional keys present and `| null`, as decode
  gives them); a snapshot or a definition is `Schema<unknown>` unless a type argument says more.
  The tsd tests import `@alexify/metaschema` (a devDependency) to build typed sources. `AnySchema`
  (not `Schema<any>`) is what registries and free functions accept; the free functions are typed
  after the schema's methods (`Parameters<S['encode']>`).
- `package.json` has a closed `exports` map (`.`: `types`, `browser`, `default`; each subpath:
  `types`, `default`), a `bin` (`protoarray` → `bin/protoarray.js`) and a `files` allowlist: the
  root shims and d.ts files, `bin`, `src`, README, CHANGELOG, LICENSE and SECURITY.
  `export-parity.test.js` checks every subpath against the map, the list and `check:dts`.

## Zero dependencies

There is no `dependencies` key in `package.json`, and there won't be one, **nor a
`peerDependencies` one** (Alex's decision, 2026-10-15). Another library reaches protoarray by
dependency injection through options, or by a structural contract, never by a require:
metaschema's objects are told by their global brand (`Symbol.for('alexify.metaschema.brand')`,
`FOREIGN` in `plan.js`) and their public methods called (`toSnapshot()`, `toJSON()`), and a raw
definition is read by the metaschema module the caller passes (`{ metaschema }`).
`platform.test.js` fails on a require or import of `@alexify/metaschema` in `src/`, `bin/` or the
d.ts files. If a small helper is needed, copy it into `src/` with an attribution header.
devDependencies are fine (metaschema for the tests, the comparative benchmark's libraries).

## Repository layout

```
index.js  browser.js  index.d.ts   root entry shims + hand-written types
registry.js resolve.js stream.js standalone.js evolve.js binary.js (+ .d.ts)   subpath shims + types
bin/protoarray.js   the CLI: `protoarray compile`, `snapshot`, `check` (Node, outside src/)
src/
  index.js          public barrel (explicit named exports)
  schema.js         Schema class: sources (metaschema Schema/Model, snapshot, `{ metaschema }`),
                    options, the assembly of a snapshot's entities, plan → backend,
                    list/id/stringify/parse, fromModel, encodeEach/decodeEach, `compiled`
  snapshot.js       metaschema snapshot (format 1) → plan, the options by path, hardening
  plan.js           the plan's node typedefs, slots, canonical form, FNV-1a fingerprint
  resolve.js        writer plan × reader plan → resolved plan; resolve()/register() (./resolve)
  types.js          scalar type table (a closed kernel): checks, conversions, bridges, interned
                    strings, delta lists, recipes; shared by both backends
  runtime/          platform twin: base64 for `bytes` and the strings of the binary wire (UTF-8
                    and UTF-16, both ways); node.js (Buffer) and browser.js (a closed kernel)
  codegen.js        new Function backend (the only file that may compile source text), the builder
  closures.js       no-eval backend, same semantics, used as the fallback and as the reference
  layouts.js        flat/columns layouts, delta columns, the interned root (a closed kernel)
  codec.js          functional entry points over a Schema
  errors.js         SchemaDefinitionError, EncodeError, DecodeError, the codes of the kinds,
                    decodeError/encodeError/fail/nest helpers (a closed kernel)
  registry.js       SchemaRegistry and the [id, payload] envelope (./registry)
  stream.js         NDJSON, TransformStreams, stringifyItems/parseItems (./stream)
  standalone.js     toSource (both wires), the import runtime, the inline kernel, register
                    (./standalone)
  evolve.js         compatible (a newer version against an older one, by the rules of the
                    evolution guide), baseline/restore (the schemas of a module as JSON, for
                    `protoarray snapshot` and `check`), register (./evolve)
  binary.js         toBinary/fromBinary/register: the same schema on the binary wire (./binary);
                    the codec kept on the schema (or carried by a standalone module), the backend
                    the schema runs
  binary/           wire.js (Writer/Reader kernel over the runtime twin: varints, header bitsets,
                    strings), generate.js (generated backend through codegen.compile),
                    closures.js (the no-eval twin and reference, same bytes and errors),
                    inspect.js (what has no binary form, whether a plan reads float64s; shared
                    with standalone.js, which must not pull closures.js)
tests/
  unit/*.test.js    node:test suites, one per area, every behavioural suite runs per backend
  support/          BACKENDS + normalize, define/named/model (metaschema injected), the
                    wire-format vectors, the random generator, its translate and mutate (the
                    reader versions of the resolved parity suites), binary-cases.js (the edges
                    of the binary wire held to golden-binary.json), bounded.js (a test held
                    to the runner's timeout)
  fixtures/         modules of metaschema schemas for the CLI tests, golden-1x.json,
                    golden-binary.json, standalone-abi1.js (an import module written by 2.0.0)
  types/*.test-d.ts tsd assertions
  consumer/         esm.mts and cjs.cts: the package by its name under nodenext (test:consumer)
scripts/size.js     bundle-size report and the gate of scripts/size-budgets.json (a budget per exports entry)
scripts/check-pack.js   what the tarball ships, from pnpm's packing list (CI and prepublishOnly)
scripts/size-compare.js   cross-library bundle sizes; scripts/comparison.js renders the feature matrix
bench/              engine harness (bench.js), the arrays filled by index (arrays.js), the width
                    sweep (sweep.js), comparison (compare.js +
                    compare/: adapters, scenarios, measure, releases-worker), releases.js, report.js
                    + report/ (model.mjs: the chart models, svg.mjs: README images); baseline.json
                    and results/*.json are snapshots (results/binary.json is the run of the spike
                    that decided ./binary, kept as it was for the docs)
docs/               VitePress site (protoarray.vercel.app), not published; comparison.json is the
                    data of the feature matrix, .vitepress/theme/components/Bench*.vue the charts
.claude/skills      a symlink to the alexiskills of node_modules (made by prepare, git-ignored)
```

## Architecture

`new Schema(name?, source, options)` runs three steps once, at construction:

1. **`snapshot.js`** reads the source's snapshot into a plan. The source (`sourceOf` in
   `schema.js`) is a metaschema Schema (`toSnapshot()`), a Model (`toJSON()` and `entity`), a
   protoarray schema built again with other options (its `snapshot`), a snapshot object, or a
   definition read by the injected `{ metaschema }`. The plan is a tree of nodes (`struct`,
   `union`, `array` (a `Set` with `container: 'set'`), `map`, `dict`, `tuple`, `scalar`, `ref`).
   A struct node holds `fields` (`key`, `index`, `isRequired`, `defaultValue`, `node`, `aliases`),
   `keys`, `isSparse` and `tail` (the index where the trailing run of optional fields starts, the only part
   that may be trimmed off the wire). Scalar nodes come from `types.js` and carry `check` (the
   wire), `pack` and `unpack` (null for identity types). A `union` node holds the discriminator
   `key`, a `tag` enum over the values of all branches and `branches` (`node`, `first`, `count`,
   `source`): each branch is a fresh struct node without the discriminator, with `tag` (`key`,
   `position`, `keys`, `values`). A reference to an entity that travels as the record (`embed`,
   `references`, the store of the target's kind, as metaschema's check decides) becomes a `ref`
   node with a **`slot`** to that entity's compiled codec: the entities of one snapshot are built
   together in an *assembly*, in three steps (`assemble`): every entity a reference reaches is
   read first, from a list (`unitOf`, `readUnit`: a slot is a placeholder until its entity is
   compiled, so a chain of references is no recursion); `analyse` then decides over the whole
   graph whether each payload carries a string table (`slot.isInterned`, read by `internedIn`) and,
   with Tarjan's components (`cyclic`), which entities a recursion goes through; `ordered`
   compiles each, an alias (a root `ref`) after what it stands for, a cycle of aliases refused.
   With `maxDepth` (opt-in) the codec of a recursive entity is `layouts.guarded`: it counts
   nesting levels and refuses past the limit, so both backends fail at the same depth before the
   stack runs out; by default, and for schemas without a recursion, nothing is wrapped and the
   stack is the limit (`boundary` turns its overflow into a depth error). An entity's own options come from `entities` over the
   shared ones (`SHARED`); `INHERITED` is what a nested layout, a `list` and a resolved schema
   take. An error in an entity a reference reached names it (`via`). A collection inside a record with a
   layout of its own (`layout: { path }`) is compiled as a root of its own (the module-private
   `PLANNED` option) and called through a slot too, as is the item codec of `schema.list`. Both
   backends call a slot wherever one is present; a root never keeps one, except a root `ref`,
   which aliases the referenced codec. The options that shape the wire name their places by path
   (`placesOf`): the reader marks each place it meets and reports a path that names none. The
   snapshot is untrusted input: every form is checked, nesting is limited (64), `__proto__` and
   integer-like keys are refused. The plan also has a canonical string (`schema.toString()`, with
   a `?` prefix for an optional root scalar; a reference prints as `@Name`; a name or a value with
   the form's punctuation prints as a JSON string, `print` in `plan.js`) and a *signature*
   (`signature` in `plan.js`, `schema[Symbol.for('alexify.protoarray.signature')]`): the
   canonical string followed by `;Name=<canonical>` for every other entity reached by reference,
   by name. `schema.id` is the fingerprint of the signature (FNV-1a 32-bit, or the `fingerprint`
   option's function of it, the default one hashed a piece at a time, `identify`), so a changed
   referenced entity changes the id; `resolve` and the registry compare signatures without
   writing them out (`schema[SAME](other)`, over the reached entities each schema keeps, not
   their text). Without references to other entities the signature is the
   canonical string, and both are what 1.x computed from its own DSL:
   `tests/fixtures/golden-1x.json` holds them to it.
2. **A backend builds `{ encode, decode }` from the plan.** `codegen.js` emits one encode and one
   decode function per struct through `new Function` (array and object literals, so every decoded
   object has the hidden class an object literal would). `closures.js` composes closures over the
   same plan and objects start as a spread of a template that holds every key at its default, so
   their hidden class is still stable and a missing field costs no store; the template comes from
   `Object.fromEntries` (`literal` in `types.js`), which keeps fast properties: V8 hands an object
   parsed from JSON over in dictionary mode from 128 keys, one filled by keyed assignment from
   about 18, and a spread of either costs a transition per key (`pnpm bench:sweep` tracks the cost
   per field, `wide object (128 fields)` in `pnpm bench` the step). The probe `new Function('return 1')` runs once, when the first schema that may
   use generated code is built (`codegen.available()`), never for `{ codegen: false }` or a
   `compiled` codec, so such a program triggers no CSP report; `{ codegen }` forces a
   backend, `{ codegen: true }` throws `ALX_ERR_CODEGEN_UNAVAILABLE` where it cannot be honoured,
   and in automatic mode a `codegen.build` that throws for one schema falls back to closures. Both
   backends must be indistinguishable: `tests/unit/parity.test.js` checks random schemas, values,
   corrupted values and corrupted wires, and every behavioural suite loops over
   `tests/support/backends.js`. `validate` (a boolean, `{ decode }` inside) says whether decode
   checks the wire; encode trusts its values (checking them is metaschema's: `schema.source`), and
   checks only what the wire is built from (shapes, a union's discriminator, depth, the values of a
   list of differences). The codegen codec's source is
   reachable as `codec.source` through `schema[Symbol.for('alexify.protoarray.codec')]` (not
   public API), generated again on each read so a codec does not hold the text. In automatic
   mode the error that made `codegen.build` fall back to closures is kept behind
   `schema[Symbol.for('alexify.protoarray.fallback')]`.
3. **`layouts.js`** wraps the record codec when a collection uses `flat` or `columns` (a `columns`
   field with `delta` is written as differences there); `rows` is the codec of `{ array: Record }`
   itself. `schema.list` is `{ array: schema }` over the slot, so it compiles only the loop. A plan
   that reaches an interned string (`intern`, through slots too) gets the `withTable` root: the
   message's string table lives in the holder `INTERN` of `types.js` for one call, so interned
   slots are ordinary converted scalars to both backends; `Schema` calls isolate a nested root
   call (`isolated`), and a codec without intern is unchanged.

**`resolve(writer, reader)`** (`resolve.js`, the `./resolve` subpath; `register()` installs
`Schema.resolve`) walks the two plans together into a third one, compiled like any plan: a
resolved struct keeps the writer's fields in wire order, each with the reader's `key` (null:
skipped on decode, null on encode) and `isRequired`/`defaultValue`, plus `order` (the reader's key order) and
`extras` (reader fields the writer lacks). Scalar conversions are `bridge` nodes of `types.js`.
Schema boundaries (references, nested layouts, the roots) resolve once per pair; a pair met again
while in progress is a recursion that calls a codec compiled for it, and so is a layout inside a
record. The resolved root prints as its writer (`text`) and keeps the writer's id and
fingerprint; it is built through the module-private `INTERNAL` option of `schema.js`, which the
subpath requires (as it does `SETTINGS`).

**The text builder** (`codegen.js`): with `builder` set, generated code has a `stringify` that
writes the JSON text as it encodes, with encode's checks and errors and the exact text of
`JSON.stringify` of the wire (toJSON with the positional key, `undefined` as `null`). Nested
records are written in place, unions and the root through functions; collections past `THRESHOLD_RECORDS`
records take `JSON.stringify`. `schema.js` sets `builder` for `stringify: 'builder'`, and for
`'auto'` only on records of converted types (`isConverted`), the only shape that wins against the
native path on every engine measured. Parity tests force it on random schemas.

**The binary wire** (`binary.js`, the `./binary` subpath; `register()` installs `toBinary` and
`fromBinary` on `Schema.prototype`): the same plan compiled a second time, into a writer and a
reader of bytes, on first use, kept on the schema under `Symbol.for('alexify.protoarray.binary')`
as `{ write, read, hasNumbers, writer, reader, isBusy }`. The backend follows `schema.backend`:
`binary/generate.js` mirrors `codegen.js` (one `eN(w,o)`/`dN(r)` per struct, an object literal
on decode, a union as a switch, a slot as `H[k].write`/`.read` of the referenced schema's own
entry, registered before it is built so a recursion resolves) and compiles through
`codegen.compile`, the one primitive that turns source text into a function (the platform test's
count of `new Function(` stays two); `binary/closures.js` is the no-eval twin and the reference
`binary.test.js` holds it to on random schemas: same bytes, same errors and paths, with and
without validation, on corrupted values and bytes and every truncation. Decode checks the
structure of the wire on every message whatever `validate` says (the bounds of every read, a
count by the bytes or bits left, a bitmap, a string's length, a presence byte, a union's tag,
the text of a json or bigint slot; a varint is eight bytes at most, since past 2^56 the
arithmetic reaches Infinity and NaN, which no comparison refuses) and the values behind
`validate` (an enum's range, a date, a boolean, a safe integer, the words of a flags mask,
`required`), so no message allocates past its length or throws anything but `DecodeError`; a
message is read whole (`extra` past it), and a `DecodeError` carries `offset`, the reader's
position. Encode trusts values but refuses a string slot without a string, a `bytes` slot
without a `Uint8Array` and an `integer` slot without a safe integer (`type`): the writer
measures the first two, garbage would corrupt its position, and an infinity would never end a
varint (the writer's loops stop after ten bytes regardless). A `null` root is `required`. `inspect`
refuses, before anything is built, what has no binary form (`ALX_ERR_NO_BINARY_FORM`, the place by
its path: `intern`, `delta`/`deltas`, a layout other than `rows`, under a resolved node's
`writer` too); `readsNumbers` walks the plan, the schemas its slots reach and the `writer` nodes
so the reader makes a DataView only when a float64 is read, and only for a message longer than
128 bytes (`COPIED_BYTES` in `binary/wire.js`): a shorter one is copied into a buffer of the reader's
whose view is made once, since making a view costs about as much as reading sixteen doubles
and a small record would pay it on every message. `f64()` stays one `getFloat64`: a branch in
it stops V8 inlining it into generated code and cost a record of 32 numbers a third of its
decode. A plan from `resolve` compiles like
any other: the writer's wire under the reader's keys (a `key: null` field and a `skip` element
read and dropped, absent when written; `order`/`extras` for the object; a union branch with a
`null` node has no case), and where a resolved node's own form is not the wire's, `resolve.js`
puts the writer's node on it as `writer` (a bridge, a dropped value from `bridge.ignore`, a
collection of another optionality): both backends read the wire by `wireOf(node)`, convert
through the node's own `pack`/`unpack`/`checkedUnpack`, and a dropped boolean of a header is
`droppedBit`. A recursion inside a resolved plan (resolve.js's `compiled` entries: slots without
a schema) gets a codec of the resolved schema's own, built from the node `inspect` collected for
the slot, registered before it is built and rebuilt on the fallback to closures; a `SchemaDefinitionError` (a reached schema with no binary
form) never falls back, and a failed build keeps its entry with `error`, thrown again on every
call, since a codec built meanwhile may hold the entry (`fallback` keeps what made generated code
fall back; `source` gives the generated text again). `maxDepth` wraps `write`/`read` of a
recursive schema, and of a resolved plan's inner recursions, in `layouts.guardedBinary`, the
text wire's own counter; a standalone module guards its own (`R.depth`). One Writer and one
Reader per schema, made on its first call of its own (a schema reached through a slot uses the
root's), reset per call, the reader released after it, a writer grown past 1 MiB replaced after
the message (`RETAIN_BYTES`); `isBusy` is saved and restored around a call so a re-entrant call (a
`toJSON` of a json value) takes fresh ones. The wire: a struct
header of presence bits (required fields too) then the booleans' values, in whole bytes; zigzag
LEB128 exact over the safe integers (the sign in the low bit, never forming 2n); enum and tag as
a byte up to 256 values; a string's length doubled with its form in the low bit, UTF-8 up to 21
characters (`3 × 21 × 2 < 128`, one length byte), UTF-16 past them or for a lone surrogate,
read in either form at any length. Under the root schema's `strings: 'utf8'` (`isUtf8` of the
`Writer`) a long string is the shorter of the two forms (`Writer#utf8`, false where UTF-16 is it
or the only one): UTF-8 through the runtime twins' `writeUtf8`, after room for the length its first
character suggests (a byte a character for ASCII, two otherwise) and moved where that was wrong,
the engine's `isWellFormed` telling a lone surrogate; where it has none (Node 18, decided when the
kernel is made) `utf8Size` counts the string first. The option is the writer's alone: no id,
canonical form or text wire changes, `golden-binary.json` keeps the default's bytes and
`golden-binary-utf8.json` the option's. Short UTF-8 that begins with a non-ASCII byte is read by a
loop (`decodeUtf8`) that hands whatever is not well-formed to the runtime's decoder, so malformed
bytes read the same at any length. Both sides need the same schema: nothing is trimmed or
tolerated. The registry envelope and streams stay on the text wire; `resolve` works on both, and
a standalone module written with `binary` carries the binary codec too (below).

**Standalone modules** (`standalone.js`): `errors.js`, `types.js`, `layouts.js` and
`runtime/browser.js` are closed functions (`kernel`) run once, so their source can be embedded.
Every scalar node and helper function of `types.js` carries a `recipe`, the expression that makes
it again; `toSource` runs `codegen.generate` (with the options `codecOptions` gives `build`) and
writes each helper as its recipe and each slot as a lazy reference to another schema of the module.
The `import` runtime embeds each snapshot once and builds its entities together,
`Schema.fromModel(snapshot, { entities: { E: { …options, compiled } } })` (checked against the
canonical form, `backend: 'standalone'`), so references reach the module's own compiled schemas
and nothing is compiled while it loads: the embedded snapshot is cut to the entities the module
reaches (`trimmed`, as `JSON.parse` of its text), an entity built again with other options gets
its members' codecs (`R.compiled`), a rows collection carries its record's codec (`compiled.items`)
and a nested layout's own codec is built only if called (`compileNested`); a collection inside a
record with a layout of its own is written in place (`R.nested`). An import module checks the
runtime it was written against (`R.check(…)` takes 1 to `ABI`). `ABI` moves when something a
module may use is added, and a module writes the least number that has what it uses (`abiOf`: 3
for a schema with `strings: 'utf8'`, `PLAIN_ABI` for the rest), so an older runtime refuses by the
number only what it cannot run; removing something or changing its shape is a new major, since
older modules load on every later runtime (`tests/fixtures/standalone-abi1.js`, written by 2.0.0,
is held to it). The `inline` runtime embeds the
kernels and the `inline` kernel of `standalone.js`, which does Schema's work around a codec.
Neither needs metaschema. With `binary: true` (`--binary`) `toSource` runs
`binary/generate.generate` on each schema's plan (after `binary/inspect.inspect` refused what has
no binary form, a reached entity included) and writes the codec next to the text one: in an
import module as `compiled.binary`, which `binary.js`'s `entryOf` takes instead of building
(`isCompiled` in `schema.js` validates it, `R.compiled` hands it to the members of an entity built
again), with `R.slot`'s `write`/`read` reading the carried codec of the referenced schema; in an
inline module with the embedded wire kernel (`(wire.kernel)(base64)`, the browser runtime twin)
and `hasNumbers`, the inline kernel wrapping `toBinary`/`fromBinary` as `binary.js` does (one
writer and reader, `isBusy` for a re-entrant call; no `finally`, whose throw branch c8 cannot
cover). Without the option nothing of the binary wire is written.

`Schema.encode`/`decode` run the codec inside `boundary()` (`errors.js`): it puts the schema name
on `EncodeError`/`DecodeError`, writes their path and message once from the trail `nest` added
to (`settle`: an error deep in a payload is one error, its path cut to 64 levels), and turns a
stack overflow (told by the engine's message, so another `RangeError` passes through) into
`ALX_ERR_DECODE_STRUCTURE` (detail `depth`) or `ALX_ERR_ENCODE_DEPTH`, the engine's error as the
`cause`. A path segment of a record's key with
a path's punctuation is quoted (`step`), a dictionary's key from the payload always unless it is a
plain name (`member`, cut to 64 characters), the same in both backends. Nothing else may escape
`decode`: `types.js` conversions are total (a value with no wire form of its type passes through
without decode validation), and every check starts with `typeof` so in-process values (a BigInt
mask, a Symbol index) fail like wire values; a sparse mask is a non-negative 31-bit integer and a
union tag is checked in every mode. A converted type checks and converts in one call
(`checkedUnpack` on the wire, `checkedPack` on a value where the two share their work); an
identity type is checked inline. Encode checks shape (`object`/`array`, an array is not a
record; a Map, a Set, a Date by its brand), a union's discriminator (`union`), the values of a
list of differences and a `decimals` number past the safe integers (`type`, the `always` nodes),
with
paths built on error branches like decode's; nothing else: the values are trusted. An enum or
union lookup never turns the value into a property key.

Wire rules (normative in `docs/guide/wire-format.md`, as data in `tests/support/vectors.js`):
one field per position in declaration order; `undefined`, `null` and a missing key travel as
`null`; trailing `null`s are trimmed; `enum` → index (any number of values), `date` → epoch ms,
`bigint` → decimal string, `bytes` → canonical base64, `{ type: 'number', decimals: n }` →
`Math.round(v × 10ⁿ)`, `flags` → bitmask (an array of 31-bit words past 31 names), a union →
`[tag, ...branch fields]`; `json` is never required; a sparse struct is `[mask, ...present]`, one
such segment per 31 fields;
decode assigns every key in schema order and gives `null` (or the default) for what was missing;
extra trailing elements are ignored unless `{ strict: true }`.

By default the wire is validated on decode and the values given to encode are trusted (1.0's
behaviour; metaschema's `check`/`parse` validate values before encode). Errors are
`EncodeError`/`DecodeError` with a path like `orders[1].sku`. Paths are built only on error
branches: generated code embeds static keys and loop indices in the throw, nested calls re-throw
through `nest()` which prepends the key. `{ validate: false }` skips type checks but never the
`Array.isArray` structure checks.

## Platform

protoarray is pure JavaScript: **nothing under `src/` may require a Node builtin** except
`src/runtime/node.js` (`tests/unit/platform.test.js` enforces this), so the same code runs in
Node.js and browsers. `browser.js` is mapped in through the `package.json` `browser` field
(`./index.js → ./browser.js`) and the `browser` condition in `exports`; the same field maps the
runtime twin `src/runtime/node.js` (`Buffer`) to `src/runtime/browser.js` (`toBase64`/`fromBase64`
where the platform has them, `btoa`/`atob` looked up on use), as in `@alexify/metaschema`. Both
halves decode only canonical base64 (the text must encode back to itself), and the platform test
checks they agree with and without the native methods. `pnpm size` bundles `browser.js` with
`platform: 'browser'`, so a leaked builtin fails CI.

The subpaths follow the same rule: `stream.js` uses only the globals `TextDecoder`,
`TransformStream` and `ReadableStream` (all in Node.js 18), `binary/wire.js` is a closed kernel
over the runtime twin (whose Node half reaches Buffer's `utf8Slice`, `utf8Write`, `ucs2Write`
and `ucs2Slice` through `.call` on a plain Uint8Array, `utf8Write` decided apart from the rest,
and whose browser half uses `TextDecoder`, `TextEncoder` and loops, a lone surrogate kept), `standalone.js` requires the browser
half of the base64 twin directly for its kernel, and only `bin/` (outside `src/`) uses Node
builtins. A kernel must stay closed: nothing but its parameters and standard globals, since its
source runs on its own in an inline module (`standalone.test.js` and `bundle.test.js` run such
modules in a `vm` realm without code generation, minified too).

Code generation lives in `src/codegen.js` only (the platform test greps for `Function(` and
`eval(`), behind two targeted `// oxlint-disable-next-line no-new-func` comments. Generated code
receives everything through parameters (`H`, `F`, `N`): a minifier renames module identifiers,
and `tests/unit/bundle.test.js` runs both backends through minified bundles to prove it. Schema
keys only ever reach generated source as `JSON.stringify(key)`; `__proto__` is rejected at parse
time.

## Conventions (oxlint/oxfmt + review)

The style is `js-conventions` of alexiskills, its Library profile (CommonJS, hand-written
`.d.ts`, `node:test` with c8, no runtime dependency). This section is what protoarray adds to it
or does otherwise, and it wins.

- Formatting: 2 spaces, single quotes, semicolons, trailing commas, **100 columns**, LF
  (`.oxfmtrc.json`, `.editorconfig`). Lint: `.oxlintrc.json`, the reference of alexiskills 1.1
  (`node-tooling-testing`) on the explicit rule list of the sibling libraries:
  - the `correctness` and `suspicious` categories as errors; `no-console` everywhere but
    `scripts/`, `bench/` and `bin/`;
  - everywhere: `func-style: expression`, `no-nested-ternary`, `max-depth` 4, and `eqeqeq`
    `always` with `null` included (`===` and `!==` only); `no-void` is off, for
    `return void fn()`;
  - in `src/`: every array iteration method (`map`, `filter`, `some`, `every`, `find`,
    `findIndex`, `findLast`, `findLastIndex`, `reduce`, `reduceRight`, `flatMap`, `forEach`)
    through `no-restricted-properties`, the unicorn plugin (`no-array-for-each`,
    `no-array-reduce`, `no-useless-spread`, `prefer-set-has`, and its `suspicious` rules,
    `consistent-function-scoping`, `no-new-array` and `no-array-sort` among them) and
    `max-lines-per-function` 80 as a warning, and `id-length` (2 at least, `i`, `j`, `k`, `x`,
    `y`, `a`, `b` and `_` excepted, properties not checked). `map` is also the string table
    of `INTERN` (`types.js`), so the property is allowed on it (`allowObjects`);
  - `--report-unused-disable-directives-severity=error`: a suppression that suppresses nothing
    fails the lint.

  Suppress a rule only for an intentional construct, with a targeted
  `// oxlint-disable-next-line <rule>` and the why on the line above.
- Code style, on top of `js-conventions`:
  - `Object.create(null)` for dictionaries and tables keyed by the payload;
  - per-call code uses index loops over arrays and allocates nothing it can make at build time;
  - a `let` starts with a value of its kind (`null` for a reference, `''`, `0`, `false`), or is
    a `const` bound once; "null or undefined" is `x === undefined || x === null` on a local
    name (esbuild folds it back into `x == null`, so the bundle does not grow; on `a[i]` it does
    not fold, so the element goes into a local first), one comparison where the kind is known;
  - private class members with `#`.
- Where protoarray keeps a way of its own, on purpose:
  - **The closed kernels** (`errors.js`, `types.js`, `layouts.js`, `runtime/browser.js`,
    `binary/wire.js`, the `inline` kernel of `standalone.js`) are one function each, whose source
    a standalone module embeds, comments and disable directives included. Their helpers stay
    inside them, so `unicorn/consistent-function-scoping` is off for those five files, and so is
    `unicorn/no-new-array` (each `new Array(n)` there cites its benchmark in a comment, below),
    rather than a directive inside the kernel; in `standalone.js`, which holds other code too,
    the inline kernel's one helper that captures nothing is a method of the object it returns
    (`slot`). Each kernel disables `max-lines-per-function` on the line above it, outside its
    source.
  - **The builders** (`generate` of `codegen.js` and of `binary/generate.js`, `build` of
    `closures.js` and of `binary/closures.js`) are one closure over the build's state (the
    options, the names `uniqueName` gives, the helper table `H`), so they disable
    `max-lines-per-function` on their line; the functions inside them stay under 80 lines. So
    do the walks whose helpers call one another and share their state: `readSnapshot` of
    `snapshot.js` (the context, the places marked so far), `resolvePlan` of `resolve.js` (the
    pairs, the codecs), `comparePlans` of `evolve.js` (the problems, the pairs), and `scanner` of
    `stream.js` (`closing` and `push` share the scanner's state).
  - **`register()` changes `Schema` after the modules load**, where js-conventions sets a
    prototype up once at load and node-modules-packages forbids patching a module's exports: the
    six subpaths' `register()` define their methods on `Schema.prototype` (or `Schema.resolve`
    and `Schema.compatible`) through `registrar`. The maintainer keeps it as it is for now
    (2026-11-27): it is opt-in, once per process and before any hot path, and the free functions
    stay the API; how to remove it is decided later.
  - **What a standalone module of 2.x hands the runtime keeps its name.** An `import` module
    calls `R.nested({ layout, record, interned, validate: { decode }, codec })`, whose layouts
    kernel reads a scalar node's `delta` and the `decode` of `validate`; its generated code
    reads the Reader's and the Writer's `pos`, `end`, `bytes` and calls their methods by name.
    So a scalar node's `delta`, `validate.decode` and the `interned` of that spec keep their
    names where every other boolean of a plan is `is…`/`has…` (`isRequired`, `isSparse`,
    `isItemRequired`, `isValueRequired`, `isNullable`, `isEncodeChecked`, `isInterned`,
    `isSkipped`, a field's `defaultValue`): renaming them is an `ABI` bump.
  - **A constant that holds functions follows them**: `VALID` of `schema.js`, `HASHES` of
    `plan.js`, `COMMANDS` of `bin/`, every `register = registrar(…)`; every other constant
    comes before the functions of its module.
  - **The generated code is text, not source.** The template strings `codegen.js` and
    `binary/generate.js` write keep `==null`, `new Array(n)` and whatever is fastest there; the
    rules apply to the generators' own JavaScript. A change of the generators must leave the
    text byte-identical unless it means to change it: dump `codec.source` of the vectors and
    random schemas before and after.
  - **The template spread of a decoded object** (`{ ...template }` in the closures backend and in
    `flags`) is measured: `pnpm bench:sweep` (the cost per field against keyed stores) and the
    `wide object (128 fields)` and `wide flags (70 names)` rows of `pnpm bench`; `literal` of
    `types.js` builds the template with `Object.fromEntries`, which keeps fast properties.
  - **The binary reader** keeps `f64()` one `getFloat64` (a branch stopped V8 inlining it) and
    copies a message of up to `COPIED_BYTES` bytes into a buffer of its own (a view costs about sixteen
    reads), measured by the `fromBinary` rows of `pnpm bench` and the spike of
    `bench/results/binary.json`.
  - **`new Array(n)` filled by index** stays where a codec knows the length before it fills an
    array and the benchmark says so, each with a comment citing its numbers (and a targeted
    `unicorn/no-new-array` disable outside the kernels): the list, tuple and record encoders and
    the tuple decoder of the closures backend, the list and tuple readers of the binary closures,
    the records, columns and sums of `layouts.js`, the lists of differences of `types.js`, the
    words of a flags mask (`binary/wire.js`, measured by `wide flags (70 names): fromBinary
    (codegen)` of `pnpm bench`) and the UTF-16 units of the browser twin. `bench/arrays.js` measures each one in a process of its
    own; run in turns against a copy of the tree that builds the same arrays with `push`
    (`--root`), it gave the numbers of the comments (2026-11-25, Node.js 24.14): `push` was 3%
    to 57% slower there (a list of tuples encoded at 1.26M ops/sec against 2.89M). Where it was
    not, the array is built with `push`: the list decoder of the text closures, whose items
    cost more than the array. `flat` builds its one array with
    `push` (the rows have different lengths), which beat the old `push(...row)` by about 23%.
  - **`String.fromCharCode.apply(null, chunk)`** of the browser twin spreads data into arguments
    on purpose, in chunks of `CHUNK_CHARS` (0x8000) characters, below every engine's limit.
  - **`String(value)`** stays where the value may be a symbol: the bigint writer of the binary
    closures (a symbol in a bigint slot is written as `Symbol(x)`, as the generated
    `String(${x})` writes it; a template literal would throw in one backend only), and what a
    module throws in `bin/` (`String(error)`).
  - **`delete`** stays on data whose missing key means something: `trimmed` of `standalone.js`
    drops `root` from a copy of a snapshot when the module does not reach the root entity (a
    snapshot without `root` is a Model's). A plan node is a record: `binary/inspect.js` copies
    one with `slot: undefined` instead of deleting the key.
  - **Node 18 is the floor** (`engines` `>=18.0.0`), so `toSorted`, `toReversed` and `with` are
    not used: a fresh array is sorted in a statement of its own, which `no-array-sort` accepts.
  - **CI starts at 18.12.0, not at the floor.** pnpm 10 does not run on 18.0.0, so the matrix
    starts at the lowest version it runs on and this file records the gap, as alexiskills
    1.1.1 asks; the maintainer kept `engines` at `>=18.0.0` (2026-11-25). The matrix runs
    `'18.12.0'`, then `18` (the newest 18.x), 20, 22, 24 and 26. The gap is 18.0.0 to 18.11.x:
    every 18.x has the same V8 (10.2), so the language is the same, but an API that Node added
    between 18.1 and 18.12 and that `src/` came to use would break those versions with no test
    to say so, and so would a bug of their own. `src/` uses only what
    18.0 has (`Buffer`'s string methods, the globals `TextDecoder`, `TransformStream` and
    `ReadableStream`); keep it so, and check a new Node API against its "Added in" line. The
    tests keep to 18.12 too: `tests/unit/error-codes.test.js` walks `src/` by hand, since
    `readdirSync` takes `recursive` only from 18.17, and no test uses `mock` (18.13).
- Built-ins with the `node:` prefix; relative requires always end in `.js`.
- Self-descriptive code; comments explain *why*, not what.
- Conventional Commits (`feat(scope):`, `fix:`, `docs:`, `chore:`, `ci:`, `test:`, `refactor!:`).
- Bundle budget: every entry of the `exports` map has one in `scripts/size-budgets.json`, in KB
  of min+gzip (the root for Node.js and for browsers, a subpath with the core it requires), and
  `pnpm size` fails an entry over its budget or without one (CI runs it). Size does not limit
  features: when a change needs more, raise that budget to the next whole KB above the measured
  size, in the same commit. Measure after any change to `src/`. The core's is 25 KB since
  2026-11-27: the names of alexiskills 1.2 (booleans with `is`/`has`, words for letters, units
  in constants) took the Node.js entry from 24,469 to 24,687 bytes, the browser one from
  24,271 to 24,509. The gate was 23 KB until
  2026-11-25, when the conventions of alexiskills 1.1 took the Node entry from 23285 to 24136
  bytes and the browser one from 23080 to 23937 (23.6 KB, 23.4 KB): about 850 bytes, nearly all
  of them the loops in one pass that replaced about 100 array iteration methods, for no change
  of speed (`pnpm bench` against 2.1.0, three runs in turns, moved its 146 rows by −0.4% at the
  median, within the noise of its reference rows). The maintainer accepted the 24 KB gate for
  that.

### Error codes

Every error protoarray throws is its own class with a string `code`: `SchemaDefinitionError`,
`EncodeError` and `DecodeError` extend `TypeError` (so `instanceof TypeError` holds, as in 1.x),
and every code is in a union of `index.d.ts` (`SchemaErrorCode`, `EncodeErrorCode`,
`DecodeErrorCode`) and in a table of `docs/guide/errors.md`, the CLI's too
(`tests/unit/error-codes.test.js` holds the three together). Since 3.0 every code is
`ALX_ERR_*`, as alexiskills asks (2.x had `ERR_*` and lowercase words; the migration guide maps
them):

- `SchemaDefinitionError`: `ALX_ERR_` and the name (`ALX_ERR_INVALID_SNAPSHOT`). Seven
  (`ALX_ERR_INVALID_SNAPSHOT`, `ALX_ERR_INVALID_DEFINITION`, `ALX_ERR_UNKNOWN_TYPE`,
  `ALX_ERR_INVALID_ENUM`, `ALX_ERR_INVALID_UNION`, `ALX_ERR_RESERVED_KEY`,
  `ALX_ERR_INVALID_OPTIONS`) are metaschema 4.0's names too, so a definition error reads the same
  from either library (`docs/guide/errors.md` tells the two classes apart by `name`).
  `ALX_ERR_INVALID_OPTIONS` stays protoarray's code of a wrong option of a call, where metaschema
  4.0 throws a `SchemaUsageError` `ALX_ERR_INVALID_OPTION`.
- `EncodeError`: `ALX_ERR_ENCODE_` and the kind, `DecodeError`: `ALX_ERR_DECODE_` and the kind
  (`ALX_ERR_ENCODE_OBJECT`, `ALX_ERR_DECODE_STRUCTURE`); the CLI: `ALX_ERR_USAGE`,
  `ALX_ERR_REFUSED`.

**Kinds and codes.** The codecs throw by a *kind*, a short word: the first argument of `fail`/`F`,
`refuse`/`E` and of `decodeError`/`encodeError` (`errors.js`), and a type node's `code`
(`types.js`). Generated code spells the kind, so its text did not change in 3.0, and an `import`
module written by 2.x passes the same words to the runtime (ABI 1 still loads). `ENCODE` and
`DECODE` of `errors.js` give each kind its code; a kind a `structure` error carries a detail of
(`array`, `mask`, `depth`, `envelope`, …) names what is wrong in the message, and is no code.

**The classes take `Error`'s `(message, options = {})`** (alexiskills 1.2): `options` holds the
code, the cause and the fields of the class (`schema`, `field`; `path`, `schema`; `path`,
`schema`, `id`) and goes to `super` whole, so `cause` is set only when given; a code left out is
`ALX_ERR_INVALID_DEFINITION`, `ALX_ERR_ENCODE_TYPE`, `ALX_ERR_DECODE_TYPE`. protoarray itself
builds a codec's error with `decodeError(kind, path, detail, options)` and `encodeError(…)`, which
write the message from the kind (`Field "x" is required`), and a definition error with
`new SchemaDefinitionError(text, { code, schema, field, cause })`. `settle` writes the longer path
into a message only where the message begins with the subject of the old one (`Value`,
`Field "…"`): a message of the caller's own stays. The errors made where a schema's name is known
take it as `schema` in `options`; `boundary` sets it on an error that comes up from inside. The
CLI's `UsageError` and `RefusedError` set their codes with a class field and keep `Error`'s
constructor.

A new code takes the prefix from the start. protoarray never logs: it has no logger and prints
nothing outside `bin/`.

## Skills

The skills are [alexiskills](https://alexiskills.vercel.app), `@alexify/metaskills` 1.2, a
devDependency: the skills of the Alexis libraries, forked from
[metarhia/metaskills](https://github.com/metarhia/metaskills). All 37 of them are linked.
`.claude/skills` is one symlink to `node_modules/@alexify/metaskills/skills`, made by the
`prepare` script (`alexiskills claude`) on every `pnpm install`, a worktree's included, and left
out by `.gitignore`; a skill a `pnpm update` brings appears without a relink. Until 2026-11-25
the directory held seven skills of metarhia/metaskills 1.0.5, `js-conventions` and `npm-publish`
adapted to this repository; what they said of protoarray alone is in this file now.

- **The skills are not edited here.** A change to one goes to `Alexis-Technologies/metaskills`
  and comes back with a release of the package. A skill of this repository's own beside them
  would turn the symlink into a directory of links (the pack mode of the CLI, with a block of its
  own in `.gitignore`), and one named like a skill of the package hides that skill.
- **`js-conventions` and `npm-publish` are the Alexis ones, for every library.** What protoarray
  does differently or adds is here: "Conventions" for the style, "Release process" for the
  release.
- `npm-publish` runs only as `/npm-publish`; the agent does not call it on its own
  (`disable-model-invocation: true`).

**This file wins** if a skill and this file ever disagree.

## Testing notes

- Runner: Node's built-in `node:test` with `describe`/`it` and `node:assert/strict` (`equal`,
  `deepEqual`: strict). `describe` names the area, with the backend in a loop over `BACKENDS`
  (`` describe(`Codec (${backend})`) ``), so `--test-name-pattern="Codec"` still picks an area;
  every `it` title starts with `should`. No flat `test()` calls (2026-11-25: the 302 of them were
  rewritten, and the 566 tests counted the same before and after).
- Behavioural suites loop over `BACKENDS` from `tests/support/backends.js` so codegen and closures
  are tested with the same cases; `normalize` from the same file turns Dates, BigInts,
  `Uint8Array`s, Sets and Maps into comparable objects and keeps a `__proto__` key an own one.
  Suites build schemas through `tests/support/schema.js`: `define(definition, options)` and
  `named(name, definition, options)` inject metaschema (a devDependency), `model(entities,
  options, types)` builds a metaschema Model's entities for references by name.
  `tests/support/vectors.js` is the wire format as data (metaschema definitions and the options
  of the wire) and the source of the docs examples; add a vector when the format gains a rule.
- `tests/fixtures/golden-1x.json` holds what protoarray 1.x computed from its own DSL before 2.0
  removed it: the canonical form of every vector, and the canonical form, id and `stringify` text
  of 120 random schemas. `snapshot.test.js` holds 2.0 to it: the wire contract does not move.
  Do not regenerate it.
- `tests/unit/parity.test.js` generates random definitions and values (`tests/support/generate.js`,
  seeded: unions, bytes, flags past 31 names, sets, maps, dictionaries, tuples of records, delta
  and interned places, and every fifth schema 32–70 fields wide for sparse segments; a shape is
  drawn with `delta`/`intern` on its fields and `translate.js` turns it into the metaschema
  definition and the options by path) and asserts
  the two backends agree on wires, decoded objects, key order and errors, on corrupted values
  (encode) and corrupted wires (decode), with the builder forced too. A second test resolves each
  schema against a mutated reader (renamed through `aliases`, dropped, shuffled, extended) and
  checks the backends agree and every reader field holds the writer's value. A failure prints the
  seed.
- `standalone.test.js` runs generated modules (both runtimes) in a `vm` context created with
  `codeGeneration: { strings: false }`, the package bundled into it, and compares them with the
  schemas on the vectors and random definitions; it also runs the `inline` kernel in process,
  since c8 attributes code run from embedded source to the `vm` script, not to `src/`. Modules
  written with `binary` are held to `toBinary`/`fromBinary` of the schemas the same way (bytes,
  values, errors on cut and flipped messages), the random definitions without their `delta`/
  `intern` options, which have no binary form; `inlineOf(schema, true)` builds the inline
  kernel's binary codec in process, its slots reaching inline copies through a cache.
  `cli.test.js` runs `bin/protoarray.js` on `tests/fixtures/` (modules of metaschema schemas);
  generated files go to the gitignored `tests/.generated/`. `stream.test.js` splits payloads at
  every byte and character for the scanner.
- `tests/unit/backend.test.js` stubs `globalThis.Function` before the first schema is built,
  which is the only way to reach the probe's fallback branch, and counts that nothing probes
  before a schema may use generated code; each test file is its own process.
  `schema.test.js` stubs `codegen.build` through the module object for the per-schema fallback,
  and `errors.test.js` stubs `codec.decode` through the codec symbol to reach the boundary's
  foreign-error and `InternalError` (SpiderMonkey stack overflow) branches.
- `schema.test.js` has the hostile-keys suite (quotes, backslashes, U+2028/2029, `${`, lone
  surrogates, `constructor`): the only test of the codegen escaping invariant. Build such strings
  with `String.fromCharCode` there: oxfmt unescapes ` ` in literals and oxlint then rejects
  the raw line separator.
- `pnpm test` passes the glob unquoted (`tests/unit/*.test.js`) so the shell expands it on Node
  18/20; Node ≥ 22 expands it itself, which is why CI runs Windows only from 22 on.
- `tests/unit/binary.test.js` is the binary wire's suite: the vectors and the random schemas on
  both backends (identical bytes; corrupted values, corrupted bytes and every truncation give the
  same outcome; validation on and off), a resolved schema against the mutated readers of
  `tests/support/mutate.js` (shared with `parity.test.js`) with the text wire's round trip as the
  oracle, and the constructs `resolve` makes, by hand (every bridge, dropped values, collections
  of another optionality, tuples, unions, roots, inner recursions), the wire kernel over both
  runtime twins, the refusals by path, the register and the codegen fallback (`codegen.compile`
  stubbed through the module object, a resolved plan's inner codecs falling back with it). A
  count read from the wire is bounded by the bytes (or bits) left in every mode, and a varint by
  eight bytes: without them a corrupted count overflowed `(c + 7) >> 3` and looped for minutes,
  a 150-byte varint read as NaN and passed every comparison, and garbage in a string, bytes or
  integer slot made the writer's position NaN (or its loop endless, on an infinity) and doubled
  its buffer until the process was killed, which is why encode checks those three slots.
  `tests/fixtures/golden-binary.json` holds the bytes of the vectors and of
  `tests/support/binary-cases.js` on both backends, `golden-binary-utf8.json` those of the cases
  and of `STRING_CASES` under `strings: 'utf8'`: do not regenerate either, a change to the bytes
  is a new major with a new fixture. `BACKENDS` holds pairs: destructure them, or the suite runs
  on closures twice (the suite of `strings` did until 3.1 was reviewed).
- `tests/unit/bundle.test.js` builds `browser.js` and `index.js` with esbuild in memory (minified
  and not) and round-trips a schema through both backends, comparing as JSON because the browser
  bundle runs in another realm. That realm is a `vm` context, which has no `btoa`/`atob` unless
  the test passes them in; one test loads the bundle without them, deleting the realm's native
  `Uint8Array` base64 too, so the `btoa`/`atob` branch stays the one under test on a Node that
  ships the native methods. It runs in `pnpm test` on every matrix leg.
- `platform.test.js` checks the runtime twins: same keys, the same base64 (and the same `null` for
  non-canonical text) from both, the browser one as the platform is, without `Uint8Array`'s
  native base64 (`withoutNativeBase64` of `tests/support/base64.js`: Node.js 26 has it, the
  versions before do not) and with a stand-in for it.
- `tests/unit/scripts.test.js` runs `scripts/size.js` with budgets it always meets, ones it never
  can and one without an entry, and the repository's own; and `scripts/check-pack.js` on packing
  lists (`--list`) that ship too much or too little.
- No test reads the clock: a count of the binary wire is shown bounded by the `offset` it is
  refused at, and the three tests of linear time (`resolve` of a long enum, `compatible` of a
  wide enum and of lists losing half their names) run under the runner's `timeout`
  (`it(title, { timeout }, bounded(fn))`, Node.js 18.7), at sizes a quadratic walk takes
  minutes on. The timeout races only an async test and fires only once the event loop turns:
  a synchronous test past it passes, on every Node.js from 18.12 to 26. `bounded` of
  `tests/support/bounded.js` runs the work, then waits for a timer, which fires after the
  timeout's own whenever the work outlasted it. A test of linear time goes through it.
- `tests/consumer/` (`pnpm run test:consumer`) imports the package and its six subpaths by name
  under `nodenext`, as an ES module and as CommonJS: tsd and `check:dts` read the d.ts files by
  path and never the `exports` map. There is no `@types/node`, so its tsconfig has `types: []`.
- `tests/unit/error-codes.test.js` reads the codes `src/` throws (the `ALX_ERR_*` strings of
  definition errors, the codes `ENCODE` and `DECODE` give the kinds) and the CLI's, and holds
  them to the unions of `index.d.ts` and the tables of `docs/guide/errors.md`: a new code fails
  it until it is declared and documented. It also holds the kinds `src/` throws (the first
  argument of `fail`/`F`/`refuse`/`E`/`decodeError`/`encodeError`, the type nodes' `code`) to the
  keys of `ENCODE` and `DECODE`, both ways. It reads every file with LF: the Windows legs of CI
  check out with CRLF (`core.autocrlf`), and a test that finds a heading by its line has to
  read it the same on both.
- New behavior needs a test that fails without the change. Coverage is 100% and there are no
  `c8 ignore` comments in `src/`: an unreachable branch is removed, not ignored.

## Documentation site

VitePress in `docs/`, deployed to Vercel (`vercel.json`) at `protoarray.vercel.app`. It is not
published to npm, and lint/format do not cover it.

- Only `docs/index.md` has frontmatter; links between pages are absolute and extensionless.
- `ignoreDeadLinks` is off, so `pnpm docs:build` failing on a dead link is a feature.
- The nav version label is read from `package.json`.
- The brand is a cyan "brackets" mark (`#0891B2`, `#22D3EE` on dark; a placeholder until a final
  logo): `docs/public/logo-mark*.svg`, `favicon.svg` (follows `prefers-color-scheme`),
  `favicon.png` and `logo.png` (the 1200×630 og:image, rendered from SVG with `rsvg-convert`).
- When behavior changes, update README and the matching docs page together. Keep example outputs in
  the docs true to the code: the examples come from `tests/support/vectors.js`. Examples define
  schemas in metaschema (`import { Schema as Definition } from '@alexify/metaschema'`).
- The benchmark tables in README and `docs/guide/benchmarks.md` sit between
  `<!-- bench:<name>:start -->` markers (`compare`, `coldstart`, `size`, `releases`, `engine`;
  `binary` in the docs only; `sweep` in `docs/guide/runtimes.md`) and are generated by
  `pnpm bench:report` from `bench/results/*.json` and `bench/baseline.json`,
  with the SVG charts in `docs/public/benchmarks/` that the README embeds; do not edit them by
  hand. The docs render the same models (`bench/report/model.mjs`) interactively through the
  `Bench*.vue` components, so a chart and its table cannot disagree. Every adapter of the
  comparison declares `name`, `variant`, `package` and `family` and requires its library lazily
  (`load`), so the cold start measures only the library.
- The feature matrix in README and `docs/guide/comparison.md` sits between
  `<!-- comparison:start -->` markers and is generated by `pnpm docs:comparison` from
  `docs/comparison.json`: every cell was checked against the source of the published package
  (October 2026); edit the data, not the table.
- Diagrams are ```mermaid blocks (`vitepress-plugin-mermaid`). The plugin and the config ask Vite
  to pre-bundle mermaid's CommonJS dependencies, which must then resolve from the root: pnpm does
  not hoist them, so `@braintree/sanitize-url`, `cytoscape`, `cytoscape-cose-bilkent`, `dayjs`,
  `debug` and `fastdom` are devDependencies. A missing one breaks only `docs:dev` (a blank page,
  "does not provide an export named …"), not `docs:build`, so check the dev server too.

## Release process

Manual, as in the sibling repositories. The `npm-publish` skill of alexiskills walks through it
step by step; it runs only as `/npm-publish` (its frontmatter has `disable-model-invocation:
true`), and this section wins where the two differ:

1. Bump `version` in `package.json` and `VERSION` in `src/version.js` (a test holds them together).
2. Turn `## [Unreleased]` in CHANGELOG.md into `## [X.Y.Z] - YYYY-MM-DD` and add its link
   reference.
3. Commit as `chore(release): X.Y.Z`, merge into `main`, then tag `vX.Y.Z` on it.
4. Run `pnpm publish` from it (gated by `prepublishOnly`; `publishConfig.access` is public), never
   `npm publish` or a script around it.

What protoarray adds to the steps of the skill:

- **Gates (its step 1).** `prepublishOnly` (`check:pack` and `test:consumer` among them), then
  the two gates CI runs and `prepublishOnly` does not: `pnpm size` and `pnpm docs:build`. `pnpm outdated` and `pnpm audit` are
  about the devDependencies only: the package has no runtime dependency.
- **Version (step 2).** `VERSION` in `src/version.js` changes with `package.json`
  (`tests/unit/platform.test.js` holds the two together; it is what a baseline's `generator`
  names).
- **CHANGELOG (step 3).** A major release has `Upgrading from X.Y`, and its docs twin
  `docs/guide/migrating-from-<major>.md`; the two change together.
- **Typings (step 4).** `index.d.ts` and the d.ts of the six code subpaths pass `check:dts` and
  `test:types`, and `tests/unit/export-parity.test.js` holds the runtime exports of `index.js`,
  `browser.js` and the six subpaths to the declared ones, and every subpath to `exports` and
  `files`. The methods a `register()` installs are declared by module augmentation in the
  subpath's d.ts. Every error code is in its union and in `docs/guide/errors.md`
  (`tests/unit/error-codes.test.js`).
- **Docs (step 5).**
  - **SECURITY.md:** the supported versions on a major release, and the threat model whenever a
    release changes what `encode`, `decode`, the stream parsers, the registry or a generated
    module guarantee (what is checked by default, which errors can escape, what a message may
    quote, what is bounded).
  - **CONTRIBUTING.md:** the commands and gates it quotes (`pnpm size`, `pnpm run check:pack`, the
    coverage thresholds) match `package.json` and `.github/workflows/ci.yml`.
  - **`docs/public/llms.txt`:** the key facts (exports, Node.js version, size).
  - **Benchmarks:** when `src/` changed, `pnpm bench --compare` against `bench/baseline.json` (a
    change inside the spread is noise; more than ±10% needs an explanation or a fix). Then, after
    the version bump (the tables label protoarray's rows with `package.json`'s version) and on
    an otherwise idle machine: `pnpm bench --save`, `pnpm bench:compare --save`,
    `pnpm size:compare --save`, `pnpm bench:releases` (the tree being released) and
    `pnpm bench:report`, so the charts in `docs/public/benchmarks/` and the tables of README and
    `docs/guide/benchmarks.md` describe the code being released. Check the prose around them (×N
    claims, on the home page `docs/index.md` too) against the regenerated numbers.
  - **Feature matrix:** when a feature changes a row, edit `docs/comparison.json` and run
    `pnpm docs:comparison`.
- **Package (step 6).** `exports` lists `types` first for `.` and every subpath; the `browser`
  map covers the root entry and `src/runtime/node.js`; `bin/protoarray.js` is executable and
  starts with a shebang; there is no `dependencies` key and no `.npmignore` (the `files`
  allowlist decides), so `pnpm pack --dry-run` ships `src/`, `bin/`, the root shims and their
  d.ts, never `.claude`, tests, docs, bench or scripts. The report gives the file count and the
  rows of `pnpm size`. The smoke test of the tarball reaches the root and the six code subpaths
  by `require` and by named `import`, and `npx protoarray --version` answers the new version.
