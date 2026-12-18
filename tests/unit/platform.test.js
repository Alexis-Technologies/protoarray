const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { withoutNativeBase64 } = require('../support/base64.js');

const ROOT = path.join(__dirname, '../..');
const SRC = path.join(ROOT, 'src');

const listFiles = (dir) => {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(fullPath));
    else if (entry.name.endsWith('.js')) files.push(fullPath);
  }
  return files;
};

describe('Platform', () => {
  // protoarray runs unchanged in Node.js and browsers, so nothing under src/
  // may depend on a Node builtin, except the Node half of the runtime twin: the
  // package.json `browser` field maps it to its browser half.
  it('should not let anything in src/ but the Node runtime require a Node builtin', () => {
    const offenders = [];
    for (const file of listFiles(SRC)) {
      const source = fs.readFileSync(file, 'utf8');
      if (/require\(\s*['"]node:/.test(source)) offenders.push(path.relative(SRC, file));
    }
    assert.deepEqual(offenders, [path.join('runtime', 'node.js')]);
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.browser['./src/runtime/node.js'], './src/runtime/browser.js');
    assert.ok(!fs.readFileSync(path.join(SRC, 'index.js'), 'utf8').includes('runtime'));
  });
});

const RUNTIME = {
  node: require(path.join(SRC, 'runtime/node.js')),
  browser: require(path.join(SRC, 'runtime/browser.js')),
};

describe('Platform', () => {
  // A realm without atob fails on bytes, loudly, instead of reading them as invalid.
  it('should not hide a missing atob in the browser runtime', () => {
    const { atob } = globalThis;
    try {
      delete globalThis.atob;
      // Without the platform's own base64 either: the atob branch is the one under test.
      withoutNativeBase64(() => {
        assert.throws(() => RUNTIME.browser.fromBase64('AQI='), {
          name: 'ReferenceError',
          message: /atob/,
        });
      });
    } finally {
      globalThis.atob = atob;
    }
  });

  // The two halves of the twin must be indistinguishable, the browser one with
  // and without the platform's own Uint8Array base64.
  it('should agree on base64 between the runtime twins', () => {
    assert.deepEqual(Object.keys(RUNTIME.browser), Object.keys(RUNTIME.node));
    const lengths = [0, 1, 2, 3, 4, 5, 255, 256, 32767, 32768, 32769, 70000];
    const samples = lengths.map((length) =>
      Uint8Array.from({ length }, (_, i) => (i * 7919 + length) % 256),
    );
    const check = () => {
      for (const bytes of samples) {
        const text = RUNTIME.node.toBase64(bytes);
        assert.equal(text, Buffer.from(bytes).toString('base64'));
        assert.equal(RUNTIME.browser.toBase64(bytes), text);
        for (const twin of [RUNTIME.node, RUNTIME.browser]) {
          const back = twin.fromBase64(text);
          assert.equal(Object.getPrototypeOf(back), Uint8Array.prototype);
          assert.equal(back.byteOffset, 0);
          assert.equal(back.buffer.byteLength, bytes.length);
          assert.deepEqual(back, bytes);
        }
      }
      const view = samples[11].subarray(100, 200);
      assert.equal(RUNTIME.browser.toBase64(view), RUNTIME.node.toBase64(view));
      // Only canonical base64 decodes: what toBase64 would write, padding and all.
      for (const text of [
        'AQI',
        'AQI==',
        'A===',
        'AB==',
        'AQI= ',
        ' AQI=',
        'AQ\nI=',
        'AQ\rI=',
        'AQI=\n',
        '-_8=',
        '*AQI',
        'AQ=A',
        'é',
      ]) {
        assert.equal(RUNTIME.node.fromBase64(text), null, text);
        assert.equal(RUNTIME.browser.fromBase64(text), null, text);
      }
    };
    // What the platform has (its own methods on Node.js 26), btoa and atob
    // without them, and a stand-in for them, for a Node.js without any.
    check();
    const proto = Uint8Array.prototype;
    withoutNativeBase64(() => {
      check();
      proto.toBase64 = function toBase64() {
        return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64');
      };
      Uint8Array.fromBase64 = (text) => {
        // Like the platform's own: forgiving about whitespace, throwing on the rest.
        const clean = text.replace(/\s/g, '');
        if (/[^A-Za-z0-9+/=]/.test(clean)) throw new SyntaxError('not base64');
        return new Uint8Array(Buffer.from(clean, 'base64'));
      };
      check();
    });
  });

  // The strings of the binary wire: the same bytes from both twins, the same
  // strings back, a lone surrogate kept by UTF-16, and the chunked read past
  // an engine's argument limit.
  it('should agree on the strings of the binary wire between the runtime twins', () => {
    const lone = String.fromCharCode(0xd800);
    const samples = [
      '',
      'a',
      'Привіт',
      'x'.repeat(100),
      '😀 pair',
      `${lone}lone`,
      `tail${String.fromCharCode(0xdfff)}`,
      String.fromCharCode(0x2028),
      'ы'.repeat(40000),
    ];
    for (const text of samples) {
      const node = new Uint8Array(text.length * 3 + 16);
      const browser = new Uint8Array(text.length * 3 + 16);
      const utf8 = Buffer.from(text, 'utf8');
      node.set(utf8, 5);
      browser.set(utf8, 5);
      const read = utf8.toString('utf8');
      assert.equal(RUNTIME.node.readUtf8(node, 5, 5 + utf8.length), read);
      assert.equal(RUNTIME.browser.readUtf8(browser, 5, 5 + utf8.length), read);
      if (!/[\ud800-\udfff]/.test(text.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) {
        const into = new Uint8Array(utf8.length + 8);
        const twin = new Uint8Array(utf8.length + 8);
        assert.equal(RUNTIME.node.writeUtf8(into, text, 4), utf8.length);
        assert.equal(RUNTIME.browser.writeUtf8(twin, text, 4), utf8.length);
        assert.deepEqual(twin, into);
        assert.deepEqual(into.subarray(4, 4 + utf8.length), new Uint8Array(utf8));
      }
      const m = RUNTIME.node.writeUtf16(node, text, 3);
      assert.equal(RUNTIME.browser.writeUtf16(browser, text, 3), m);
      assert.equal(m, text.length * 2);
      assert.deepEqual(browser, node);
      assert.equal(RUNTIME.node.readUtf16(node, 3, 3 + m), text);
      assert.equal(RUNTIME.browser.readUtf16(browser, 3, 3 + m), text);
    }
  });

  // Source text is compiled in exactly one place, behind a probe with a
  // closures fallback; nothing else may reach for `Function` or `eval`.
  it("should write the package's own version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(require('../../src/version.js').VERSION, pkg.version);
  });

  // A BigInt literal is ES2020 syntax every consumer's bundler would have to
  // take, for a feature few use: the 64-bit fingerprint runs on two 32-bit
  // halves instead, and `bigint` values are made with `BigInt()`.
  it('should have no BigInt literal in src/', () => {
    const offenders = [];
    for (const file of listFiles(SRC)) {
      const code = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*\/\//.test(line))
        .join('\n');
      if (/\b(?:0x[0-9a-fA-F]+|\d+)n\b/.test(code)) offenders.push(path.relative(SRC, file));
    }
    assert.deepEqual(offenders, []);
  });

  // Buffer's `utf8Slice`, `utf8Write`, `ucs2Write` and `ucs2Slice` are Node's
  // own, not in its documentation: a runtime whose Buffer lacks one gets the
  // browser twin's, decided when the twin loads. `utf8Write`, which only
  // `strings: 'utf8'` calls, is decided apart: what the default wire calls
  // stays native without it.
  it('should fall back to the browser twin in the Node runtime where Buffer lacks a method', () => {
    const file = require.resolve('../../src/runtime/node.js');
    const browser = require('../../src/runtime/browser.js');
    const native = require(file);
    const METHODS = ['readUtf8', 'writeUtf8', 'writeUtf16', 'readUtf16'];
    for (const method of METHODS) assert.notEqual(native[method], browser[method]);
    const loadWithout = (name) => {
      const own = Buffer.prototype[name];
      delete require.cache[file];
      Buffer.prototype[name] = undefined;
      try {
        return require(file);
      } finally {
        Buffer.prototype[name] = own;
        delete require.cache[file];
      }
    };
    // Not `utf8Slice`: Node.js 18 reads the module itself through it.
    const fallen = {
      ucs2Write: ['readUtf8', 'writeUtf16', 'readUtf16'],
      ucs2Slice: ['readUtf8', 'writeUtf16', 'readUtf16'],
      utf8Write: ['writeUtf8'],
    };
    const bytes = Uint8Array.of(0, 1, 2, 250, 251);
    for (const name of Object.keys(fallen)) {
      const loaded = loadWithout(name);
      for (const method of METHODS) {
        const isFallen = loaded[method] === browser[method];
        assert.equal(isFallen, fallen[name].includes(method), `${method} without ${name}`);
      }
      assert.equal(loaded.toBase64(bytes), native.toBase64(bytes));
      assert.deepEqual(loaded.fromBase64(native.toBase64(bytes)), bytes);
    }
    // Loaded again with Buffer whole, the twin is Buffer's again.
    assert.notEqual(require(file).readUtf8, browser.readUtf8);
  });

  // A byte order mark at the start of a string is a character of it on both
  // twins: the browser's decoder is made to keep it, as Buffer's does.
  it('should keep a byte order mark in the runtime twins', () => {
    const node = require('../../src/runtime/node.js');
    const browser = require('../../src/runtime/browser.js');
    for (const text of [`\ufeff${'x'.repeat(70)}`, '\ufeffab', '\ufeff']) {
      const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
      assert.equal(node.readUtf8(bytes, 0, bytes.length), text);
      assert.equal(browser.readUtf8(bytes, 0, bytes.length), text);
    }
  });

  it('should keep code generation in src/codegen.js only', () => {
    const offenders = [];
    for (const file of listFiles(SRC)) {
      const source = fs.readFileSync(file, 'utf8');
      const compiles = /\bFunction\s*\(|\beval\s*\(/.test(source);
      if (compiles && path.basename(file) !== 'codegen.js') {
        offenders.push(path.relative(SRC, file));
      }
    }
    assert.deepEqual(offenders, []);
    const codegen = fs.readFileSync(path.join(SRC, 'codegen.js'), 'utf8');
    assert.equal(codegen.match(/new Function\(/g).length, 2);
  });

  it('should export the same names from browser.js as from index.js', () => {
    const node = require(path.join(ROOT, 'index.js'));
    const browser = require(path.join(ROOT, 'browser.js'));
    assert.deepEqual(Object.keys(browser), Object.keys(node));
  });

  // protoarray depends on nothing: metaschema, whose snapshots it reads, is
  // recognised by its brand and injected through an option, never required.
  it('should have no dependency, metaschema included', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.peerDependencies, undefined);
    assert.equal(pkg.optionalDependencies, undefined);
    const offenders = [];
    const files = [...listFiles(SRC), ...listFiles(path.join(ROOT, 'bin'))];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      if (/require\(\s*['"]@alexify\/metaschema|from\s+['"]@alexify\/metaschema/.test(source)) {
        offenders.push(path.relative(ROOT, file));
      }
    }
    assert.deepEqual(offenders, []);
    // The typings read metaschema's types by their shape: none imports them,
    // every d.ts the package ships included (the list is the package's own).
    const imports = /from\s+['"]@alexify\/metaschema|import\(\s*['"]@alexify\/metaschema/;
    const typings = pkg.files.filter((file) => file.endsWith('.d.ts'));
    assert.ok(typings.length >= 7, typings.join(', '));
    for (const dts of typings) {
      assert.ok(!imports.test(fs.readFileSync(path.join(ROOT, dts), 'utf8')), dts);
    }
  });
});
