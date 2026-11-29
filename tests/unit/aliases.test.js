const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { resolve } = require('../../resolve.js');
const { define } = require('../support/schema.js');

describe('Resolve: the aliases option', () => {
  it('should pass over a hole in a list of aliases', () => {
    const writer = define({ a: 'string' });
    const reader = define({ b: 'string' });
    const keys = [];
    keys[1] = 'a';
    const resolved = resolve(writer, reader, { aliases: { b: keys } });
    assert.deepEqual(resolved.decode(writer.encode({ a: 'x' })), { b: 'x' });
  });

  it('should still refuse an empty key next to a hole', () => {
    const keys = [];
    keys[1] = '';
    assert.throws(
      () => resolve(define({ a: 'string' }), define({ b: 'string' }), { aliases: { b: keys } }),
      { code: 'ALX_ERR_INVALID_OPTIONS', message: 'Invalid aliases for "b"' },
    );
  });
});
