# Migrating from 2.x

protoarray 3.0 changes how its errors look and nothing else. Every error code starts with
`ALX_ERR_`, as the codes of every Alexis library do (metaschema 4.0's among them), and the three
error classes take `Error`'s `(message, options = {})`. A program that only catches errors and
reads `name`, `message`, `path` or `schema` keeps working; one that compares `error.code` or
builds an error of protoarray's changes where it does.

## What does not change

The wire, text and binary, the canonical form and the ids: a 3.0 peer and a 2.x peer talk to each
other while they upgrade, and a registry keyed by ids keeps its keys. The options, the subpaths
and the command line take what they took. The messages are the same text (but for the `$` of an
enum value, below), and the errors carry the same fields: `path`, `schema`, `field`, `cause`, `id`
and `offset`. A `DecodeError` now has `id` and `offset` on every instance, `undefined` where 2.x
left them out: `'id' in error` and `Object.hasOwn(error, 'offset')` are always true, so test the
value (`error.id !== undefined`).

A standalone module written by 2.x with the `import` runtime still loads: it runs on the
installed package, so its schemas throw the 3.0 codes. One written with the `inline` runtime
carries its own runtime and throws the codes of the version that wrote it until it is written
again (`protoarray compile`).

## Error codes

Search for `'ERR_` and for the places that compare `error.code` with a lowercase word. A
`SchemaDefinitionError`'s code takes the prefix; an `EncodeError`'s and a `DecodeError`'s name the
side as well, since the two share words (`type`, `union`, `required`).

| 2.x | 3.0 |
| --- | --- |
| `ERR_INVALID_SNAPSHOT` | `ALX_ERR_INVALID_SNAPSHOT` |
| `ERR_INVALID_DEFINITION` | `ALX_ERR_INVALID_DEFINITION` |
| `ERR_UNKNOWN_TYPE` | `ALX_ERR_UNKNOWN_TYPE` |
| `ERR_INVALID_ENUM` | `ALX_ERR_INVALID_ENUM` |
| `ERR_INVALID_FLAGS` | `ALX_ERR_INVALID_FLAGS` |
| `ERR_INVALID_UNION` | `ALX_ERR_INVALID_UNION` |
| `ERR_UNKNOWN_REFERENCE` | `ALX_ERR_UNKNOWN_REFERENCE` |
| `ERR_RESERVED_KEY` | `ALX_ERR_RESERVED_KEY` |
| `ERR_INTEGER_KEY` | `ALX_ERR_INTEGER_KEY` |
| `ERR_INVALID_OPTIONS` | `ALX_ERR_INVALID_OPTIONS` |
| `ERR_CODEGEN_UNAVAILABLE` | `ALX_ERR_CODEGEN_UNAVAILABLE` |
| `ERR_COMPILED_MISMATCH` | `ALX_ERR_COMPILED_MISMATCH` |
| `ERR_SCHEMA_EXPECTED` | `ALX_ERR_SCHEMA_EXPECTED` |
| `ERR_INCOMPATIBLE` | `ALX_ERR_INCOMPATIBLE` |
| `ERR_ID_COLLISION` | `ALX_ERR_ID_COLLISION` |
| `ERR_UNKNOWN_SCHEMA` | `ALX_ERR_UNKNOWN_SCHEMA` |
| `ERR_NO_BINARY_FORM` | `ALX_ERR_NO_BINARY_FORM` |
| `EncodeError` `object`, `array`, `set`, `map` | `ALX_ERR_ENCODE_OBJECT`, `ALX_ERR_ENCODE_ARRAY`, `ALX_ERR_ENCODE_SET`, `ALX_ERR_ENCODE_MAP` |
| `EncodeError` `iterable`, `depth` | `ALX_ERR_ENCODE_ITERABLE`, `ALX_ERR_ENCODE_DEPTH` |
| `EncodeError` `type`, `union`, `required` | `ALX_ERR_ENCODE_TYPE`, `ALX_ERR_ENCODE_UNION`, `ALX_ERR_ENCODE_REQUIRED` |
| `DecodeError` `structure`, `required`, `type` | `ALX_ERR_DECODE_STRUCTURE`, `ALX_ERR_DECODE_REQUIRED`, `ALX_ERR_DECODE_TYPE` |
| `DecodeError` `enum`, `union`, `extra` | `ALX_ERR_DECODE_ENUM`, `ALX_ERR_DECODE_UNION`, `ALX_ERR_DECODE_EXTRA` |
| `DecodeError` `json`, `schema` | `ALX_ERR_DECODE_JSON`, `ALX_ERR_DECODE_SCHEMA` |
| `ERR_USAGE`, `ERR_REFUSED` (the command line) | `ALX_ERR_USAGE`, `ALX_ERR_REFUSED` |

```js
// 2.x
if (error instanceof DecodeError && error.code === 'required') reply(400);
// 3.0
if (error instanceof DecodeError && error.code === 'ALX_ERR_DECODE_REQUIRED') reply(400);
```

The TypeScript unions (`SchemaErrorCode`, `EncodeErrorCode`, `DecodeErrorCode`) hold the new
names, so a comparison with an old one no longer compiles. The command line writes the new codes
in the `error.code` of `--json` and in its messages; its exit codes are the same. A module that
throws an error without a code of its own (a `SyntaxError`, a `TypeError`, a thrown string) is
`ALX_ERR_MODULE` with the error's `name` beside it, where 2.x wrote the name, or the thrown
value, as the code.

A definition metaschema refuses throws metaschema's own `SchemaDefinitionError`, with the codes of
the metaschema installed: `ERR_UNKNOWN_TYPE` and the like in 3.x, `ALX_ERR_UNKNOWN_TYPE` in 4.0,
where the seven codes the two libraries share read the same from either.

## Building an error

The constructors are `Error`'s: the message first, then `options` with the code and the fields of
the class, which goes to `Error` whole, so `cause` is set only when given. The message is the one
given: 2.x wrote it from the code, the path and a detail.

```js
// 2.x
new DecodeError('type', 'id', 'number');
new SchemaDefinitionError('ERR_INVALID_OPTIONS', 'Invalid option "x"', 'User', 'address', cause);
// 3.0
new DecodeError('Field "id" is not of expected type: number', {
  code: 'ALX_ERR_DECODE_TYPE',
  path: 'id',
});
new SchemaDefinitionError('Invalid option "x"', {
  code: 'ALX_ERR_INVALID_OPTIONS',
  schema: 'User',
  field: 'address',
  cause,
});
```

| Class | `options` | A code left out |
| --- | --- | --- |
| `SchemaDefinitionError` | `code`, `schema`, `field`, `cause` | `ALX_ERR_INVALID_DEFINITION` |
| `EncodeError` | `code`, `path`, `schema`, `cause` | `ALX_ERR_ENCODE_TYPE` |
| `DecodeError` | `code`, `path`, `schema`, `id`, `cause` | `ALX_ERR_DECODE_TYPE` |

The id of an `ALX_ERR_DECODE_SCHEMA` error is an option of its own, `id`, where 2.x took it from
the detail. An error thrown inside a nested value (from a `toJSON`, a compiled codec of your own)
still gets the longer path on its way out; its message names the longer path too where it begins
with the place it names (`Value …`, `Field "at" …`), and stays as written otherwise.

## Behaviour that changed

- **The depth error of an exhausted stack has a cause:** the engine's `RangeError` (or
  SpiderMonkey's `InternalError`) is the `cause` of the `ALX_ERR_DECODE_STRUCTURE` or
  `ALX_ERR_ENCODE_DEPTH` that replaces it. One counted by `maxDepth` has none, as before.
- **A `$` in an enum or union value reads as itself** in a message: 2.x read `$&` and `$'` as
  patterns of a replacement, so `Field "role" is not of enum: a$&b` came out as `a%b`.
