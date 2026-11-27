// The no-eval backend of the binary wire: the plan compiles into composed
// closures that write and read the bytes ./generate.js describes, with the
// same errors on the same paths. It runs where `new Function` is unavailable
// and is the reference the generated backend is checked against in the test
// suite. Paths are formatted only on error: a scalar throws with a path of
// its own level, and each level that knows its key or index nests it. A plan
// from Schema.resolve is read and written as ./generate.js describes.

const { expectedOf, fail, nest, refuse, step } = require('../errors.js');
const { literal, isBytes, isMap, listOf, put, member } = require('../types.js');
const { byteTag, wordsOf, isInHeader, wireOf, isDroppedBit } = require('./inspect.js');

// A call of `fn` whose error gets `path` prepended.
const nested = (codec, path) => (a, b) => {
  try {
    return codec(a, b);
  } catch (error) {
    throw nest(error, path);
  }
};

// The wire form of a non-null value, null when nothing travels (what
// ready() gives in generate.js): a converted scalar is packed first, a
// decimal past the safe integers refused.
const packer = (node) => {
  if (node.kind !== 'scalar' || node.pack === null) return null;
  if (node.type === 'null') return () => null;
  // A bridge (Schema.resolve) packs the reader's value into the writer's form.
  if (node.writer !== undefined) return node.pack;
  if (node.type === 'bigint' || node.type === 'bytes') return null;
  const { pack } = node;
  if (node.isEncodeChecked !== true) return pack;
  return (value) => {
    const wire = pack(value);
    if (wire === undefined) refuse(node.code, '', expectedOf(node));
    return wire;
  };
};

const valueOf = (node) => {
  const pack = packer(node);
  return pack === null
    ? (value) => value
    : (value) => (value === undefined || value === null ? null : pack(value));
};

// A string slot holds a string and a bytes slot a Uint8Array: the binary
// wire has no form for anything else, where the text wire carries it as is.
const writeString = (writer, value) => {
  if (typeof value !== 'string') refuse('type', '', 'string');
  writer.string(value);
};

const scalarWriter = (node) => {
  // A bridge writes the writer's form; a value the reader drops never travels.
  if (node.writer !== undefined && node.type !== 'null') return scalarWriter(node.writer);
  if (node.decimals !== undefined) return (writer, value) => writer.svar(value);
  switch (node.type) {
    case 'number':
      return (writer, value) => writer.f64(value);
    case 'integer':
      // Only a safe integer has a form: an infinity or a fraction would read
      // back as another number (the writer's loop ends on any value).
      return (writer, value) => {
        if (!Number.isSafeInteger(value)) refuse('type', '', 'integer');
        writer.svar(value);
      };
    case 'date':
      return (writer, value) => writer.svar(value);
    case 'boolean':
      return (writer, value) => writer.u8(value ? 1 : 0);
    case 'string':
      return writeString;
    case 'enum':
      return byteTag(node)
        ? (writer, value) => writer.u8(value)
        : (writer, value) => writer.uvar(value);
    case 'flags': {
      const words = wordsOf(node);
      return words === 1
        ? (writer, value) => writer.uvar(value)
        : (writer, value) => writer.words(value, words);
    }
    case 'bytes':
      return (writer, value) => {
        if (!isBytes(value)) refuse('type', '', 'bytes');
        writer.raw(value);
      };
    case 'bigint':
      // String(), as the generated code writes it: a symbol, which encode
      // trusts as any value, has no template literal text.
      return (writer, value) => writer.string(String(value));
    case 'json':
      // A value JSON has no text for (a function) travels as null, as on
      // the text wire.
      return (writer, value) => {
        const text = JSON.stringify(value);
        writer.string(text === undefined ? 'null' : text);
      };
    default:
      return () => {};
  }
};

// The checks of the generated backend: the structure of the wire in every
// mode, the values behind `validate`; a scalar's path is its own level's.
const length = () => fail('structure', '', 'length');
const truncated = (reader) => {
  if (reader.pos > reader.end) length();
};

// The text of a string slot, which must fit the message.
const text = (reader) => {
  const string = reader.string();
  if (string === undefined) length();
  return string;
};

const bit = (reader, start, i) => (reader.bytes[start + (i >> 3)] & (1 << (i & 7))) !== 0;

// The branch a tag belongs to: tags run through the branches in order. A
// branch the reader has no values of (Schema.resolve) has none: its tags
// are errors.
const branchOf = (node) => {
  const { branches } = node;
  const out = [];
  for (let b = 0; b < branches.length; b++) {
    const branch = branches[b];
    for (let i = 0; i < branch.count; i++) out.push(branch.node === null ? undefined : b);
  }
  return out;
};

const branchCodecs = (node, make) => {
  const { branches } = node;
  const out = [];
  for (let b = 0; b < branches.length; b++) {
    const branch = branches[b];
    out.push(branch.node === null ? null : make(branch.node));
  }
  return out;
};

// An element of a collection: its path is its index, formatted on error.
const indexed = (codec) => (a, b, i) => {
  try {
    return codec(a, b);
  } catch (error) {
    throw nest(error, `[${i}]`);
  }
};

// A collection's count, bounded by the bytes left, of which every item
// takes at least one (a required item, a key) or a bit of the bitmap (a
// nullable item), so no count allocates past the message.
const counter = (perByte) => (reader) => {
  const count = reader.uvar();
  if (reader.pos > reader.end || count > (reader.end - reader.pos) * perByte) length();
  return count;
};

// A dictionary's value: its path is its key, as the payload spells it.
const keyed = (codec) => (a, b, k) => {
  try {
    return codec(a, b);
  } catch (error) {
    throw nest(error, member('', k));
  }
};

// The readers and writers of every kind of node call one another and share
// the build's `validate` and `context`: one builder, whatever its length.
// oxlint-disable-next-line max-lines-per-function
const build = (plan, context) => {
  const { validate } = context;

  // A read of a converted type: the raw value, then its own `checkedUnpack`
  // (types.js) under validation, its `unpack` without, as on the text wire.
  const converted = (node, raw, unpack) => {
    if (!validate) {
      return (reader) => {
        const value = raw(reader);
        truncated(reader);
        return unpack(value);
      };
    }
    const { checkedUnpack, code, expected } = node;
    return (reader) => {
      const value = raw(reader);
      truncated(reader);
      const out = checkedUnpack(value);
      if (out === undefined) fail(code, '', expected);
      return out;
    };
  };

  // A read of an integer of the wire, a safe one under validation: the varint
  // is exact over them and no further.
  const integer = (expected) => {
    if (!validate) {
      return (reader) => {
        const value = reader.svar();
        truncated(reader);
        return value;
      };
    }
    return (reader) => {
      const value = reader.svar();
      truncated(reader);
      if (!Number.isSafeInteger(value)) fail('type', '', expected);
      return value;
    };
  };

  // The text wire's form of the writer's scalar, for a bridge (Schema.resolve)
  // to convert: an enum's index, a flags mask, an integer or a string, the
  // writer types a bridge reads.
  const rawReader = (node) => {
    if (node.type === 'enum') {
      const wide = !byteTag(node);
      return (reader) => {
        const tag = wide ? reader.uvar() : reader.u8();
        truncated(reader);
        return tag;
      };
    }
    if (node.type === 'flags') {
      const words = wordsOf(node);
      const read = words === 1 ? (reader) => reader.uvar() : (reader) => reader.words(words);
      return (reader) => {
        const value = read(reader);
        truncated(reader);
        return value;
      };
    }
    // An integer and a string read as their own text form.
    return scalarReader(node);
  };

  // A resolved scalar (Schema.resolve): a value the reader drops is read in
  // the writer's form, whatever it is, and dropped; a bridge converts the
  // writer's form, checked with validation.
  const bridgedReader = (node) => {
    if (node.type === 'null') {
      const read = readerOf(node.writer);
      return (reader) => {
        read(reader);
        return null;
      };
    }
    const raw = rawReader(node.writer);
    const { unpack, checkedUnpack } = node;
    if (!validate) return (reader) => unpack(raw(reader));
    return (reader) => {
      const value = checkedUnpack(raw(reader));
      if (value === undefined) fail(node.code, '', node.expected);
      return value;
    };
  };

  // A read of an enum's index, one of the enum's under validation.
  const enumReader = (node) => {
    const { values } = node;
    const size = values.length;
    const wide = !byteTag(node);
    if (!validate) {
      return (reader) => {
        const tag = wide ? reader.uvar() : reader.u8();
        truncated(reader);
        return values[tag];
      };
    }
    return (reader) => {
      const tag = wide ? reader.uvar() : reader.u8();
      truncated(reader);
      if (!(tag < size)) fail('enum', '', node.expected);
      return values[tag];
    };
  };

  // A read of a bigint's decimal text, checked as the text wire checks it
  // under validation.
  const bigintReader = (node) => {
    if (!validate) {
      return (reader) => {
        const string = text(reader);
        try {
          return BigInt(string);
        } catch {
          return fail('type', '', 'bigint');
        }
      };
    }
    const { checkedUnpack } = node;
    return (reader) => {
      const value = checkedUnpack(text(reader));
      if (value === undefined) fail('type', '', 'bigint');
      return value;
    };
  };

  const scalarReader = (node) => {
    if (node.writer !== undefined) return bridgedReader(node);
    if (node.decimals !== undefined) {
      const scale = 10 ** node.decimals;
      const read = integer(node.expected);
      return (reader) => read(reader) / scale;
    }
    switch (node.type) {
      case 'number':
        return (reader) => {
          if (reader.pos + 8 > reader.end) length();
          return reader.f64();
        };
      case 'integer':
        return integer('integer');
      case 'date':
        return converted(
          node,
          (reader) => reader.svar(),
          (time) => new Date(time),
        );
      case 'boolean':
        if (!validate) {
          return (reader) => {
            const tag = reader.u8();
            truncated(reader);
            return tag === 1;
          };
        }
        return (reader) => {
          const tag = reader.u8();
          truncated(reader);
          if (!(tag < 2)) fail('type', '', 'boolean');
          return tag === 1;
        };
      case 'string':
        return text;
      case 'enum':
        return enumReader(node);
      case 'flags': {
        const words = wordsOf(node);
        const raw = words === 1 ? (reader) => reader.uvar() : (reader) => reader.words(words);
        return converted(node, raw, node.unpack);
      }
      case 'bytes':
        return (reader) => {
          const value = reader.raw();
          if (value === undefined) length();
          return value;
        };
      case 'bigint':
        return bigintReader(node);
      case 'json':
        return (reader) => {
          const string = text(reader);
          try {
            return JSON.parse(string);
          } catch {
            return fail('json', '');
          }
        };
      default:
        return () => null;
    }
  };

  const writerOf = (node) => {
    if (node.kind === 'scalar') return scalarWriter(node);
    if (node.slot !== undefined) {
      const entry = context.slot(node.slot);
      return (writer, value) => entry.write(writer, value);
    }
    if (node.kind === 'struct') return structWriter(node);
    if (node.kind === 'union') return unionWriter(node);
    if (node.kind === 'array') return arrayWriter(node);
    if (node.kind === 'map') return mapWriter(node);
    if (node.kind === 'dict') return dictWriter(node);
    return tupleWriter(node);
  };

  const readerOf = (node) => {
    if (node.kind === 'scalar') return scalarReader(node);
    if (node.slot !== undefined) {
      const entry = context.slot(node.slot);
      return (reader) => entry.read(reader);
    }
    if (node.kind === 'struct') return structReader(node);
    if (node.kind === 'union') return unionReader(node);
    if (node.kind === 'array') return arrayReader(node);
    if (node.kind === 'map') return mapReader(node);
    if (node.kind === 'dict') return dictReader(node);
    return tupleReader(node);
  };

  // A field's or an element's write: the value readied, then written if it
  // travels, with its key or index on the error; gives whether it travelled.
  const slotWriter = (node, path) => {
    const value = valueOf(node);
    const write = writerOf(node);
    return nested((writer, item) => {
      const x = value(item);
      if (x === undefined || x === null) return false;
      write(writer, x);
      return true;
    }, path);
  };

  // The header (a presence bit per field, then a bit per boolean field), then
  // the present fields. A union's branch is a struct without its
  // discriminator; its tag is written by the union.
  const structWriter = (node) => {
    const { fields } = node;
    const size = fields.length;
    const keys = [];
    const flagBit = [];
    // A boolean field has no writer: its value goes into the header. A field
    // only the writer has, or one the reader drops (Schema.resolve), and a
    // null field never travel.
    const writers = [];
    let flags = 0;
    for (let i = 0; i < size; i++) {
      const field = fields[i];
      keys.push(field.key);
      if (isInHeader(wireOf(field.node))) {
        flagBit.push(size + flags);
        flags++;
      } else flagBit.push(-1);
      if (field.key === null || field.node.type === 'null') writers.push(undefined);
      else if (isInHeader(field.node)) writers.push(null);
      else writers.push(slotWriter(field.node, step(field.key)));
    }
    const bytes = (size + flags + 7) >> 3;
    const isBranch = node.tag !== undefined;
    return (writer, object) => {
      if (!isBranch && (typeof object !== 'object' || Array.isArray(object))) refuse('object', '');
      const start = writer.bitmap(bytes * 8);
      for (let i = 0; i < size; i++) {
        const write = writers[i];
        if (write === undefined) continue;
        if (write === null) {
          const value = object[keys[i]];
          if (value === undefined || value === null) continue;
          writer.mark(start, i);
          if (value) writer.mark(start, flagBit[i]);
        } else if (write(writer, object[keys[i]])) writer.mark(start, i);
      }
    };
  };

  // One slot's read: the value, the default or, for a required one under
  // validation, an error with its key or index.
  const slotReader = (node, isRequired, defaultValue, path) => {
    const read = nested(readerOf(node), path);
    const missing = isRequired && validate ? () => fail('required', path) : () => defaultValue;
    return (reader, present) => (present ? read(reader) : missing());
  };

  // Objects start as a copy of a literal-shaped template, so every decoded
  // record has one hidden class.
  const structReader = (node) => {
    const { fields, extras } = node;
    const size = fields.length;
    // A field only the writer has (Schema.resolve) has no key: it is read,
    // under the writer's key on an error, and dropped.
    const keys = [];
    const flagBit = [];
    const readers = [];
    let flags = 0;
    for (let i = 0; i < size; i++) {
      const field = fields[i];
      const dropped = isDroppedBit(field.node);
      keys.push(field.key);
      // A boolean the reader drops has its bit in the header and reads as null.
      if (isInHeader(wireOf(field.node))) {
        flagBit.push(dropped ? -1 : size + flags);
        flags++;
      } else flagBit.push(-1);
      if (dropped) {
        readers.push(() => null);
        continue;
      }
      const path = step(field.key === null ? field.wire : field.key);
      readers.push(slotReader(field.node, field.isRequired, field.defaultValue, path));
    }
    const bytes = (size + flags + 7) >> 3;
    const { tag } = node;
    // A resolved record's template has the reader's keys in its order, with
    // the reader's fields the writer does not have at their defaults.
    const order = node.order === undefined ? keys : node.order;
    const template = literal(tag === undefined ? order : tag.keys, 'null');
    if (extras !== undefined) {
      for (let i = 0; i < extras.length; i++) template[extras[i].key] = extras[i].defaultValue;
    }
    return (reader, index) => {
      const start = reader.pos;
      if (start + bytes > reader.end) length();
      reader.pos = start + bytes;
      const object = { ...template };
      if (tag !== undefined) object[tag.key] = tag.values[index];
      for (let i = 0; i < size; i++) {
        const present = bit(reader, start, i);
        const flag = flagBit[i];
        const value =
          flag === -1 || !present ? readers[i](reader, present) : bit(reader, start, flag);
        if (keys[i] !== null) object[keys[i]] = value;
      }
      return object;
    };
  };

  const unionWriter = (node) => {
    const { key, tag } = node;
    const wide = !byteTag(tag);
    const writers = branchCodecs(node, structWriter);
    const branches = branchOf(node);
    return (writer, object) => {
      if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
      const index = tag.checkedPack(object[key]);
      const b = branches[index];
      if (b === undefined) refuse('union', step(key), tag.expected);
      if (wide) writer.uvar(index);
      else writer.u8(index);
      writers[b](writer, object);
    };
  };

  const unionReader = (node) => {
    const { key, tag } = node;
    const wide = !byteTag(tag);
    const readers = branchCodecs(node, structReader);
    const branches = branchOf(node);
    const where = step(key);
    return (reader) => {
      const index = wide ? reader.uvar() : reader.u8();
      if (reader.pos > reader.end) fail('structure', where, 'length');
      const b = branches[index];
      if (b === undefined) fail('union', where, tag.expected);
      return readers[b](reader, index);
    };
  };

  // The count, a bitmap when an item may be null, the items. A Set travels as
  // its elements. A null item of a list of required items has no form.
  const arrayWriter = (node) => {
    const { item } = node;
    const value = valueOf(item);
    const write = indexed(writerOf(item));
    // The wire's optionality is the writer's (Schema.resolve).
    const isNullable = !wireOf(node).isItemRequired;
    const isSet = node.container === 'set';
    const expected = expectedOf(item);
    return (writer, input) => {
      let list = input;
      if (isSet) {
        list = Array.isArray(input) ? input : listOf(input);
        if (list === undefined) refuse('set', '');
      } else if (!Array.isArray(input)) refuse('array', '');
      const count = list.length;
      writer.uvar(count);
      if (!isNullable) {
        for (let i = 0; i < count; i++) {
          const element = value(list[i]);
          if (element === undefined || element === null) refuse('type', `[${i}]`, expected);
          write(writer, element, i);
        }
        return;
      }
      const start = writer.bitmap(count);
      for (let i = 0; i < count; i++) {
        const entry = value(list[i]);
        if (entry === undefined || entry === null) continue;
        writer.mark(start, i);
        write(writer, entry, i);
      }
    };
  };

  const arrayReader = (node) => {
    const { item } = node;
    const read = indexed(readerOf(item));
    const isNullable = !wireOf(node).isItemRequired;
    const count = counter(isNullable ? 8 : 1);
    const isSet = node.container === 'set';
    // An absent item where the reader requires one (Schema.resolve) is refused
    // as a null one is on the text wire.
    const isRefused = isNullable && node.isItemRequired && validate;
    const expected = expectedOf(item);
    return (reader) => {
      const total = count(reader);
      // Filled by index to the count read (bench/arrays.js, "binary closures:
      // 64 integers :: decode": 5.63M ops/sec against 4.80M with push).
      // oxlint-disable-next-line unicorn/no-new-array
      const out = new Array(total);
      if (isNullable) {
        const start = reader.pos;
        reader.pos = start + Math.ceil(total / 8);
        for (let i = 0; i < total; i++) {
          if (bit(reader, start, i)) out[i] = read(reader, undefined, i);
          else if (isRefused) fail('type', `[${i}]`, expected);
          else out[i] = null;
        }
      } else {
        for (let i = 0; i < total; i++) out[i] = read(reader, undefined, i);
      }
      return isSet ? new Set(out) : out;
    };
  };

  // A map's or a dictionary's value: behind a presence byte when the writer
  // may omit it, as it is when the wire requires it (Schema.resolve: the
  // writer's optionality); one the reader requires is refused when absent.
  const valueWriter = (node, isRequired) => {
    const value = valueOf(node);
    const write = writerOf(node);
    const expected = expectedOf(node);
    return (writer, item) => {
      const x = value(item);
      if (isRequired) {
        if (x === undefined || x === null) refuse('type', '', expected);
        write(writer, x);
      } else if (x === undefined || x === null) writer.u8(0);
      else {
        writer.u8(1);
        write(writer, x);
      }
    };
  };

  const valueReader = (node, onWire, isRequired) => {
    const read = readerOf(node);
    if (onWire) return read;
    const isRefused = isRequired && validate;
    const expected = expectedOf(node);
    return (reader) => {
      const presence = reader.u8();
      truncated(reader);
      if (!(presence < 2)) fail('structure', '', 'presence');
      if (presence === 1) return read(reader);
      if (isRefused) fail('type', '', expected);
      return null;
    };
  };

  // The count, then each entry: its key (a string or a number) and its value.
  // An entry's path is its index, since a key may be anything.
  const mapWriter = (node) => {
    const key = node.key.type === 'string' ? writeString : (writer, k) => writer.f64(k);
    const entry = indexed((writer, pair) => {
      key(writer, pair[0]);
      value(writer, pair[1]);
    });
    const value = valueWriter(node.value, wireOf(node).isValueRequired);
    return (writer, map) => {
      if (!isMap(map)) refuse('map', '');
      writer.uvar(map.size);
      let i = 0;
      for (const pair of map) {
        entry(writer, pair, i);
        i++;
      }
    };
  };

  const mapReader = (node) => {
    const isNumeric = node.key.type !== 'string';
    const key = (reader) => {
      if (isNumeric) {
        if (reader.pos + 8 > reader.end) length();
        return reader.f64();
      }
      const k = reader.string();
      if (k === undefined) length();
      return k;
    };
    const entry = indexed((reader) => {
      const k = key(reader);
      return [k, value(reader)];
    });
    const value = valueReader(node.value, wireOf(node).isValueRequired, node.isValueRequired);
    const count = counter(1);
    return (reader) => {
      const total = count(reader);
      const out = new Map();
      for (let i = 0; i < total; i++) {
        const pair = entry(reader, undefined, i);
        out.set(pair[0], pair[1]);
      }
      return out;
    };
  };

  const dictWriter = (node) => {
    const value = keyed(valueWriter(node.value, wireOf(node).isValueRequired));
    return (writer, object) => {
      if (typeof object !== 'object' || Array.isArray(object)) refuse('object', '');
      const keys = Object.keys(object);
      writer.uvar(keys.length);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        writer.string(k);
        value(writer, object[k], k);
      }
    };
  };

  const dictReader = (node) => {
    const value = keyed(
      valueReader(node.value, wireOf(node).isValueRequired, node.isValueRequired),
    );
    const count = counter(1);
    return (reader) => {
      const total = count(reader);
      const out = {};
      for (let i = 0; i < total; i++) {
        const k = reader.string();
        if (k === undefined) length();
        put(out, k, value(reader, undefined, k));
      }
      return out;
    };
  };

  const tupleWriter = (node) => {
    const { items } = node;
    const size = items.length;
    const writers = [];
    for (let i = 0; i < size; i++) writers.push(slotWriter(items[i].node, `[${i}]`));
    return (writer, list) => {
      if (!Array.isArray(list)) refuse('array', '');
      const start = writer.bitmap(size);
      for (let i = 0; i < size; i++) if (writers[i](writer, list[i])) writer.mark(start, i);
    };
  };

  // The writer's trailing elements the reader does not have (Schema.resolve)
  // are read and dropped; the reader's elements the writer does not have
  // follow at their defaults.
  const tupleReader = (node) => {
    const { items } = node;
    const size = items.length;
    const bytes = (size + 7) >> 3;
    const readers = [];
    let read = 0;
    for (let i = 0; i < size; i++) {
      const item = items[i];
      readers.push(slotReader(item.node, item.isRequired, item.defaultValue, `[${i}]`));
      if (item.isSkipped !== true) read++;
    }
    const extras = [];
    if (node.extras !== undefined) {
      for (let i = 0; i < node.extras.length; i++) extras.push(node.extras[i].defaultValue);
    }
    return (reader) => {
      const start = reader.pos;
      reader.pos = start + bytes;
      truncated(reader);
      // Filled by index to its known length (bench/arrays.js, "binary closures:
      // 64 tuples :: decode": 373k ops/sec against 334k with push).
      // oxlint-disable-next-line unicorn/no-new-array
      const out = new Array(read + extras.length);
      for (let i = 0; i < read; i++) out[i] = readers[i](reader, bit(reader, start, i));
      for (let i = read; i < size; i++) readers[i](reader, bit(reader, start, i));
      for (let i = 0; i < extras.length; i++) out[read + i] = extras[i];
      return out;
    };
  };

  // The root: a record as it is (a null one has no form), a scalar behind a
  // presence byte, a collection as it is.
  if (plan.kind === 'scalar') {
    const value = valueOf(plan);
    const write = scalarWriter(plan);
    const read = scalarReader(plan);
    const missing = plan.isRequired && validate ? () => fail('required', '') : () => null;
    return {
      write: (writer, item) => {
        const x = value(item);
        if (x === undefined || x === null) writer.u8(0);
        else {
          writer.u8(1);
          write(writer, x);
        }
      },
      read: (reader) => {
        const presence = reader.u8();
        truncated(reader);
        if (!(presence < 2)) fail('structure', '', 'presence');
        return presence === 1 ? read(reader) : missing();
      },
    };
  }
  const write = writerOf(plan);
  return {
    write: (writer, value) => {
      if (value === undefined || value === null) refuse('required', '');
      write(writer, value);
    },
    read: readerOf(plan),
  };
};

module.exports = { build };
