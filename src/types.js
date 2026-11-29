// The scalar type table: how each type travels (identity types go through as
// they are), how it is checked on the wire and how it is converted. Both
// backends read it, so they can never disagree on a type.

// The table is a closed function of the base64 twin, run once: nothing in it
// reaches outside, so standalone.js can embed its source.
// oxlint-disable-next-line max-lines-per-function
const kernel = (base64) => {
  const { toBase64, fromBase64 } = base64;

  const DIGITS = /^-?\d+$/;
  // A value may come from another realm, where instanceof fails: the tag is the
  // fallback, instanceof the fast path.
  const TAG = Object.prototype.toString;

  // getTime is several times cheaper than `+value`, which goes through
  // Symbol.toPrimitive. A BigInt or a Symbol converts to no number: no date
  // wire form. An object converts as its own valueOf says, a throw included:
  // the caller's own error.
  const time = (value) => {
    if (value instanceof Date) return value.getTime();
    const type = typeof value;
    return type === 'bigint' || type === 'symbol' ? NaN : +value;
  };

  // A Date or a timestamp becomes epoch milliseconds; an invalid date has no
  // JSON form and travels as null.
  const toEpochMs = (value) => {
    const at = typeof value === 'number' ? value : time(value);
    return Number.isNaN(at) ? null : at;
  };

  // A tag is only a claim: the brand is checked where instanceof fails, for a
  // value of another realm.
  const branded = (method, value) => {
    try {
      method.call(value);
      return true;
    } catch {
      return false;
    }
  };
  const isDate = (value) => {
    if (value instanceof Date) return true;
    return TAG.call(value) === '[object Date]' && branded(Date.prototype.getTime, value);
  };

  // The epoch milliseconds of a valid date or a finite timestamp, or undefined.
  const timestamp = (value) => {
    let at = NaN;
    if (typeof value === 'number') at = value;
    else if (isDate(value)) at = time(value);
    return Number.isFinite(at) ? at : undefined;
  };

  // A view from another realm fails instanceof; its tag tells it apart from the
  // other views, and isView from an object that merely claims the tag.
  const isBytes = (value) => {
    if (value instanceof Uint8Array) return true;
    return ArrayBuffer.isView(value) && TAG.call(value) === '[object Uint8Array]';
  };

  const scalar = (type, rest) => ({ kind: 'scalar', type, expected: type, code: 'type', ...rest });

  // An identity type travels as it is: `pack` and `unpack` are null, `check`
  // validates the wire form. A converted type checks and converts the wire in
  // one call, `checkedUnpack`, which gives the converted value or undefined for
  // one of the wrong type. Without validation the wire is trusted, so `unpack`
  // must be total: what has no wire form of the type stays as it is instead of
  // throwing or reading a prototype. The values given to encode are trusted
  // too, but where a value must be looked up or measured (an enum for a
  // union's tag, the items of a list of differences) `checkedPack` converts it
  // or gives undefined. An enum keeps a `check` too: a union reads its tag
  // through it.
  const identity = (type) => {
    // oxlint-disable-next-line valid-typeof
    const check = type === 'json' ? null : (value) => typeof value === type;
    // A json slot holds null as a value, so it is never required.
    return scalar(type, { check, pack: null, unpack: null, isNullable: type === 'json' });
  };

  // Whether a value is a Set or a Map, from this realm or another one.
  const isSet = (value) => {
    if (value instanceof Set) return true;
    return TAG.call(value) === '[object Set]' && branded(Set.prototype.has, value);
  };
  const isMap = (value) => {
    if (value instanceof Map) return true;
    return TAG.call(value) === '[object Map]' && branded(Map.prototype.has, value);
  };

  // The elements of a Set as an array, or undefined for anything else.
  const listOf = (value) => (isSet(value) ? Array.from(value) : undefined);

  // A key assigned to a fresh object: `__proto__` would set its prototype, so it
  // becomes an own property like any other key, as JSON.parse makes it.
  const put = (object, key, value) => {
    if (key === '__proto__') {
      Object.defineProperty(object, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else object[key] = value;
  };

  // The template a decoded object starts from, every key at `value`: a copy
  // of it has one hidden class per schema, as an object literal would, as
  // long as the template keeps fast properties. `Object.fromEntries` does, up
  // to V8's limit of 1020 descriptors (`__proto__` becomes an own key, as in
  // JSON.parse); an object parsed from JSON is handed over in dictionary mode
  // from 128 keys on, and one filled by keyed assignment from about 18, and a
  // copy of a dictionary-mode object costs a transition per key every time
  // (17 µs for 128 keys against 0.2 µs). `pnpm bench:sweep` measures the
  // cost per field of the copy, and `wide object (128 fields)` of `pnpm bench`
  // the step past 128 keys.
  const literal = (keys, value) => {
    const entries = [];
    for (let i = 0; i < keys.length; i++) entries.push([keys[i], value]);
    return Object.fromEntries(entries);
  };

  // The path of a dictionary's value under `path`, on an error: its key comes
  // from the payload, so it is written as itself only when it is a plain name,
  // and otherwise as a quoted JSON string cut to 64 characters, never with a
  // line break or an escape sequence of its own. Both backends write it so.
  const NAME = /^[A-Za-z_$][\w$]{0,63}$/;
  const member = (path, key) => {
    const cut = key.length > 64 ? `${key.slice(0, 64)}…` : key;
    const segment = NAME.test(key) ? key : `[${JSON.stringify(cut)}]`;
    if (path === '') return segment;
    return segment[0] === '[' ? path + segment : `${path}.${segment}`;
  };

  // Every node knows the expression that makes it again, `T` being this table:
  // standalone.js writes the helpers of generated code with it.
  const made = (node, recipe) => {
    node.recipe = recipe;
    return node;
  };

  const SCALARS = {
    __proto__: null,
    string: () => identity('string'),
    number: () => identity('number'),
    boolean: () => identity('boolean'),
    json: () => identity('json'),
    // metaschema's names for a value of any kind: the same slot as json.
    any: () => identity('json'),
    unknown: () => identity('json'),
    integer: () => scalar('integer', { check: Number.isInteger, pack: null, unpack: null }),
    // A slot that is always null: whatever is given travels as null, and only
    // null decodes.
    null: () =>
      scalar('null', {
        isNullable: true,
        check: null,
        pack: () => null,
        unpack: (value) => value,
        checkedUnpack: () => undefined,
      }),
    date: () =>
      scalar('date', {
        checkedPack: timestamp,
        pack: toEpochMs,
        unpack: (value) => (typeof value === 'number' ? new Date(value) : value),
        // A valid date only: whole milliseconds within ±8.64e15, the range of Date.
        checkedUnpack: (value) =>
          Number.isInteger(value) && Math.abs(value) <= 8.64e15 ? new Date(value) : undefined,
      }),
    bytes: () =>
      scalar('bytes', {
        // Canonical base64 with padding (RFC 4648 §4): what toBase64 writes.
        // Decoding is the check, so a validated slot decodes once.
        pack: (value) => (isBytes(value) ? toBase64(value) : value),
        unpack: (value) => {
          const bytes = typeof value === 'string' ? fromBase64(value) : null;
          return bytes === null ? value : bytes;
        },
        checkedUnpack: (value) => {
          const bytes = typeof value === 'string' ? fromBase64(value) : null;
          return bytes === null ? undefined : bytes;
        },
      }),
    bigint: () =>
      scalar('bigint', {
        // A safe integer reads as the same BigInt; a value of another type
        // travels as it is.
        pack: (value) =>
          typeof value === 'bigint' || Number.isSafeInteger(value) ? `${value}` : value,
        unpack: (value) => {
          try {
            return BigInt(value);
          } catch {
            return value;
          }
        },
        checkedUnpack: (value) =>
          typeof value === 'string' && DIGITS.test(value) ? BigInt(value) : undefined,
      }),
  };
  const scalarNames = Object.keys(SCALARS);
  for (let i = 0; i < scalarNames.length; i++) {
    const name = scalarNames[i];
    const make = SCALARS[name];
    SCALARS[name] = () => made(make(), `T.SCALARS[${JSON.stringify(name)}]()`);
  }

  const enumeration = (values) => {
    const size = values.length;
    const dict = Object.create(null);
    for (let i = 0; i < size; i++) dict[values[i]] = i;
    const node = scalar('enum', {
      values,
      check: (value) =>
        typeof value === 'number' && (value | 0) === value && value >= 0 && value < size,
      // Only a string or a number can be a value: anything else is not looked
      // up, since turning an object into a key may throw on its own. The lookup
      // coerces its key ('20' finds 20); a union's tag wants the value itself.
      checkedPack: (value) => {
        const type = typeof value;
        if (type !== 'string' && type !== 'number') return undefined;
        const index = dict[value];
        return index !== undefined && values[index] === value ? index : undefined;
      },
      pack: (value) => {
        const type = typeof value;
        if (type !== 'string' && type !== 'number') return null;
        const index = dict[value];
        return index === undefined ? null : index;
      },
      unpack: (value) => (typeof value === 'number' ? (values[value] ?? value) : value),
      checkedUnpack: (value) =>
        typeof value === 'number' && (value | 0) === value && value >= 0 && value < size
          ? values[value]
          : undefined,
    });
    // What an error says it expected: the first values of a long enum.
    node.expected = size <= 16 ? values.join(', ') : `${values.slice(0, 16).join(', ')}, …`;
    node.code = 'enum';
    return made(node, `T.enumeration(${JSON.stringify(values)})`);
  };

  // A number with `n` decimals travels as an integer, scaled by 10ⁿ: 19.99 is
  // 1999 with two. Math.round rounds half up (1.005 * 100 is 100.49999…), and
  // dividing the integer by 10ⁿ gives back the double nearest to the decimal.
  const decimal = (places) => {
    const scale = 10 ** places;
    // + 0 turns -0 into 0, which is what JSON would write anyway. A number
    // that scales past the safe integers (NaN and the infinities too) has no
    // wire its decoder reads, so encode refuses it whatever `validate` says
    // (`isEncodeChecked`); a value of another type travels as it is, as encode trusts.
    // A list of differences takes only the safe integers of it.
    const checkedPack = (value) => {
      if (typeof value !== 'number') return value;
      const scaled = Math.round(value * scale) + 0;
      return Number.isSafeInteger(scaled) ? scaled : undefined;
    };
    const node = scalar('number', {
      decimals: places,
      isEncodeChecked: true,
      checkedPack,
      pack: checkedPack,
      unpack: (value) => (typeof value === 'number' ? value / scale : value),
      checkedUnpack: (value) => (Number.isSafeInteger(value) ? value / scale : undefined),
    });
    node.expected = `number(${places})`;
    return made(node, `T.decimal(${places})`);
  };

  // A word of a bitmask: 31 bits, since bit 31 would make it negative.
  const WORD_BITS = 31;

  const isWord = (value) => typeof value === 'number' && (value | 0) === value && value >= 0;

  // A hole in the words is passed over, as `every` passed over it, and the
  // word reads as 0 (a sparse array decoded in process).
  const isWords = (value) => {
    if (!Array.isArray(value) || value.length === 0) return false;
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) continue;
      if (!isWord(value[i])) return false;
    }
    return true;
  };

  // Up to 31 names travel as one integer. More take an array of 31-bit words,
  // written as one integer while only the first word has bits set, so a
  // decoder reads either form and ignores the bits it has no name for.
  const flags = (names) => {
    const size = names.length;
    const template = literal(names, false);
    // The template holds every name at false: only the set bits are stored.
    const unpack = (value) => {
      const isSingle = typeof value === 'number';
      if (!isSingle && !Array.isArray(value)) return value;
      // A copy of the template, measured by `wide flags (70 names)` of
      // `pnpm bench` (see literal).
      const object = { ...template };
      const words = isSingle ? 1 : Math.min(value.length, Math.ceil(size / WORD_BITS));
      for (let wordIndex = 0; wordIndex < words; wordIndex++) {
        const word = isSingle ? value : value[wordIndex];
        if (typeof word !== 'number' || word === 0) continue;
        const base = wordIndex * WORD_BITS;
        const stop = Math.min(base + WORD_BITS, size);
        for (let i = base; i < stop; i++) {
          if ((word & (1 << (i - base))) !== 0) object[names[i]] = true;
        }
      }
      return object;
    };
    const node = scalar('flags', {
      names,
      pack: (value) => {
        let mask = 0;
        for (let i = 0; i < size && i < WORD_BITS; i++) if (value[names[i]]) mask |= 1 << i;
        if (size <= WORD_BITS) return mask;
        const words = [mask];
        for (let i = WORD_BITS; i < size; i++) {
          if (!value[names[i]]) continue;
          const at = (i / WORD_BITS) | 0;
          while (words.length <= at) words.push(0);
          words[at] |= 1 << (i % WORD_BITS);
        }
        return words.length === 1 ? mask : words;
      },
      unpack,
      checkedUnpack: (value) => (isWord(value) || isWords(value) ? unpack(value) : undefined),
    });
    return made(node, `T.flags(${JSON.stringify(names)})`);
  };

  // The string table of the message being encoded or decoded: set by the root
  // codec of an interned schema for the length of one call (see withTable in layouts.js),
  // null otherwise. Interned slots read it, so the codecs between the root and
  // them need no parameter for it.
  const INTERN = { table: null, map: null };

  // A string that travels as its index in the message's table.
  const interned = () => {
    const pack = (value) => {
      let index = INTERN.map.get(value);
      if (index === undefined) {
        index = INTERN.table.length;
        INTERN.table.push(value);
        INTERN.map.set(value, index);
      }
      return index;
    };
    const node = scalar('string', {
      isInterned: true,
      pack,
      unpack: (wire) => {
        const value = typeof wire === 'number' ? INTERN.table[wire] : undefined;
        return value === undefined ? wire : value;
      },
      checkedUnpack: (value) => {
        const { table } = INTERN;
        return Number.isInteger(value) && value >= 0 && value < table.length
          ? table[value]
          : undefined;
      },
    });
    return made(node, 'T.interned()');
  };

  // A list of integers that travels as the first one and the differences
  // between neighbours: `[100, 101, 103]` is `[100, 1, 2]`. Nulls keep their
  // places and leave the running value as it is. Only integers have exact
  // differences, so the values are checked on encode whatever `validate` says
  // (`isEncodeChecked`).
  const deltas = (item, isRequired) => {
    const toWire = (value) => {
      const wire = item.checkedPack === undefined ? value : item.checkedPack(value);
      return Number.isSafeInteger(wire) ? wire : undefined;
    };
    const fromWire = item.unpack === null ? (value) => value : item.unpack;
    const checkedItem = item.checkedUnpack === undefined ? (value) => value : item.checkedUnpack;
    const checkedPack = (input) => {
      if (!Array.isArray(input)) return undefined;
      // Filled by index (bench/arrays.js, "delta: a list of 1000 integers ::
      // encode": 395k ops/sec against 327k with push).
      const out = new Array(input.length);
      let base = 0;
      for (let i = 0; i < input.length; i++) {
        const value = input[i];
        out[i] = null;
        if (value === undefined || value === null) {
          if (isRequired) return undefined;
          continue;
        }
        const wire = toWire(value);
        const difference = wire === undefined ? NaN : wire - base;
        if (!Number.isSafeInteger(difference)) return undefined;
        out[i] = difference;
        base = wire;
      }
      return out;
    };
    const node = scalar('deltas', {
      item,
      isItemRequired: isRequired,
      isEncodeChecked: true,
      pack: checkedPack,
      checkedPack,
      unpack: (value) => {
        if (!Array.isArray(value)) return value;
        // Filled by index (bench/arrays.js, "delta: a list of 1000 integers,
        // unvalidated :: decode": 729k ops/sec against 368k with push).
        const out = new Array(value.length);
        let base = 0;
        for (let i = 0; i < value.length; i++) {
          const difference = value[i];
          if (typeof difference !== 'number') out[i] = difference;
          else out[i] = fromWire((base += difference));
        }
        return out;
      },
      checkedUnpack: (wire) => {
        if (!Array.isArray(wire)) return undefined;
        // Filled by index (bench/arrays.js, "delta: a list of 1000 integers ::
        // decode": 602k ops/sec against 446k with push).
        const out = new Array(wire.length);
        let base = 0;
        for (let i = 0; i < wire.length; i++) {
          const difference = wire[i];
          out[i] = null;
          if (difference === undefined || difference === null) {
            if (isRequired) return undefined;
            continue;
          }
          // Checked before it is added: a BigInt or an object would throw.
          if (!Number.isSafeInteger(difference)) return undefined;
          base += difference;
          if (!Number.isSafeInteger(base)) return undefined;
          // The item's own check: a date within its range.
          const value = checkedItem(base);
          if (value === undefined) return undefined;
          out[i] = value;
        }
        return out;
      },
    });
    node.expected = `[${isRequired ? '' : '?'}${item.expected}]`;
    return made(node, `T.deltas(${item.recipe},${isRequired})`);
  };

  // A short string with nothing to escape is its text in quotes; the others
  // take JSON.stringify. Surrogates take the long way too, so a lone one is
  // escaped as JSON.stringify escapes it. For the builder in codegen.js.
  const quoted = (text) => {
    if (text.length > 64) return JSON.stringify(text);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 32 || code === 34 || code === 92 || (code >= 0xd800 && code <= 0xdfff)) {
        return JSON.stringify(text);
      }
    }
    return `"${text}"`;
  };

  // The JSON text of a value at `key` of an array, as JSON.stringify of the
  // array writes it, since JSON.stringify writes it: toJSON called once with
  // the key (a BigInt's too), not again on what it gives; undefined, a
  // function and a symbol written as null. A value without toJSON (most
  // often an array of scalars, written here whole) needs no key: it is
  // written as it is, without an object around it.
  const text = (value, key) => {
    const keyed =
      ((typeof value === 'object' && value !== null) || typeof value === 'bigint') &&
      typeof value.toJSON === 'function';
    if (!keyed) {
      const out = JSON.stringify(value);
      return out === undefined ? 'null' : out;
    }
    const name = `${key}`;
    const out = JSON.stringify({ [name]: value });
    return out.length === 2 ? 'null' : out.slice(JSON.stringify(name).length + 2, -1);
  };

  // The functions generated code calls, by the names standalone.js finds them.
  made(isBytes, 'T.isBytes');
  made(isMap, 'T.isMap');
  made(listOf, 'T.listOf');
  made(put, 'T.put');
  made(member, 'T.member');
  made(quoted, 'T.quoted');
  made(text, 'T.text');

  // Conversions between a writer's type and a reader's, for Schema.resolve: the
  // wire is the writer's, the value the reader's. `fallback` is what a writer
  // value the reader does not know becomes (undefined: an error under
  // validation; without it the writer's value passes through).
  const bridge = {
    // A writer's integer read as a BigInt.
    bigint: () => {
      const node = scalar('bigint', {
        pack: (value) => (typeof value === 'bigint' ? Number(value) : value),
        unpack: (value) => (Number.isInteger(value) ? BigInt(value) : value),
        checkedUnpack: (value) => (Number.isInteger(value) ? BigInt(value) : undefined),
      });
      node.expected = 'integer';
      return node;
    },
    // A writer's enum read as the reader's enum, by value, or as a string.
    enumeration: (writer, reader, fallback) => {
      const { values, check } = writer;
      const set = new Set(reader.values);
      const known = reader.type === 'string' ? () => true : (value) => set.has(value);
      const mapped = [];
      for (let i = 0; i < values.length; i++) mapped.push(known(values[i]) ? values[i] : fallback);
      const node = scalar(reader.type, {
        pack: writer.pack,
        unpack: (value) => {
          if (!check(value)) return value;
          return mapped[value] === undefined ? values[value] : mapped[value];
        },
        checkedUnpack: (value) => (check(value) ? mapped[value] : undefined),
      });
      node.code = 'enum';
      node.expected = reader.type === 'string' ? writer.expected : reader.expected;
      return node;
    },
    // A writer's string read as one of the reader's enum values.
    choice: (reader, fallback) => {
      const set = new Set(reader.values);
      const node = scalar('enum', {
        pack: (value) => value,
        unpack: (value) => value,
        checkedUnpack: (value) => {
          if (typeof value !== 'string') return undefined;
          return set.has(value) ? value : fallback;
        },
      });
      node.code = 'enum';
      node.expected = reader.expected;
      return node;
    },
    // A writer's flags read by name: the reader's names the writer lacks are
    // false, the writer's names the reader lacks are dropped.
    flags: (writer, reader) => {
      const { names } = reader;
      const template = literal(names, false);
      const own = new Set(writer.names);
      const shared = [];
      for (let i = 0; i < names.length; i++) if (own.has(names[i])) shared.push(names[i]);
      const project = (object) => {
        const out = { ...template };
        for (let i = 0; i < shared.length; i++) out[shared[i]] = object[shared[i]];
        return out;
      };
      const isMask = (value) => typeof value === 'number' || Array.isArray(value);
      return scalar('flags', {
        names,
        pack: writer.pack,
        unpack: (value) => (isMask(value) ? project(writer.unpack(value)) : value),
        checkedUnpack: (value) => {
          const object = writer.checkedUnpack(value);
          return object === undefined ? undefined : project(object);
        },
      });
    },
    // A value the reader has no use for: whatever the writer sent is dropped,
    // and the reader's null slot holds nothing else, as a null type's does.
    ignore: () =>
      scalar('null', {
        isNullable: true,
        check: null,
        pack: () => null,
        unpack: () => null,
        checkedUnpack: () => null,
      }),
  };

  return {
    SCALARS,
    WORD_BITS,
    enumeration,
    flags,
    decimal,
    literal,
    isBytes,
    isMap,
    listOf,
    put,
    member,
    bridge,
    INTERN,
    interned,
    deltas,
    quoted,
    text,
  };
};

const types = kernel(require('./runtime/node.js'));

module.exports = {
  SCALARS: types.SCALARS,
  WORD_BITS: types.WORD_BITS,
  enumeration: types.enumeration,
  flags: types.flags,
  decimal: types.decimal,
  literal: types.literal,
  isBytes: types.isBytes,
  isMap: types.isMap,
  listOf: types.listOf,
  put: types.put,
  member: types.member,
  bridge: types.bridge,
  INTERN: types.INTERN,
  interned: types.interned,
  deltas: types.deltas,
  quoted: types.quoted,
  text: types.text,
  kernel,
};
