import { expectAssignable, expectError, expectNotAssignable, expectType } from 'tsd';
import { Schema as Definition, Model } from '@alexify/metaschema';
import {
  DecodeError,
  EncodeError,
  Schema,
  SchemaDefinitionError,
  decode,
  encode,
  parse,
  stringify,
  type Backend,
  type Codec,
  type Decoded,
  type DecodeErrorCode,
  type DecodeErrorOptions,
  type DefinitionErrorOptions,
  type EncodeErrorCode,
  type EncodeErrorOptions,
  type InputOf,
  type OutputOf,
  type SchemaErrorCode,
  type Snapshot,
} from '../../index.js';

const Address = Definition.from({ city: 'string', zip: '?string' });

const UserDefinition = Definition.from({
  id: 'integer',
  name: 'string',
  active: 'boolean',
  role: { enum: ['admin', 'editor', 'viewer'] },
  address: Address,
  tags: { array: 'string' },
  orders: { array: { sku: 'string', qty: '?number' } },
  createdAt: 'date',
  seen: { set: 'string' },
  scores: { map: { string: 'number' } },
  avatar: '?bytes',
  big: 'bigint',
  payload: 'json',
  pair: ['number', '?string'],
  'nick?': 'string',
  email: '?string',
});

// The types of a schema come from metaschema's, read by their shape.
const User = Schema.from(UserDefinition);
expectType<Schema<OutputOf<typeof UserDefinition>, InputOf<typeof UserDefinition>>>(User);

const decoded = User.decode(['x']);
expectType<number>(decoded.id);
expectType<string>(decoded.name);
expectType<boolean>(decoded.active);
expectType<'admin' | 'editor' | 'viewer'>(decoded.role);
expectAssignable<{ city: string; zip: string | null }>(decoded.address);
expectType<string[]>(decoded.tags);
expectAssignable<{ sku: string; qty: number | null }[]>(decoded.orders);
expectType<Date>(decoded.createdAt);
expectType<Set<string>>(decoded.seen);
expectType<Map<string, number>>(decoded.scores);
expectType<Uint8Array | null>(decoded.avatar);
expectType<bigint>(decoded.big);
// A key that may be missing on the wire decodes as null: every key is present.
expectType<string | null>(decoded.nick);
expectType<string | null>(decoded.email);
expectAssignable<[number, string | null]>(decoded.pair);
expectType<typeof decoded>(User.parse('[]'));

// Encoding takes what metaschema's input type takes.
expectType<unknown>(User.encode({ ...decoded, nick: undefined }));
expectError(User.encode({ id: 'x' }));
expectType<string>(User.stringify({ ...decoded }));

// What decode gives for a value type: optional keys present and nullable.
expectType<{ a: number; b: string | null }>({} as Decoded<{ a: number; b?: string }>);
expectType<Map<string, { c: Date | null }>>({} as Decoded<Map<string, { c?: Date }>>);
expectType<{ t: [number, string | null] }>({} as Decoded<{ t: [number, string?] }>);
expectType<Uint8Array>({} as Decoded<Uint8Array>);

// A snapshot, a Model's entity or a definition with metaschema injected: typed on request.
declare const snapshot: Snapshot;
expectType<Schema<unknown, unknown>>(Schema.from(snapshot));
expectType<Schema<{ id: number }, { id: number }>>(Schema.from<{ id: number }>(snapshot));
expectType<Schema<unknown, unknown>>(
  Schema.from({ id: 'number' }, { metaschema: { Schema: Definition } }),
);
const model = new Model({}, new Map([['A', { Struct: {}, a: 'number' }]]));
expectType<Readonly<Record<string, Schema>>>(Schema.fromModel(model, { codegen: false }));
expectError(Schema.fromModel(model, { sparse: true }));
// A schema built again with other options keeps its types.
expectType<typeof User>(Schema.from(User, { sparse: true }));

expectType<string>(User.name);
expectType<Snapshot | null>(User.snapshot);
expectType<unknown>(User.source);
expectType<readonly string[]>(User.keys);
expectType<Backend>(User.backend);
expectType<string>(User.id);
expectType<string>(User.toString());
expectType<(typeof decoded)[]>(User.list.decode([]));
expectType<'dense' | 'sparse' | 'rows' | 'flat' | 'columns'>(User.layout);

// Options: paths for the places they shape.
Schema.from(UserDefinition, {
  codegen: false,
  validate: true,
  sparse: ['address'],
  layout: { orders: 'columns' },
  intern: ['tags[]'],
  delta: ['orders[].qty'],
  stringify: 'builder',
  strings: 'utf8',
  fingerprint: (canonical) => canonical,
  maxDepth: 512,
  references: 'embed',
  types: { money: 'number' },
  entity: 'User',
  entities: { Address: { sparse: true } },
});
expectError(Schema.from(UserDefinition, { validate: 'both' }));
expectError(Schema.from(UserDefinition, { intern: 'tags' }));
expectError(Schema.from(UserDefinition, { types: { money: 'float' } }));
expectError(Schema.from(UserDefinition, { schemas: {} }));
expectError(Schema.from(UserDefinition, { maxDepth: '512' }));
Schema.from(UserDefinition, { fingerprint: 'fnv1a64' });
Schema.from(UserDefinition, { fingerprint: 'fnv1a32' });
expectError(Schema.from(UserDefinition, { fingerprint: 'sha1' }));

// The free functions follow the schema's methods.
expectType<unknown>(encode(User, decoded));
expectType<typeof decoded>(decode(User, []));
expectType<string>(stringify(User, decoded));
expectType<typeof decoded>(parse(User, '[]'));
expectError(encode(User, { id: 'x' }));

// Errors: Error's constructor, `(message, options)`, the code and the fields in `options`.
declare const definitionError: SchemaDefinitionError;
expectType<SchemaErrorCode>(definitionError.code);
expectType<string>(definitionError.field);
expectAssignable<SchemaErrorCode>('ALX_ERR_INVALID_SNAPSHOT');
expectAssignable<SchemaErrorCode>('ALX_ERR_COMPILED_MISMATCH');
expectAssignable<SchemaErrorCode>('ALX_ERR_ID_COLLISION');
expectAssignable<SchemaErrorCode>('ALX_ERR_NO_BINARY_FORM');
expectNotAssignable<SchemaErrorCode>('ERR_INVALID_SNAPSHOT');
expectType<SchemaDefinitionError>(new SchemaDefinitionError('Broken'));
expectType<SchemaDefinitionError>(
  new SchemaDefinitionError('Broken', {
    code: 'ALX_ERR_INVALID_SNAPSHOT',
    schema: 'User',
    field: 'address.city',
    cause: new Error('inner'),
  }),
);
expectAssignable<DefinitionErrorOptions>({ code: 'ALX_ERR_INVALID_OPTIONS' });
expectError(new SchemaDefinitionError('ERR_INVALID_SNAPSHOT', 'Broken'));
expectError(new SchemaDefinitionError('Broken', { code: 'ALX_ERR_ENCODE_TYPE' }));
declare const encodeError: EncodeError;
expectType<EncodeErrorCode>(encodeError.code);
// `ALX_ERR_ENCODE_REQUIRED` is the binary wire's, for a null root; the text wire has none.
expectAssignable<EncodeErrorCode>('ALX_ERR_ENCODE_REQUIRED');
expectNotAssignable<EncodeErrorCode>('ALX_ERR_ENCODE_ENUM');
expectNotAssignable<EncodeErrorCode>('required');
expectType<EncodeError>(new EncodeError('Bad', { code: 'ALX_ERR_ENCODE_OBJECT', path: 'a' }));
expectAssignable<EncodeErrorOptions>({ schema: 'User', cause: 1 });
expectError(new EncodeError('object', 'a'));
declare const decodeError: DecodeError;
expectType<DecodeErrorCode>(decodeError.code);
expectType<unknown>(decodeError.cause);
expectType<string | undefined>(decodeError.id);
expectType<number | undefined>(decodeError.offset);
expectAssignable<DecodeErrorOptions>({ offset: 3 });
expectType<DecodeError>(new DecodeError('Unknown', { code: 'ALX_ERR_DECODE_SCHEMA', id: 'v1' }));
expectAssignable<DecodeErrorOptions>({ path: '[0]', schema: 'User' });
expectError(new DecodeError('Bad', { code: 'ALX_ERR_ENCODE_TYPE' }));
expectAssignable<Backend>('standalone');

// An entity's own options name no other entity, snapshot or metaschema.
expectError(Schema.from({ format: 1, entities: {} }, { entities: { A: { entity: 'B' } } }));
expectError(Schema.from({ format: 1, entities: {} }, { entities: { A: { entities: {} } } }));
expectType<Schema<unknown>>(
  Schema.from({ format: 1, entities: {} }, { entities: { A: { sparse: true } } }),
);
// A compiled codec is one with encode and decode, its binary one with write and read.
expectError(Schema.from({ format: 1, entities: {} }, { compiled: { canonical: '', codec: {} } }));
declare const codec: Codec;
expectError(
  Schema.from({ format: 1, entities: {} }, { compiled: { canonical: '', codec, binary: {} } }),
);

expectError(Schema.from(UserDefinition, { strings: 'latin1' }));
