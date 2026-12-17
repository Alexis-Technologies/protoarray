// The byte writer and reader of the binary wire (../binary.js): a growable
// Uint8Array behind a DataView, little-endian; LEB128 varints exact over the
// safe integers (zigzag for the signed ones, the sign in the low bit, so no
// double past 2^53 is ever formed); a string behind its doubled length, whose
// low bit says its form, UTF-8 or UTF-16LE: a short one is written and read
// by a loop, a long one as UTF-16 through the runtime twin, the engine's own
// form copied rather than transcoded, or as UTF-8 where the writer was asked
// for it and it is no longer. One writer and one reader per schema, reset on
// each message; a schema reached through a slot writes and reads through the
// root's.
//
// The reader checks little on its own: the backends check the bounds before
// a fixed-size read and after a varint. A varint of more than eight bytes (no
// value of the wire takes more) ends past the message, so that check refuses
// it; a string or a byte array whose length runs past the message, and an
// odd length of UTF-16, read as undefined. The writer's loops end after ten
// bytes whatever they are given, so a value with no form (an infinity) can
// corrupt a message but not hang the writer; the backends refuse such values
// before they get here.
//
// The module is a closed function of the runtime twin, run once: nothing in
// it reaches outside, so a standalone module can embed its source.

// oxlint-disable-next-line max-lines-per-function
const kernel = (runtime) => {
  const { readUtf8, writeUtf8, writeUtf16, readUtf16 } = runtime;

  // A string of up to this many characters is written by a loop as UTF-8 (at
  // three bytes a character its doubled length still fits one varint byte);
  // a longer one as UTF-16 through the runtime. Measured on Node 24: the loop
  // wins up to about 24 characters, the runtime's call past them.
  const SHORT_CHARS = 21;
  // UTF-8 of up to this many bytes is read by a loop a character at a time;
  // up to MEDIUM_BYTES bytes that begin with a non-ASCII byte by a loop into the
  // character codes; anything else through the runtime, whose call costs
  // about as much as the loop over 8 ASCII bytes or 64 bytes of two-byte
  // characters.
  const SMALL_BYTES = 8;
  const MEDIUM_BYTES = 64;

  // The string of the UTF-8 between two positions, its character codes joined
  // at once: for short text, cheaper than a call into the runtime. The writer
  // always produces well-formed UTF-8; bytes that are not (a corrupted message,
  // or one made to read differently here than elsewhere) are left to the
  // runtime's decoder, whose replacement characters they read as at any other
  // length. The loops gather what is wrong and look at it once, after them: a
  // branch per byte cost the `strings` scenario of `pnpm bench:compare` 9% of
  // its decode, this nothing. A sequence the end cuts runs past it, into the
  // next field or past the message, and is one of the things wrong.

  // Text with a character of three or four bytes, which decodeUtf8 meets.
  const decodeWide = (bytes, start, end) => {
    const codes = [];
    let broken = 0;
    let i = start;
    while (i < end) {
      const byte = bytes[i++];
      if (byte < 0x80) {
        codes.push(byte);
        continue;
      }
      const second = bytes[i++];
      broken |= (second & 0xc0) ^ 0x80;
      if (byte < 0xe0) {
        // Below 0xc2 is a continuation byte, or two bytes for what takes one.
        if (byte < 0xc2) broken = 1;
        codes.push(((byte & 0x1f) << 6) | (second & 0x3f));
        continue;
      }
      const third = bytes[i++];
      broken |= (third & 0xc0) ^ 0x80;
      if (byte < 0xf0) {
        const code = ((byte & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
        // Three bytes for what takes fewer, or a surrogate.
        if (code < 0x800 || (code & 0xf800) === 0xd800) broken = 1;
        codes.push(code);
        continue;
      }
      const fourth = bytes[i++];
      broken |= (fourth & 0xc0) ^ 0x80;
      const codePoint =
        ((byte & 0x0f) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f);
      // Four bytes for what takes fewer, or past the last code point.
      if (codePoint < 0x10000 || codePoint > 0x10ffff) broken = 1;
      codes.push(0xd800 + ((codePoint - 0x10000) >> 10), 0xdc00 + ((codePoint - 0x10000) & 0x3ff));
    }
    if (broken !== 0 || i !== end) return readUtf8(bytes, start, end);
    return String.fromCharCode.apply(null, codes);
  };

  // Characters of one and two bytes. A continuation byte with its mark taken
  // off is six bits, and a lead byte over 0xc2 (the least there is) five: a
  // seventh bit, or a sign, in what they gather is a byte out of place.
  const decodeUtf8 = (bytes, start, end) => {
    const codes = [];
    let gathered = 0;
    let i = start;
    while (i < end) {
      const byte = bytes[i++];
      if (byte < 0x80) {
        codes.push(byte);
        continue;
      }
      if (byte >= 0xe0) return decodeWide(bytes, start, end);
      const bits = bytes[i++] ^ 0x80;
      gathered |= bits | (byte - 0xc2);
      codes.push(((byte & 0x1f) << 6) | bits);
    }
    if (gathered >>> 6 !== 0 || i !== end) return readUtf8(bytes, start, end);
    return String.fromCharCode.apply(null, codes);
  };

  // The bytes of an unsigned varint of `value`.
  const uvarSize = (value) => {
    let size = 1;
    for (let rest = value; rest >= 0x80; rest = Math.floor(rest / 0x80)) size++;
    return size;
  };

  // Whether the engine tells a lone surrogate itself (ES2024; not Node.js 18).
  const hasWellFormed = typeof String.prototype.isWellFormed === 'function';

  // The bytes of a string in UTF-8, or -1 for one that holds a lone
  // surrogate, which UTF-8 has no form for: what a writer counts first where
  // the engine has no check of its own.
  const utf8Size = (text) => {
    let size = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) size += 1;
      else if (code < 0x800) size += 2;
      else if (code < 0xd800 || code >= 0xe000) size += 3;
      else {
        if (code >= 0xdc00 || (text.charCodeAt(i + 1) & 0xfc00) !== 0xdc00) return -1;
        i++;
        size += 4;
      }
    }
    return size;
  };

  // A writer starts with a small buffer and doubles it as a message needs;
  // one grown past RETAIN_BYTES is let go after the message, so a rare large one
  // does not pin its memory for the life of the schema the writer is kept on.
  const INITIAL_BYTES = 1024;
  const RETAIN_BYTES = 1 << 20;

  // `isUtf8`: a string past SHORT_CHARS is written as UTF-8 where that is no
  // longer than UTF-16 (the schema's `strings: 'utf8'`): half the bytes for
  // ASCII, fewer for text in a two-byte script with its spaces and digits. A
  // reader reads either form at any length, so only the writer chooses.
  class Writer {
    constructor(isUtf8 = false) {
      this.bytes = new Uint8Array(INITIAL_BYTES);
      this.view = new DataView(this.bytes.buffer);
      this.pos = 0;
      this.isUtf8 = isUtf8;
    }

    reset() {
      this.pos = 0;
    }

    // Room for `needed` more bytes; the buffer and its view are replaced when it
    // grows, so a caller reads them again after any write.
    ensure(needed) {
      if (this.pos + needed <= this.bytes.length) return;
      let size = this.bytes.length * 2;
      while (size < this.pos + needed) size *= 2;
      const bytes = new Uint8Array(size);
      bytes.set(this.bytes);
      this.bytes = bytes;
      this.view = new DataView(bytes.buffer);
    }

    u8(byte) {
      this.ensure(1);
      this.bytes[this.pos++] = byte;
    }

    f64(value) {
      this.ensure(8);
      this.view.setFloat64(this.pos, value, true);
      this.pos += 8;
    }

    // Unsigned LEB128 of an integer up to 2^53: bit operations while it fits
    // 31 bits, arithmetic above. Ten bytes at most, so the loop ends on any
    // value (an infinity would never leave it): the backends refuse what has
    // no form before it is written.
    uvar(value) {
      this.ensure(10);
      const bytes = this.bytes;
      let pos = this.pos;
      const stop = pos + 9;
      while (value >= 0x80 && pos < stop) {
        if (value < 0x80000000) {
          bytes[pos++] = (value & 0x7f) | 0x80;
          value >>>= 7;
        } else {
          bytes[pos++] = (value % 0x80) | 0x80;
          value = Math.floor(value / 0x80);
        }
      }
      bytes[pos++] = value;
      this.pos = pos;
    }

    // Zigzag LEB128 (the sign in the low bit, the magnitude above it), written
    // from the sign and the magnitude without forming 2n, which a double past
    // 2^52 would round: exact over the safe integers. The low six bits of the
    // magnitude are exact for any integer (ToInt32 keeps them); the rest is
    // shifted by arithmetic once it leaves 31 bits.
    svar(value) {
      this.ensure(10);
      const bytes = this.bytes;
      let pos = this.pos;
      const stop = pos + 9;
      let sign = 0;
      let magnitude = value;
      if (value < 0) {
        sign = 1;
        magnitude = -value - 1;
      }
      if (magnitude < 0x40) {
        bytes[pos++] = (magnitude << 1) | sign;
        this.pos = pos;
        return;
      }
      bytes[pos++] = ((magnitude & 0x3f) << 1) | sign | 0x80;
      magnitude = magnitude < 0x80000000 ? magnitude >>> 6 : Math.floor(magnitude / 0x40);
      while (magnitude >= 0x80 && pos < stop) {
        if (magnitude < 0x80000000) {
          bytes[pos++] = (magnitude & 0x7f) | 0x80;
          magnitude >>>= 7;
        } else {
          bytes[pos++] = (magnitude % 0x80) | 0x80;
          magnitude = Math.floor(magnitude / 0x80);
        }
      }
      bytes[pos++] = magnitude;
      this.pos = pos;
    }

    // The words of a flags mask past 31 names: `count` varints, a lone number
    // being the first word with the rest clear.
    words(mask, count) {
      if (typeof mask === 'number') {
        this.uvar(mask);
        for (let i = 1; i < count; i++) this.uvar(0);
        return;
      }
      for (let i = 0; i < count; i++) this.uvar(i < mask.length ? mask[i] : 0);
    }

    // A short string is written a character at a time as UTF-8, the path
    // every binary codec in JavaScript has, unless it holds a lone surrogate,
    // which UTF-8 has no form for: then as UTF-16 like a long one, so every
    // string comes back as it was. A long one goes through the runtime as
    // UTF-16, behind its doubled byte length with the form bit set, or as
    // UTF-8 where the writer is asked for it and it has a form no longer.
    string(text) {
      const length = text.length;
      if (length <= SHORT_CHARS) {
        this.ensure(1 + length * 3);
        const bytes = this.bytes;
        const start = this.pos + 1;
        let pos = start;
        for (let i = 0; i < length; i++) {
          let code = text.charCodeAt(i);
          if (code < 0x80) {
            bytes[pos++] = code;
            continue;
          }
          if (code < 0x800) {
            bytes[pos++] = 0xc0 | (code >> 6);
            bytes[pos++] = 0x80 | (code & 0x3f);
            continue;
          }
          if (code >= 0xd800 && code < 0xe000) {
            const nextCode = i + 1 < length ? text.charCodeAt(i + 1) : 0;
            if (code >= 0xdc00 || (nextCode & 0xfc00) !== 0xdc00) {
              this.utf16(text, start);
              return;
            }
            i++;
            code = 0x10000 + ((code & 0x3ff) << 10) + (nextCode & 0x3ff);
            bytes[pos++] = 0xf0 | (code >> 18);
            bytes[pos++] = 0x80 | ((code >> 12) & 0x3f);
            bytes[pos++] = 0x80 | ((code >> 6) & 0x3f);
            bytes[pos++] = 0x80 | (code & 0x3f);
            continue;
          }
          bytes[pos++] = 0xe0 | (code >> 12);
          bytes[pos++] = 0x80 | ((code >> 6) & 0x3f);
          bytes[pos++] = 0x80 | (code & 0x3f);
        }
        bytes[this.pos] = (pos - start) << 1;
        this.pos = pos;
        return;
      }
      if (this.isUtf8 && this.utf8(text)) return;
      const size = length * 2;
      this.uvar(size * 2 + 1);
      this.ensure(size);
      writeUtf16(this.bytes, text, this.pos);
      this.pos += size;
    }

    // A long string as UTF-8, behind its doubled byte length. False, with
    // nothing written, for one UTF-8 takes more bytes for than UTF-16 (three
    // a character: Chinese, Japanese, Thai) or has no form for (a lone
    // surrogate).
    utf8(text) {
      const { length } = text;
      const limit = length * 2;
      if (!hasWellFormed) {
        const size = utf8Size(text);
        if (size < 0 || size > limit) return false;
        this.uvar(size * 2);
        this.ensure(size);
        writeUtf8(this.bytes, text, this.pos);
        this.pos += size;
        return true;
      }
      if (!text.isWellFormed()) return false;
      // The length goes first and is known last: the text is written after
      // room for the length its first character suggests (a byte a character
      // for ASCII, two for the rest) and moved where that was wrong. Guessed,
      // not taken for the longest, since most long strings are ASCII: a uuid
      // moved by a byte took 45 ns, left where it is 31.
      const room = uvarSize(length * (text.charCodeAt(0) < 0x80 ? 2 : 4));
      this.ensure(10 + length * 3);
      const start = this.pos + room;
      const size = writeUtf8(this.bytes, text, start);
      if (size > limit) return false;
      const prefix = uvarSize(size * 2);
      if (prefix !== room) this.bytes.copyWithin(this.pos + prefix, start, start + size);
      this.uvar(size * 2);
      this.pos += size;
      return true;
    }

    // A short string as UTF-16, at `start`, its length byte before it.
    utf16(text, start) {
      const size = text.length * 2;
      writeUtf16(this.bytes, text, start);
      this.bytes[start - 1] = (size << 1) | 1;
      this.pos = start + size;
    }

    raw(bytes) {
      this.uvar(bytes.length);
      this.ensure(bytes.length);
      this.bytes.set(bytes, this.pos);
      this.pos += bytes.length;
    }

    // A presence bitmap of `count` bits, cleared; returns where it starts, for mark.
    bitmap(count) {
      const size = (count + 7) >> 3;
      this.ensure(size);
      const start = this.pos;
      this.bytes.fill(0, start, start + size);
      this.pos += size;
      return start;
    }

    mark(start, i) {
      this.bytes[start + (i >> 3)] |= 1 << (i & 7);
    }

    // A copy: the buffer is reused, unless it grew past what is worth keeping.
    finish() {
      const out = this.bytes.slice(0, this.pos);
      if (this.bytes.length > RETAIN_BYTES) {
        this.bytes = new Uint8Array(INITIAL_BYTES);
        this.view = new DataView(this.bytes.buffer);
      }
      return out;
    }
  }

  // Making a DataView costs about as much as reading sixteen float64s
  // through one, so a message of up to COPIED_BYTES bytes (sixteen doubles at
  // most) is not given a view of its own: it is copied into a buffer of the
  // reader's, whose view is made once, and read there at the same positions.
  // A longer message gets a view of its own, made for it. Measured by the
  // `fromBinary` rows of `pnpm bench` (bench/bench.js) and the spike kept in
  // bench/results/binary.json.
  const COPIED_BYTES = 128;

  // Reset on each message; a view is made only for a codec that reads
  // numbers, so a message without them never pays for one.
  class Reader {
    constructor() {
      this.bytes = null;
      this.pos = 0;
      this.end = 0;
      this.view = null;
      this.copy = null;
      this.copied = null;
    }

    reset(bytes, hasNumbers) {
      this.bytes = bytes;
      this.pos = 0;
      this.end = bytes.length;
      if (!hasNumbers) this.view = null;
      else if (bytes.length > COPIED_BYTES) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      } else {
        if (this.copy === null) {
          this.copy = new Uint8Array(COPIED_BYTES);
          this.copied = new DataView(this.copy.buffer);
        }
        this.copy.set(bytes);
        this.view = this.copied;
      }
      return this;
    }

    // The message is let go once read: a reader kept on a schema would hold
    // the last one until the next.
    release() {
      this.bytes = null;
      this.view = null;
    }

    u8() {
      return this.bytes[this.pos++];
    }

    // One getFloat64 and nothing else: a branch here stops V8 inlining it into
    // generated code, which cost a record of 32 numbers a third of its decode
    // (the `fromBinary` rows of `pnpm bench`).
    f64() {
      const value = this.view.getFloat64(this.pos, true);
      this.pos += 8;
      return value;
    }

    // A varint truncated by the message ends on an undefined byte: the loop
    // stops and the position runs past the end, which the caller checks. One
    // of more than eight bytes ends past it too: no value of the wire takes
    // more, and past 2^56 the arithmetic would reach Infinity and NaN, which
    // no comparison of the backends refuses.
    uvar() {
      const bytes = this.bytes;
      let pos = this.pos;
      let byte = bytes[pos++];
      let value = byte & 0x7f;
      let shift = 7;
      while (byte >= 0x80) {
        if (shift === 56) {
          this.pos = this.end + 1;
          return 0;
        }
        byte = bytes[pos++];
        value = shift < 28 ? value | ((byte & 0x7f) << shift) : value + (byte & 0x7f) * 2 ** shift;
        shift += 7;
      }
      this.pos = pos;
      return value;
    }

    // The inverse of Writer.svar: the sign from the first byte, the magnitude
    // assembled without the zigzag value itself.
    svar() {
      const bytes = this.bytes;
      let pos = this.pos;
      let byte = bytes[pos++];
      const sign = byte & 1;
      let magnitude = (byte >> 1) & 0x3f;
      let shift = 6;
      while (byte >= 0x80) {
        if (shift === 55) {
          this.pos = this.end + 1;
          return 0;
        }
        byte = bytes[pos++];
        magnitude =
          shift < 25
            ? magnitude | ((byte & 0x7f) << shift)
            : magnitude + (byte & 0x7f) * 2 ** shift;
        shift += 7;
      }
      this.pos = pos;
      return sign === 1 ? -magnitude - 1 : magnitude;
    }

    // Filled by index: with push, "wide flags (70 names): fromBinary (codegen)" of
    // `pnpm bench` ran 3.2% slower (the median of eight pairs, 2026-11-25).
    words(count) {
      const out = new Array(count);
      for (let i = 0; i < count; i++) out[i] = this.uvar();
      return out;
    }

    // Undefined when the length runs past the message, or is odd for UTF-16,
    // which comes in pairs. A byte past the end reads as 0, so a truncated
    // length still ends past the message.
    string() {
      const bytes = this.bytes;
      let pos = this.pos;
      let head = bytes[pos] | 0;
      if (head < 0x80) pos++;
      else {
        head = this.uvar();
        pos = this.pos;
      }
      const form = head & 1;
      const length = (head - form) / 2;
      const end = pos + length;
      if (!(end <= this.end) || (form === 1 && (length & 1) === 1)) return undefined;
      this.pos = end;
      if (form === 1) return readUtf16(bytes, pos, end);
      if (length <= SMALL_BYTES) {
        let text = '';
        for (let i = pos; i < end; i++) {
          const byte = bytes[i];
          if (byte >= 0x80) return decodeUtf8(bytes, pos, end);
          text += String.fromCharCode(byte);
        }
        return text;
      }
      if (length <= MEDIUM_BYTES && bytes[pos] >= 0x80) return decodeUtf8(bytes, pos, end);
      return readUtf8(bytes, pos, end);
    }

    // A copy: a view would keep the whole message alive. Undefined when the
    // length runs past the message.
    raw() {
      const length = this.uvar();
      const end = this.pos + length;
      if (!(end <= this.end)) return undefined;
      const out = new Uint8Array(this.bytes.subarray(this.pos, end));
      this.pos = end;
      return out;
    }
  }

  return { Writer, Reader };
};

const wire = kernel(require('../runtime/node.js'));

module.exports = { Writer: wire.Writer, Reader: wire.Reader, kernel };
