const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { toBinary, fromBinary } = require('../../binary.js');
const { BACKENDS } = require('../support/backends.js');
const { define } = require('../support/schema.js');

// A value given to encode is missing as undefined or as null, and the binary
// wire has one form for both: these are the places the other suites reach
// with null only.
for (const [backend, options] of BACKENDS) {
  describe(`Binary (${backend}): undefined travels as null`, () => {
    it('should write an undefined root scalar as an absent one', () => {
      const schema = define('?integer', options);
      assert.deepStrictEqual(toBinary(schema, undefined), Uint8Array.of(0));
      assert.deepStrictEqual(toBinary(schema, undefined), toBinary(schema, null));
      assert.strictEqual(fromBinary(schema, toBinary(schema, undefined)), null);
    });

    it('should refuse an undefined root record as a null one', () => {
      const schema = define({ id: 'integer' }, options);
      const refused = { name: 'EncodeError', code: 'ALX_ERR_ENCODE_REQUIRED', path: '' };
      assert.throws(() => toBinary(schema, undefined), refused);
      assert.throws(() => toBinary(schema, null), refused);
    });

    it('should refuse an undefined root collection as a null one', () => {
      const schema = define({ array: 'integer' }, options);
      const refused = { name: 'EncodeError', code: 'ALX_ERR_ENCODE_REQUIRED', path: '' };
      assert.throws(() => toBinary(schema, undefined), refused);
      assert.throws(() => toBinary(schema, null), refused);
    });

    it('should refuse an undefined value of a dictionary of required values', () => {
      const schema = define({ prices: { object: { string: 'number' } } }, options);
      const refused = { name: 'EncodeError', code: 'ALX_ERR_ENCODE_TYPE', path: 'prices.b' };
      assert.throws(() => toBinary(schema, { prices: { a: 1, b: undefined } }), refused);
      assert.throws(() => toBinary(schema, { prices: { a: 1, b: null } }), refused);
    });

    it('should refuse an undefined value of a map of required values', () => {
      const schema = define({ scores: { type: 'map', key: 'number', value: 'number' } }, options);
      const refused = { name: 'EncodeError', code: 'ALX_ERR_ENCODE_TYPE', path: 'scores[1]' };
      const value = (missing) => ({
        scores: new Map([
          [1, 2],
          [3, missing],
        ]),
      });
      assert.throws(() => toBinary(schema, value(undefined)), refused);
      assert.throws(() => toBinary(schema, value(null)), refused);
    });
  });
}
