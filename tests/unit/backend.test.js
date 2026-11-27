const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

// The probe runs once, when the first schema that may use generated code is
// built; each test file is its own process. The stub counts what tries to
// compile source text, and refuses it, as a strict CSP does.
const RealFunction = globalThis.Function;
let attempts = 0;
globalThis.Function = function Blocked() {
  attempts += 1;
  throw new EvalError('Code generation from strings disallowed for this context');
};
let protoarray = null;
const snapshot = {
  format: 1,
  root: 'T',
  entities: { T: { fields: { name: { type: 'string', required: true } } } },
};
const CODEC = Symbol.for('alexify.protoarray.codec');
const built = {};
try {
  protoarray = require('../../index.js');
  built.loaded = attempts;
  const Closures = new protoarray.Schema(snapshot, { codegen: false });
  built.closures = attempts;
  const compiled = { canonical: Closures.toString(), codec: Closures[CODEC] };
  built.standalone = new protoarray.Schema(snapshot, { compiled }).backend;
  built.compiled = attempts;
  built.automatic = new protoarray.Schema(snapshot).backend;
  built.probed = attempts;
  built.again = new protoarray.Schema(snapshot).backend;
  built.cached = attempts;
} finally {
  globalThis.Function = RealFunction;
}
const { Schema } = protoarray;
// metaschema is loaded once the stub is gone: only protoarray's probe is under
// test. The helpers reach the protoarray loaded above, from the module cache.
const { define } = require('../support/schema.js');

describe('Backend', () => {
  it('should try to compile no source text until a schema may', () => {
    assert.equal(built.loaded, 0);
    assert.equal(built.closures, 0);
    assert.equal(built.standalone, 'standalone');
    assert.equal(built.compiled, 0);
    // The first automatic schema probes, once for the process.
    assert.equal(built.automatic, 'closures');
    assert.equal(built.probed, 1);
    assert.equal(built.again, 'closures');
    assert.equal(built.cached, 1);
  });

  it('should pick the closures backend without new Function', () => {
    const schema = define({ name: 'string', age: '?number' });
    assert.ok(schema instanceof Schema);
    assert.equal(schema.backend, 'closures');
    assert.deepEqual(schema.encode({ name: 'Alex' }), ['Alex']);
    assert.deepEqual(schema.decode(['Alex']), { name: 'Alex', age: null });
    assert.equal(schema.list.backend, 'closures');
  });

  it('should throw when asking for codegen where it is unavailable', () => {
    assert.throws(() => define({ a: 'string' }, { codegen: true }), {
      code: 'ALX_ERR_CODEGEN_UNAVAILABLE',
      message: 'Code generation is not available in this runtime: pass { codegen: false }',
    });
    assert.equal(define({ a: 'string' }, { codegen: false }).backend, 'closures');
  });
});
