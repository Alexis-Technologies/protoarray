// Browser twin of ./node.js, mapped in by the package.json `browser` field:
// the same interface over Uint8Array's own base64 where the platform has it,
// btoa and atob elsewhere, and over TextDecoder for the strings of the binary
// wire. Everything is looked up on each call, not at load, so the module loads
// in any realm.

const kernel = () => {
  // Characters per String.fromCharCode call, below any engine's argument limit.
  const CHUNK_CHARS = 0x8000;

  const toBase64 = (bytes) => {
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK_CHARS) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK_CHARS));
    }
    return btoa(binary);
  };

  const decode = (text) => {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  };

  // The bytes of canonical base64, or null, as in ./node.js: both decoders here
  // forgive whitespace and missing padding, so the text must encode back to
  // itself. A missing atob is the platform's problem, not the data's.
  const fromBase64 = (text) => {
    let bytes = null;
    try {
      bytes = decode(text);
    } catch (error) {
      if (error instanceof ReferenceError) throw error;
      return null;
    }
    return toBase64(bytes) === text ? bytes : null;
  };

  // The strings of the binary wire. `start` has room for two bytes a
  // character; a write gives the bytes written. The decoder is made on first
  // use, not at load, and keeps a byte order mark, as Buffer's decoder does:
  // the two twins read the same bytes as the same string. The platform has
  // no UTF-16 encoder, and its decoder replaces a lone surrogate, which the
  // wire keeps: loops do both, the read in chunks below any engine's
  // argument limit.
  let decoder = null;
  const readUtf8 = (bytes, start, end) => {
    if (decoder === null) decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    return decoder.decode(bytes.subarray(start, end));
  };
  // A well-formed string's UTF-8 (the writer leaves a lone surrogate to
  // UTF-16), into the room the writer measured for it.
  let encoder = null;
  const writeUtf8 = (bytes, text, start) => {
    if (encoder === null) encoder = new TextEncoder();
    return encoder.encodeInto(text, bytes.subarray(start)).written;
  };
  const writeUtf16 = (bytes, text, start) => {
    let pos = start;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      bytes[pos++] = code & 0xff;
      bytes[pos++] = code >> 8;
    }
    return pos - start;
  };
  const readUtf16 = (bytes, start, end) => {
    // Filled by index (bench/arrays.js, "browser twin: 1000 characters of UTF-16":
    // 476k ops/sec against 319k with push).
    const units = new Array((end - start) >> 1);
    for (let i = 0, pos = start; pos < end; i++, pos += 2) {
      units[i] = bytes[pos] | (bytes[pos + 1] << 8);
    }
    let text = '';
    for (let i = 0; i < units.length; i += CHUNK_CHARS) {
      text += String.fromCharCode.apply(null, units.slice(i, i + CHUNK_CHARS));
    }
    return text;
  };

  return { toBase64, fromBase64, readUtf8, writeUtf8, writeUtf16, readUtf16 };
};

const runtime = kernel();

module.exports = {
  toBase64: runtime.toBase64,
  fromBase64: runtime.fromBase64,
  readUtf8: runtime.readUtf8,
  writeUtf8: runtime.writeUtf8,
  writeUtf16: runtime.writeUtf16,
  readUtf16: runtime.readUtf16,
};
// The closed function itself, for standalone.js to embed; not enumerable, so
// the twins still show the same keys.
Object.defineProperty(module.exports, 'kernel', { value: kernel });
