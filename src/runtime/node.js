// Base64 for the bytes type, and the strings of the binary wire (UTF-16 and
// UTF-8, both ways), through Node's Buffer. The browser twin (./browser.js)
// has the same interface and is mapped in by the package.json `browser` field;
// this is the one file under src/ that may require a builtin.

const { Buffer } = require('node:buffer');

const browser = require('./browser.js');

// Buffer's string methods take any Uint8Array as `this`, so the wire's
// buffers stay plain and nothing is wrapped per call. A write has room for what
// it writes (two bytes a character of UTF-16, up to three of UTF-8) and gives
// the bytes written; a read gives the string of the bytes between two
// positions. The methods are Node's own, not in its documentation: a runtime
// whose Buffer lacks one gets the browser twin's instead, decided once here, so
// the first long string is no surprise. `utf8Write` is decided apart: only
// `strings: 'utf8'` calls it, so without it the default wire stays native.
const { utf8Slice, utf8Write, ucs2Write, ucs2Slice } = Buffer.prototype;
const hasUtf8 = typeof utf8Slice === 'function';
const hasUtf16 = typeof ucs2Write === 'function' && typeof ucs2Slice === 'function';
const hasNativeStrings = hasUtf8 && hasUtf16;

const toBase64 = (bytes) => {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return buffer.toString('base64');
};

// The bytes of canonical base64, or null: text that does not encode back to
// itself (bad characters, missing padding, stray bits) is not base64 here.
// The copy has a buffer of its own, never a view of Buffer's shared pool.
const fromBase64 = (text) => {
  const buffer = Buffer.from(text, 'base64');
  return buffer.toString('base64') === text ? new Uint8Array(buffer) : null;
};

const readUtf8 = hasNativeStrings
  ? (bytes, start, end) => utf8Slice.call(bytes, start, end)
  : browser.readUtf8;
const writeUtf8 =
  typeof utf8Write === 'function'
    ? (bytes, text, start) => utf8Write.call(bytes, text, start)
    : browser.writeUtf8;
const writeUtf16 = hasNativeStrings
  ? (bytes, text, start) => ucs2Write.call(bytes, text, start)
  : browser.writeUtf16;
const readUtf16 = hasNativeStrings
  ? (bytes, start, end) => ucs2Slice.call(bytes, start, end)
  : browser.readUtf16;

module.exports = { toBase64, fromBase64, readUtf8, writeUtf8, writeUtf16, readUtf16 };
