// The no-eval backend: the plan compiles into composed closures. It runs where
// `new Function` is unavailable (CSP without unsafe-eval, edge runtimes) and
// is the reference the codegen backend is checked against in the test suite.

const { expectedOf, fail, nest, refuse, step } = require('./errors.js');
const { WORD_BITS, literal, isMap, listOf, put, member } = require('./types.js');

// Paths are passed as a key or an element index and only formatted on error.
const at = (path) => (typeof path === 'number' ? `[${path}]` : path);
// A dictionary's key is the payload's: formatted as member writes it.
const keyAt = (key) => member('', key);

// A scalar slot as a function of a non-null value, or null when the value
// travels as it is. A list of differences (`isEncodeChecked`) checks its values
// whatever `validate` says, since only integers have exact differences; it
// knows its own path (a key or an index, formatted only on error).
const scalarEncoder = (node, path) => {
  const { pack, checkedPack, code, expected } = node;
  if (node.isEncodeChecked !== true) return pack;
  return (value) => {
    const wire = checkedPack(value);
    if (wire === undefined) refuse(code, at(path), expected);
    return wire;
  };
};

// The branch a tag belongs to: tags run through the branches in order.
const branchOf = (node) => {
  const out = [];
  const { branches } = node;
  for (let b = 0; b < branches.length; b++) {
    for (let i = 0; i < branches[b].count; i++) out.push(b);
  }
  return out;
};

// The codecs of a union's branches, null for a branch the reader has no
// values of (Schema.resolve).
const branchCodecs = (node, codecOf) => {
  const out = [];
  const { branches } = node;
  for (let b = 0; b < branches.length; b++) {
    out.push(branches[b].node === null ? null : codecOf(branches[b].node));
  }
  return out;
};

// One build: every codec it makes reads its options and the codecs made before.
// oxlint-disable-next-line max-lines-per-function
const build = (plan, options) => {
  // Whether the wire is checked on decode. The values given to encode are
  // trusted: checking them is metaschema's (`check`, `parse`).
  const { validate } = options;

  // One element of a map or a dictionary: null, its own wire form or a throw
  // with its path (an index or a key, formatted on error).
  const elementEncoder = (node, format = at) => {
    const encode = node.kind === 'scalar' ? scalarEncoder(node, '') : encoder(node);
    return (value, path) => {
      if (value === undefined || value === null) return null;
      if (encode === null) return value;
      try {
        return encode(value);
      } catch (error) {
        throw nest(error, format(path));
      }
    };
  };

  // Encoders of everything but scalars take a non-null value. A slot (a
  // reference by name or an embedded schema) is called as it is.
  const encoder = (node) => {
    if (node.slot !== undefined) return (value) => node.slot.codec.encode(value);
    if (node.kind === 'struct') return structEncoder(node);
    if (node.kind === 'union') return unionEncoder(node);
    if (node.kind === 'tuple') return tupleEncoder(node);
    if (node.kind === 'map') return mapEncoder(node);
    if (node.kind === 'dict') return dictEncoder(node);
    const { item } = node;
    // Identity items travel in the same array.
    const encode = item.kind === 'scalar' ? scalarEncoder(item, '') : encoder(item);
    const isSet = node.container === 'set';
    return (input) => {
      // A Set travels as the array of its elements; an array is taken as it is.
      const list = isSet && !Array.isArray(input) ? listOf(input) : input;
      if (list === undefined) refuse('set', '');
      if (!Array.isArray(list)) refuse('array', '');
      if (encode === null) return list;
      const count = list.length;
      // Filled by index (bench/arrays.js, "closures: 64 dates :: encode": 3.99M
      // ops/sec against 3.33M with push; "64 records": 465k against 386k).
      // oxlint-disable-next-line unicorn/no-new-array
      const out = new Array(count);
      for (let i = 0; i < count; i++) {
        const value = list[i];
        if (value === undefined || value === null) out[i] = null;
        else {
          try {
            out[i] = encode(value);
          } catch (error) {
            throw nest(error, `[${i}]`);
          }
        }
      }
      return out;
    };
  };

  // A scalar element knows its own path; any other one is nested on error.
  const tupleElement = (item, i) => {
    if (item.node.kind === 'scalar') return scalarEncoder(item.node, i);
    const encode = encoder(item.node);
    return (value) => {
      try {
        return encode(value);
      } catch (error) {
        throw nest(error, `[${i}]`);
      }
    };
  };

  const tupleEncoder = (node) => {
    const { items } = node;
    const size = items.length;
    const encoders = [];
    for (let i = 0; i < size; i++) encoders.push(tupleElement(items[i], i));
    return (list) => {
      if (!Array.isArray(list)) refuse('array', '');
      // Filled by index (bench/arrays.js, "closures: 64 tuples :: encode": 2.89M
      // ops/sec against 1.26M with push).
      // oxlint-disable-next-line unicorn/no-new-array
      const out = new Array(size);
      for (let i = 0; i < size; i++) {
        const value = list[i];
        const encode = encoders[i];
        if (value === undefined || value === null) out[i] = null;
        else out[i] = encode === null ? value : encode(value);
      }
      return out;
    };
  };

  // `[k0, v0, k1, v1, …]`; an entry's path is its index, since a key may be
  // anything.
  const mapEncoder = (node) => {
    const value = elementEncoder(node.value);
    return (map) => {
      if (!isMap(map)) refuse('map', '');
      const out = [];
      let i = 0;
      for (const entry of map) {
        out.push(entry[0], value(entry[1], i));
        i++;
      }
      return out;
    };
  };

  const dictEncoder = (node) => {
    const { value } = node;
    // Identity values travel in the same object.
    const isIdentity = value.kind === 'scalar' && scalarEncoder(value, '') === null;
    const element = elementEncoder(value, keyAt);
    return (object) => {
      if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
      if (isIdentity) return object;
      const keys = Object.keys(object);
      const out = {};
      for (let i = 0; i < keys.length; i++) put(out, keys[i], element(object[keys[i]], keys[i]));
      return out;
    };
  };

  // A dense record and a sparse one get a loop each. A branch of a union has
  // a tag: it leads the wire, so every position moves one place to the right.
  const structEncoder = (node) => {
    const { tail, isSparse } = node;
    // A field only the writer has (Schema.resolve) has no key: it is null on
    // the wire.
    const { keys, paths, bits } = shapeOf(node);
    const size = keys.length;
    const lead = node.tag === undefined ? 0 : 1;
    const width = size + lead;
    const end = tail + lead;
    // Identity fields have no encoder: their value is their wire form.
    const encoders = [];
    for (let i = 0; i < size; i++) {
      const field = node.fields[i];
      const isScalar = field.node.kind === 'scalar';
      encoders.push(isScalar ? scalarEncoder(field.node, '') : encoder(field.node));
    }
    if (!isSparse) {
      return (object, tag) => {
        if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
        // Filled by index, then cut (bench/arrays.js, "closures: a record of 4 fields ::
        // encode": 26.5M ops/sec against 22.6M with push; 128 fields: 1.21M against 1.09M).
        // oxlint-disable-next-line unicorn/no-new-array
        const out = new Array(width);
        if (lead === 1) out[0] = tag;
        for (let i = 0; i < size; i++) {
          const key = keys[i];
          const value = key === null ? null : object[key];
          let wire = null;
          if (value !== undefined && value !== null) {
            const encode = encoders[i];
            if (encode === null) wire = value;
            else {
              try {
                wire = encode(value);
              } catch (error) {
                throw nest(error, paths[i]);
              }
            }
          }
          out[i + lead] = wire;
        }
        let length = width;
        while (length > end && out[length - 1] === null) length--;
        if (length < width) out.length = length;
        return out;
      };
    }
    // One [mask, ...present values] segment per 31 fields: `start` is where
    // the current mask goes, `keep` where the last segment with something in
    // it ends (the first one is always kept), `boundary` the field that opens
    // the next segment.
    return (object) => {
      if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
      const out = [0];
      let mask = 0;
      let start = 0;
      let keep = 0;
      let boundary = WORD_BITS;
      for (let i = 0; i < size; i++) {
        if (i === boundary) {
          out[start] = mask;
          if (start === 0 || mask !== 0) keep = out.length;
          start = out.length;
          out.push(0);
          mask = 0;
          boundary += WORD_BITS;
        }
        const key = keys[i];
        const value = key === null ? null : object[key];
        if (value === undefined || value === null) continue;
        const encode = encoders[i];
        let wire = value;
        if (encode !== null) {
          try {
            wire = encode(value);
          } catch (error) {
            throw nest(error, paths[i]);
          }
          if (wire === null) continue;
        }
        mask |= bits[i];
        out.push(wire);
      }
      out[start] = mask;
      if (start === 0 || mask !== 0) keep = out.length;
      if (keep < out.length) out.length = keep;
      return out;
    };
  };

  // A union picks its branch by the discriminator on encode and by the tag on
  // decode; either one outside the union is an error even without validation,
  // since there is no branch to fall back to.
  // A branch the reader has no values of (Schema.resolve) has no codec: its
  // tags are errors.
  const unionEncoder = (node) => {
    const { key, tag } = node;
    const where = step(key);
    const encoders = branchCodecs(node, structEncoder);
    const branches = branchOf(node);
    return (object) => {
      if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
      const index = tag.checkedPack(object[key]);
      const encode = index === undefined ? null : encoders[branches[index]];
      if (encode === null) refuse('union', where, tag.expected);
      return encode(object, index);
    };
  };

  const unionDecoder = (node) => {
    const { key, tag } = node;
    const where = step(key);
    const decoders = branchCodecs(node, structDecoder);
    const branches = branchOf(node);
    return (array, strict) => {
      if (!Array.isArray(array)) fail('structure', '', 'array');
      const index = array[0];
      const decode = tag.check(index) ? decoders[branches[index]] : null;
      if (decode === null) fail('union', where, tag.expected);
      return decode(array, strict, index);
    };
  };

  // Decoders take a non-null value and throw with a path relative to it; the
  // caller that knows the key or index re-throws through `nest`.
  const decoder = (node) => {
    if (node.kind === 'scalar') {
      const slot = slotDecoder(node, false, null);
      return (value, strict) => slot(value, '', strict);
    }
    if (node.slot !== undefined) return (value, strict) => node.slot.codec.decode(value, strict);
    if (node.kind === 'struct') return structDecoder(node);
    if (node.kind === 'union') return unionDecoder(node);
    if (node.kind === 'tuple') return tupleDecoder(node);
    if (node.kind === 'map') return mapDecoder(node);
    if (node.kind === 'dict') return dictDecoder(node);
    return arrayDecoder(node);
  };

  // What a decoder does with one wire value: store it as it is, check it
  // first, check and convert it in one call, convert it unchecked, call the
  // decoder of a nested value, or skip it (a field only the writer has). The
  // kind is decided once per slot, not once per value, and is the one source
  // of the order codegen's `convert` writes out: a converted type checks and
  // converts in one call under validation (every type with an `unpack` has a
  // `checkedUnpack`, which a test of types.js holds), an identity type is
  // checked on its own.
  const AS_IS = 0;
  const CHECKED = 1;
  const CONVERTED = 2;
  const UNCHECKED = 3;
  const NESTED = 4;
  const SKIPPED = 5;
  const kindOf = (field) => {
    if (field.key === null) return SKIPPED;
    const { node } = field;
    if (node.kind !== 'scalar') return NESTED;
    if (validate.decode && node.checkedUnpack !== undefined) return CONVERTED;
    if (node.unpack !== null) return UNCHECKED;
    return validate.decode && node.check !== null ? CHECKED : AS_IS;
  };
  const readerOf = (field, kind) => {
    const { node } = field;
    if (kind === NESTED) return decoder(node);
    if (kind === CHECKED) return node.check;
    if (kind === CONVERTED) return node.checkedUnpack;
    return kind === UNCHECKED ? node.unpack : null;
  };

  // One slot (a tuple's element, a collection's item, a map's or a
  // dictionary's value): nullish → required check or default; otherwise what
  // its kind says, with the path prefixed on an error.
  const slotDecoder = (node, isRequired, defaultValue, format = at) => {
    const field = { key: '', node };
    const kind = kindOf(field);
    const read = readerOf(field, kind);
    return (value, path, strict) => {
      if (value === undefined || value === null) {
        if (isRequired && validate.decode) fail('required', format(path));
        return defaultValue;
      }
      if (kind === AS_IS) return value;
      if (kind === CONVERTED) {
        const out = read(value);
        if (out === undefined) fail(node.code, format(path), node.expected);
        return out;
      }
      if (kind === CHECKED) {
        if (!read(value)) fail(node.code, format(path), node.expected);
        return value;
      }
      if (kind === UNCHECKED) return read(value);
      try {
        return read(value, strict);
      } catch (error) {
        throw nest(error, format(path));
      }
    };
  };

  // The keys of a struct, their paths on an error and the bit of each in its
  // sparse segment: computed once per node, for its encoder and its decoder.
  const shapes = new WeakMap();
  const shapeOf = (node) => {
    let shape = shapes.get(node);
    if (shape === undefined) {
      const { fields } = node;
      shape = { keys: [], paths: [], bits: new Int32Array(fields.length) };
      for (let i = 0; i < fields.length; i++) {
        const { key } = fields[i];
        shape.keys.push(key);
        shape.paths.push(key === null ? null : step(key));
        shape.bits[i] = 1 << (i % WORD_BITS);
      }
      shapes.set(node, shape);
    }
    return shape;
  };

  // Objects start as a copy of a template with every key of the schema in its
  // order and every field at its default, so each decoded record has the same
  // hidden class, as an object literal would, and a field that is missing
  // costs no store: `pnpm bench:sweep` measures the copy per field against
  // keyed stores, and `wide object (128 fields)` of `pnpm bench` the template
  // past 128 keys. The loop reads each field by its kind, with one direct
  // call for a nested value; codegen writes the same steps out per field.
  const structDecoder = (node) => {
    const { isSparse, tag, fields, extras } = node;
    const { keys, paths, bits } = shapeOf(node);
    const size = keys.length;
    const lead = tag === undefined ? 0 : 1;
    const kinds = new Uint8Array(size);
    const readers = [];
    const requiredAt = [];
    const codes = [];
    const expecteds = [];
    for (let i = 0; i < size; i++) {
      const field = fields[i];
      kinds[i] = kindOf(field);
      readers.push(readerOf(field, kinds[i]));
      requiredAt.push(field.isRequired && validate.decode);
      codes.push(field.node.code);
      expecteds.push(field.node.expected);
    }
    // A branch's template has every key of the branch, its discriminator too;
    // a resolved record's has the reader's keys in its order, with the
    // reader's fields the writer does not have at their defaults.
    const order = node.order === undefined ? keys : node.order;
    const template = literal(lead === 0 ? order : tag.keys, null);
    for (let i = 0; i < size; i++) {
      if (fields[i].key !== null) put(template, fields[i].key, fields[i].defaultValue);
    }
    if (extras !== undefined) {
      for (let i = 0; i < extras.length; i++) template[extras[i].key] = extras[i].defaultValue;
    }
    return (array, strict, index) => {
      if (!Array.isArray(array)) fail('structure', '', 'array');
      const { length } = array;
      const object = { ...template };
      if (lead === 1) object[tag.key] = tag.values[index];
      if (!isSparse && strict && length > size + lead) fail('extra', '');
      let mask = 0;
      let next = 0;
      // The field that opens the next sparse segment: the first mask is
      // required, a later segment may be missing.
      let boundary = 0;
      for (let i = 0; i < size; i++) {
        let value = null;
        if (!isSparse) value = i + lead < length ? array[i + lead] : null;
        else {
          if (i === boundary) {
            mask = i === 0 || next < length ? array[next++] : 0;
            if (typeof mask !== 'number' || (mask | 0) !== mask || mask < 0) {
              fail('structure', '', 'mask');
            }
            boundary += WORD_BITS;
          }
          value = (mask & bits[i]) !== 0 ? array[next++] : null;
        }
        const kind = kinds[i];
        if (kind === SKIPPED) continue;
        if (value === undefined || value === null) {
          if (requiredAt[i]) fail('required', paths[i]);
          continue;
        }
        if (kind === AS_IS) object[keys[i]] = value;
        else if (kind === CONVERTED) {
          const out = readers[i](value);
          if (out === undefined) fail(codes[i], paths[i], expecteds[i]);
          object[keys[i]] = out;
        } else if (kind === CHECKED) {
          if (!readers[i](value)) fail(codes[i], paths[i], expecteds[i]);
          object[keys[i]] = value;
        } else if (kind === UNCHECKED) object[keys[i]] = readers[i](value);
        else {
          try {
            object[keys[i]] = readers[i](value, strict);
          } catch (error) {
            throw nest(error, paths[i]);
          }
        }
      }
      if (isSparse && strict && next !== length) fail('extra', '');
      return object;
    };
  };

  // An element the reader does not have (Schema.resolve) is not read; the
  // reader's elements the writer does not have follow at their defaults.
  const tupleDecoder = (node) => {
    const { items } = node;
    const size = items.length;
    const slots = [];
    let read = 0;
    for (let i = 0; i < size; i++) {
      const item = items[i];
      slots.push(slotDecoder(item.node, item.isRequired, item.defaultValue));
      if (item.isSkipped !== true) read++;
    }
    const extras = [];
    if (node.extras !== undefined) {
      for (let i = 0; i < node.extras.length; i++) extras.push(node.extras[i].defaultValue);
    }
    return (array, strict) => {
      if (!Array.isArray(array)) fail('structure', '', 'array');
      if (validate.decode && array.length !== size) fail('structure', '', 'length');
      // Filled by index (bench/arrays.js, "closures: 64 tuples :: decode": 514k
      // ops/sec against 465k with push).
      // oxlint-disable-next-line unicorn/no-new-array
      const out = new Array(read + extras.length);
      for (let i = 0; i < read; i++) out[i] = slots[i](array[i], i, strict);
      for (let i = 0; i < extras.length; i++) out[read + i] = extras[i];
      return out;
    };
  };

  // One element of a collection: the required check, then its slot.
  const elementDecoder = (node, isRequired, format = at) => {
    const slot = slotDecoder(node, false, null, format);
    const isNullType = isRequired && validate.decode;
    const expected = expectedOf(node);
    return (value, path, strict) => {
      if (value !== undefined && value !== null) return slot(value, path, strict);
      if (isNullType) fail('type', format(path), expected);
      return null;
    };
  };

  const arrayDecoder = (node) => {
    const { item } = node;
    const isIdentity = item.kind === 'scalar' && item.pack === null;
    const isRequired = node.isItemRequired && validate.decode;
    const isSet = node.container === 'set';
    if (isIdentity && !isRequired && (!validate.decode || item.check === null)) {
      return (array) => {
        if (!Array.isArray(array)) fail('structure', '', 'array');
        return isSet ? new Set(array) : array;
      };
    }
    const element = elementDecoder(item, node.isItemRequired);
    return (array, strict) => {
      if (!Array.isArray(array)) fail('structure', '', 'array');
      const count = array.length;
      const out = isIdentity ? array : [];
      for (let i = 0; i < count; i++) {
        const decoded = element(array[i], i, strict);
        if (!isIdentity) out.push(decoded);
      }
      return isSet ? new Set(out) : out;
    };
  };

  const mapDecoder = (node) => {
    const value = elementDecoder(node.value, node.isValueRequired);
    const { key } = node;
    const check = validate.decode ? key.check : null;
    return (array, strict) => {
      if (!Array.isArray(array)) fail('structure', '', 'array');
      const count = array.length;
      if (count % 2 !== 0) fail('structure', '', 'length');
      const out = new Map();
      for (let i = 0; i < count; i += 2) {
        const k = array[i];
        if (check !== null && !check(k)) fail(key.code, at(i / 2), key.expected);
        out.set(k, value(array[i + 1], i / 2, strict));
      }
      return out;
    };
  };

  const dictDecoder = (node) => {
    const { value } = node;
    const isIdentity = value.kind === 'scalar' && value.pack === null;
    const isRequired = node.isValueRequired && validate.decode;
    const isPassedThrough = isIdentity && !isRequired && (!validate.decode || value.check === null);
    const element = elementDecoder(value, node.isValueRequired, keyAt);
    return (object, strict) => {
      if (object === null || typeof object !== 'object' || Array.isArray(object)) {
        fail('structure', '', 'object');
      }
      if (isPassedThrough) return object;
      const keys = Object.keys(object);
      const out = isIdentity ? object : {};
      for (let i = 0; i < keys.length; i++) {
        const decoded = element(object[keys[i]], keys[i], strict);
        if (!isIdentity) put(out, keys[i], decoded);
      }
      return out;
    };
  };

  const encode = plan.kind === 'scalar' ? scalarEncoder(plan, '') : encoder(plan);
  const decode = decoder(plan);
  const isScalarRoot = plan.kind === 'scalar';
  const isRequiredOut = isScalarRoot && plan.isRequired && validate.decode;
  return {
    encode: (value) => {
      if (value === undefined || value === null) return null;
      return encode === null ? value : encode(value);
    },
    decode: (value, strict) => {
      if (!isScalarRoot || (value !== undefined && value !== null)) return decode(value, strict);
      if (isRequiredOut) fail('required', '');
      return null;
    },
  };
};

module.exports = { build };
