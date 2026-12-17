# With wrpc

[`@alexify/wrpc`](https://wrpc.vercel.app/) sends packets over WebSocket, HTTP, SSE and more. Since
wrpc 4.0 it ships the official protoarray codec, `@alexify/wrpc/protoarray`: put it in the `codec`
option of a server and of a client, and the two ends of every connection **negotiate** it. Every
wrpc packet carries its kind in `type`, which is what a protoarray union picks its branch by, so a
packet travels as its tag and its fields: `{ type: 'call', id: '7', method: 'chat/send', args: {
text: 'hi' } }` becomes `[0,"7","chat/send",{"text":"hi"}]`.

```js
const { protoarrayCodec } = require('@alexify/wrpc/protoarray');

new Server({ router, codec: protoarrayCodec() });
const client = await WrpcClient.connect(url, { codec: protoarrayCodec() });
```

- **Negotiated, never assumed.** Each end offers the tokens it speaks — `pa.t.<id>` for the text
  wire, `pa.b.<id>` for the binary one, `<id>` the id of a version of wrpc's envelope schema — and
  the server picks; a peer that offers nothing, every wrpc release before 4.0 among them, is spoken
  to in JSON.
- **No protoarray at run time.** The envelope's codecs ship with wrpc as a standalone module this
  library wrote ([Standalone modules](/guide/standalone)). Inject protoarray —
  `protoarrayCodec({ protoarray, binary })` — to have it read the same snapshots, and to type
  payloads.
- **Typed payloads.** A procedure whose `input` and `output` are metaschema Schemas can have its
  payloads written by them too — `["Ada",36]` for `{ name: 'Ada', age: 36 }` — where both ends hold
  the same schema (the same `id`). A client gets the schemas from the server's introspection, or
  from the codecs `wrpc types --protoarray` writes, a standalone module like the envelope's.
- **The evolution rules hold.** The envelope only appends branches and fields, checked with
  [`compatible`](/guide/evolution) in wrpc's own tests, so two ends of different releases settle
  on the newest version both know.

wrpc's guide has the rest: [the protoarray codec](https://wrpc.vercel.app/guide/protoarray), and
how each carrier negotiates it in its
[protocol reference](https://wrpc.vercel.app/reference/protocol#packet-codecs).

## A codec of your own (wrpc 3.x)

::: info Legacy
Before wrpc 4.0 a codec had no negotiation: wrpc's `codec` option took an object with
`encode(packet) → text` and `decode(text) → packet`, the same on both sides of the wire. The schema
below is the shape such a codec was built from — it lists wrpc 2's packets and misses the fields
later releases added (`auth`, `cancel`, `pace`, a stream's `limit`, `pt`). On wrpc 4.0 use
`@alexify/wrpc/protoarray` instead.
:::

```js
const { Schema } = require('@alexify/protoarray');
const { Schema: Definition } = require('@alexify/metaschema');

// wrpc 2 packets; `id` is a string, or a number from a 1.0 client.
const Packet = Schema.from(new Definition('Packet', {
  union: [
    {
      Struct: {},
      type: { enum: ['call'] },
      id: 'json',
      method: 'string',
      args: 'json',
      meta: 'json',
      'timeout?': 'number',
      'tp?': 'string',
      'ts?': 'string',
    },
    { Struct: {}, type: { enum: ['callback'] }, id: 'json', result: 'json', error: 'json' },
    {
      Struct: {},
      type: { enum: ['event'] },
      name: 'string',
      data: 'json',
      id: 'json',
      meta: 'json',
      'tp?': 'string',
      'ts?': 'string',
    },
    {
      Struct: {},
      type: { enum: ['subscribe'] },
      id: 'json',
      method: 'string',
      args: 'json',
      lastEventId: 'json',
      meta: 'json',
      'tp?': 'string',
      'ts?': 'string',
    },
    { Struct: {}, type: { enum: ['data'] }, id: 'json', eventId: 'json', data: 'json' },
    { Struct: {}, type: { enum: ['end'] }, id: 'json', error: 'json' },
    { Struct: {}, type: { enum: ['unsubscribe', 'cancel'] }, id: 'json' },
    {
      Struct: {},
      type: { enum: ['stream'] },
      id: 'json',
      'name?': 'string',
      'size?': 'number',
      'status?': { enum: ['end', 'terminate'] },
    },
    { Struct: {}, type: { enum: ['ping', 'pong'] }, enc: 'json', 'v?': 'number' },
  ],
  discriminator: 'type',
}));
const Batch = Packet.list;

const codec = {
  contentType: 'application/x-protoarray',
  encode: (value) => (Array.isArray(value) ? Batch.stringify(value) : Packet.stringify(value)),
  decode: (text) => {
    const wire = JSON.parse(text);
    // A packet starts with its tag, a number; a batch with a packet, an array.
    return wire.length === 0 || Array.isArray(wire[0]) ? Batch.decode(wire) : Packet.decode(wire);
  },
};
```

A few things to know:

- **A batch is an array of packets.** wrpc hands the codec either one packet or an array of them,
  and both come back the same way: a packet is an array that starts with a number, a batch an
  array of such arrays.
- **Only the fields in the schema travel.** protoarray drops the keys a schema does not have, so
  the schema has to list every field the wrpc version you run sends; that is the job the official
  codec took over. A field a decoded packet does not have comes back as `null`, which wrpc
  reads as absent.
- **Branches and tags are positions.** Add packet types and fields at the end, as the
  [evolution rules](/guide/evolution#unions) say, and give both peers the same schema: a codec has
  no negotiation in wrpc. `Packet.id` can travel in your own handshake, or in a header, to check
  that they agree. A browser client that should not carry metaschema builds `Packet` from its
  snapshot instead (`Schema.from(snapshot)`, see [metaschema and protoarray](/guide/metaschema#from-a-snapshot)).
- **The kind first.** Every packet has `type` as its first key, which metaschema reads as the long
  form of a type, so each branch names its kind before it: `{ Struct: {}, type: … }`.
- **Payloads can be typed too.** `args`, `result` and `data` are `json` here, so they travel as
  plain JSON inside the packet. A method with a schema of its own can encode its arguments with it
  and send the array as `args`.
- **Binary data.** Under a codec wrpc hands `Uint8Array` values to `encode` as they are; a field
  declared as `bytes` carries them as base64.
- **Errors.** A frame that does not decode throws `DecodeError` (or a `SyntaxError` for text that
  is not JSON), which wrpc answers as a malformed packet.

::: warning
A `Schema` itself has `encode` and `decode` methods, so wrpc's structural check accepts it as a
codec, but those return arrays, not text. Always wrap `stringify` and `parse` as above.
:::

On 100 mixed calls, callbacks and events, this codec writes half the bytes of JSON and decodes
them about twice as fast; see the `packets` scenario in [Benchmarks](/guide/benchmarks).
