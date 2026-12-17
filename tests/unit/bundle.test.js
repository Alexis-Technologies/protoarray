const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const esbuild = require('esbuild');

const { withoutNativeBase64 } = require('../support/base64.js');
const { define, named } = require('../support/schema.js');

const ROOT = path.join(__dirname, '../..');

// What a bundle is given to build from: the snapshot of a definition, as JSON
// text would bring it from a server. metaschema stays out of the bundle.
const snapshotOf = (definition) => JSON.parse(JSON.stringify(define(definition).snapshot));
const snapshotNamed = (name, definition) =>
  JSON.parse(JSON.stringify(named(name, definition).snapshot));

// Loads both entry points the way a consumer's bundler would, minified and
// not, and calls the API through the result: the shipped files must work
// after bundling, not only when required from source.
const bundle = async (entry, options) => {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    write: false,
    logLevel: 'silent',
    ...options,
  });
  return result.outputFiles[0].text;
};

// A browser realm has btoa and atob; a bare vm context has neither. The
// context comes back with the bundle, so a test can build values in its realm.
const loadBrowser = async (minify, globals = { btoa, atob }, prelude = '') => {
  const code = await bundle('browser.js', {
    platform: 'browser',
    format: 'iife',
    globalName: 'protoarray',
    minify,
  });
  const context = vm.createContext(globals);
  vm.runInContext(prelude + code, context);
  return context;
};

const loadNode = async (minify) => {
  const code = await bundle('index.js', { platform: 'node', format: 'cjs', minify });
  const module = { exports: {} };
  const load = vm.compileFunction(code, ['module', 'exports', 'require']);
  load(module, module.exports, require);
  return module.exports;
};

// A schema round trip through both backends, compared as JSON because the
// browser bundle runs in another realm with its own Array and Object.
const checkBundle = ({ Schema, encode, decode, stringify, parse }) => {
  for (const fn of [encode, decode, stringify, parse]) assert.equal(typeof fn, 'function');
  // A definition needs metaschema, which protoarray never requires.
  assert.throws(() => Schema.from({ a: 'number' }), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
  for (const codegen of [true, false]) {
    const schema = Schema.from(
      snapshotOf({
        name: 'string',
        age: '?number',
        'tags?': { array: 'string' },
        'home?': { city: 'string' },
      }),
      { codegen },
    );
    assert.equal(schema.backend, codegen ? 'codegen' : 'closures');
    const wire = schema.encode({ name: 'Alex', age: 27, tags: ['a'], home: { city: 'Kyiv' } });
    assert.equal(JSON.stringify(wire), '["Alex",27,["a"],["Kyiv"]]');
    const decoded = schema.decode(wire);
    assert.equal(
      JSON.stringify(decoded),
      '{"name":"Alex","age":27,"tags":["a"],"home":{"city":"Kyiv"}}',
    );
    assert.equal(stringify(schema, decoded), '["Alex",27,["a"],["Kyiv"]]');
    assert.equal(
      JSON.stringify(parse(schema, '["Bob"]')),
      '{"name":"Bob","age":null,"tags":null,"home":null}',
    );
    assert.throws(() => decode(schema, [1]), { code: 'ALX_ERR_DECODE_TYPE', path: 'name' });
    const Blob = Schema.from(snapshotOf({ data: 'bytes' }), { codegen });
    const blob = Blob.encode({ data: new Uint8Array([137, 80, 78, 71, 0, 255]) });
    assert.equal(JSON.stringify(blob), '["iVBORwD/"]');
    assert.deepEqual(Array.from(Blob.decode(blob).data), [137, 80, 78, 71, 0, 255]);
    const Packet = Schema.from(
      snapshotOf({
        union: [{ k: { enum: ['a'] }, v: 'number' }, { k: { enum: ['b'] } }],
        discriminator: 'k',
      }),
      { codegen },
    );
    assert.equal(JSON.stringify(Packet.encode({ k: 'b' })), '[1]');
    assert.equal(JSON.stringify(Packet.decode([0, 5])), '{"k":"a","v":5}');
    assert.throws(() => Packet.decode([0, 'x']), { code: 'ALX_ERR_DECODE_TYPE', path: 'v' });
    assert.throws(() => Packet.encode({ k: 'c' }), { code: 'ALX_ERR_ENCODE_UNION', path: 'k' });
    const wide = {};
    for (let i = 0; i < 40; i++) wide[`f${i}`] = '?number';
    const Wide = Schema.from(snapshotOf(wide), { codegen, sparse: true });
    assert.equal(JSON.stringify(Wide.encode({ f35: 1 })), '[0,16,1]');
    assert.equal(Wide.decode([0, 16, 1]).f35, 1);
    // Encode trusts the values; decode checks the wire unless told otherwise.
    const Trusting = Schema.from(snapshotOf({ n: 'number' }), { codegen, validate: false });
    assert.equal(JSON.stringify(Trusting.encode({ n: 'x' })), '["x"]');
    assert.equal(Trusting.decode(['x']).n, 'x');
    assert.throws(() => Trusting.encode(5), { code: 'ALX_ERR_ENCODE_OBJECT', path: '' });
    // The text generated code writes, through a minifier too.
    for (const mode of ['auto', 'builder']) {
      const Typed = Schema.from(
        snapshotOf({ n: 'integer', at: 'date', ok: '?boolean', s: '?string' }),
        { codegen, stringify: mode },
      );
      assert.equal(stringify(Typed, { n: 1, at: new Date(2), s: 'a"b' }), '[1,2,null,"a\\"b"]');
    }
  }
};

for (const minify of [false, true]) {
  const label = minify ? 'minified' : 'unminified';
  describe('Bundle', () => {
    it(`should bundle the browser entry, ${label}`, async () => {
      checkBundle((await loadBrowser(minify)).protoarray);
    });
    it(`should bundle the node entry, ${label}`, async () => checkBundle(await loadNode(minify)));
  });
}

describe('Bundle', () => {
  // metaschema is a devDependency: no entry pulls it into a bundle.
  it('should not bundle metaschema in any entry', async () => {
    const entries = [
      'browser.js',
      'index.js',
      'registry.js',
      'resolve.js',
      'standalone.js',
      'stream.js',
    ];
    for (const entry of entries) {
      const code = await bundle(entry, { platform: 'browser', format: 'iife' });
      assert.ok(!code.includes('@alexify+metaschema'), entry);
      assert.ok(!code.includes('@alexify/metaschema'), entry);
    }
  });

  // The browser runtime looks base64 up when it is used, not when it loads.
  it('should load the browser entry in a realm without btoa', async () => {
    // Without the platform's own base64 either, so the btoa branch is the one that runs.
    const prelude = 'delete Uint8Array.prototype.toBase64; delete Uint8Array.fromBase64;';
    const context = await loadBrowser(true, {}, prelude);
    const { Schema } = context.protoarray;
    assert.equal(JSON.stringify(Schema.from(snapshotOf({ a: 'number' })).encode({ a: 1 })), '[1]');
    const Blob = Schema.from(snapshotOf({ data: 'bytes' }));
    const bytes = vm.runInContext('new Uint8Array(1)', context);
    assert.throws(() => Blob.encode({ data: bytes }), { name: 'ReferenceError' });
    // Bytes of this realm bring its methods along, and Node.js 26 has native base64.
    withoutNativeBase64(() => {
      assert.throws(() => Blob.encode({ data: new Uint8Array(1) }), { name: 'ReferenceError' });
    });
  });

  // The subpaths bundle with the core and share its Schema class: one copy of
  // src/schema.js serves both.
  it('should bundle the registry subpath for browsers with the core', async () => {
    for (const minify of [false, true]) {
      const result = await esbuild.build({
        stdin: {
          contents: "module.exports = { ...require('./browser.js'), ...require('./registry.js') };",
          resolveDir: ROOT,
        },
        bundle: true,
        write: false,
        logLevel: 'silent',
        platform: 'browser',
        format: 'iife',
        globalName: 'protoarray',
        minify,
      });
      const context = vm.createContext({});
      vm.runInContext(result.outputFiles[0].text, context);
      const { Schema, SchemaRegistry } = context.protoarray;
      const V1 = new Schema('User', snapshotNamed('User', { id: 'number', fullName: 'string' }));
      const V2 = new Schema(
        'User',
        snapshotNamed('User', { id: 'number', name: { type: 'string', aliases: ['fullName'] } }),
      );
      const registry = new SchemaRegistry([V1, V2]);
      const text = registry.stringify(V1, { id: 1, fullName: 'Alex' });
      assert.equal(text, `["${V1.id}",[1,"Alex"]]`);
      assert.equal(JSON.stringify(registry.parse(text, V2)), '{"id":1,"name":"Alex"}');
    }
  });

  it('should bundle the stream subpath for browsers with the core', async () => {
    const result = await esbuild.build({
      stdin: {
        contents:
          "module.exports = { ...require('./browser.js'), stream: require('./stream.js') };",
        resolveDir: ROOT,
      },
      bundle: true,
      write: false,
      logLevel: 'silent',
      platform: 'browser',
      format: 'iife',
      globalName: 'protoarray',
      minify: true,
    });
    const context = vm.createContext({ TextDecoder, TransformStream });
    vm.runInContext(result.outputFiles[0].text, context);
    const { Schema, stream } = context.protoarray;
    const User = Schema.from(snapshotOf({ id: 'number' }));
    assert.equal([...stream.stringifyLines(User, [{ id: 1 }, { id: 2 }])].join(''), '[1]\n[2]\n');
    const values = [];
    for await (const value of stream.parseItems(User.list, '[[1],[2]]')) values.push(value.id);
    assert.deepEqual(values, [1, 2]);
  });

  it('should bundle the resolve subpath for browsers with the core', async () => {
    const result = await esbuild.build({
      stdin: {
        contents: "module.exports = { ...require('./browser.js'), ...require('./resolve.js') };",
        resolveDir: ROOT,
      },
      bundle: true,
      write: false,
      logLevel: 'silent',
      platform: 'browser',
      format: 'iife',
      globalName: 'protoarray',
      minify: true,
    });
    const context = vm.createContext({});
    vm.runInContext(result.outputFiles[0].text, context);
    const { Schema, resolve, register } = context.protoarray;
    const V1 = Schema.from(snapshotOf({ id: 'number', fullName: 'string' }));
    const V2 = Schema.from(snapshotOf({ id: 'number', note: '?string', name: 'string' }));
    const Read = resolve(V1, V2, { aliases: { name: 'fullName' } });
    assert.equal(Read.id, V1.id);
    assert.equal(JSON.stringify(Read.decode([1, 'Alex'])), '{"id":1,"note":null,"name":"Alex"}');
    assert.equal(Schema.resolve, undefined);
    register();
    assert.equal(Schema.resolve, resolve);
    assert.throws(() => resolve({}, V2), { code: 'ALX_ERR_SCHEMA_EXPECTED' });
  });

  // An inline module carries the source of the kernels: minified, it still runs
  // on its own, without new Function.
  it('should keep an inline standalone module working through a minifier', async () => {
    const { toSource } = require('../../standalone.js');
    const User = named(
      'User',
      { id: 'integer', name: 'string', tags: { array: 'string' }, pic: '?bytes' },
      { intern: ['tags[]'] },
    );
    const result = await esbuild.transform(toSource(User, { runtime: 'inline' }), {
      minify: true,
      format: 'cjs',
    });
    const context = vm.createContext({ btoa, atob }, { codeGeneration: { strings: false } });
    const module = { exports: {} };
    vm.runInContext(`(function (module, exports) {${result.code}\n})`, context)(
      module,
      module.exports,
    );
    const copy = module.exports;
    const value = { id: 1, name: 'A', tags: ['x', 'x'], pic: new Uint8Array([1, 2]) };
    assert.equal(copy.stringify(value), User.stringify(value));
    assert.equal(JSON.stringify(copy.parse(User.stringify(value)).tags), '["x","x"]');
  });
});
