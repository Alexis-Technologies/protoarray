// The generated backend of the binary wire: every struct of the plan becomes
// one write function and one read function, compiled through codegen.js's
// `compile` (the one place source text becomes a function), as codegen.js
// compiles the text wire. The source has the same shape: one `eN(w,o)` and
// one `dN(r)` per struct, a decoded record built as one object literal, a
// union as a switch over its tag, a referenced schema called through a slot.
// `H` holds the helpers (type nodes and slots), `F` throws a DecodeError, `E`
// an EncodeError and `N` re-throws one with a key or an index prepended. A
// `path` below is a source expression that is only evaluated on an error
// branch. The closures backend (./closures.js) writes and reads the same
// bytes and is the reference this one is checked against.
//
// The wire (see docs/guide/wire-format.md), little-endian: a struct is a
// header bitset (a presence bit per field, required ones too, then the value
// of every boolean field) in whole bytes, and its present fields in
// declaration order; a union its tag (a byte up to 256 values, a varint past
// them) and the branch's struct without the discriminator; a collection its
// count, a presence bitmap when its items may be null, and its items; a map
// its entries (key, a presence byte when a value may be null, value); a
// dictionary its keys and values; a tuple a bitmap and its elements. A
// `number` is a float64; an integer, a date (ms) and a scaled decimal are
// zigzag varints; an enum index a byte (a varint past 256 values); a flags
// mask a varint per 31 names; a boolean outside a struct a byte; a string its
// bytes behind its length (wire.js); bytes behind their length; a bigint its
// decimal digits as a string; json its text as a string; null nothing.
//
// Decode checks the structure of the wire in every mode, as the text wire
// checks its arrays: the bounds of every read (a truncated message is a
// DecodeError), that a count fits the bytes left, a bitmap and a string their
// length, a presence byte and a union's tag their values, and that the text
// of a json or a bigint slot parses. Behind `validate` it checks the values:
// the range of an enum index, a date, a boolean, an integer within the safe
// range, the words of a flags mask, a required field's presence. Encode
// trusts its values and checks only the shapes the wire is built from, as the
// text wire does, which here includes a string slot holding a string, a bytes
// slot holding a Uint8Array and an integer slot holding a safe integer: the
// text wire carries anything else as it is, the binary one has no form for it.
//
// A plan from Schema.resolve (../resolve.js) has the writer's wire under the
// reader's keys: a field only the writer has is read and dropped, and absent
// when the reader's object is written, as is a tuple's `isSkipped` element; a
// record is built in the reader's `order` with its `extras` at their
// defaults; a bridge between two scalar types, a value the reader drops and a
// collection of another optionality carry the writer's node as `writer`, the
// form the wire has, and the node's own `pack`, `unpack` and `checkedUnpack`
// convert between it and the reader's value, as they do on the text wire.

const { expectedOf, step } = require('../errors.js');
const { isBytes, isMap, listOf, put, member } = require('../types.js');
const codegen = require('../codegen.js');
const { byteTag, wordsOf, isInHeader, wireOf, isDroppedBit } = require('./inspect.js');

const quote = JSON.stringify;

// A decode check made in every mode, as one of the structure of the wire is;
// `path` is a source expression.
const always = (condition, code, path, detail) => {
  const failure = `F(${quote(code)},${path},${quote(detail)});`;
  return `if(${condition})${failure}`;
};
const structure = (condition, path, detail) => always(condition, 'structure', path, detail);
const truncated = (path) => structure('r.pos>r.end', path, 'length');

// Statements that write a string, which must be one: the writer measures it.
const writeString = (x, path) => {
  const refusal = `E('type',${path},'string');`;
  return `if(typeof ${x}!=='string')${refusal}w.string(${x});`;
};

// A collection's count: read, then bounded by the bytes left, of which
// every item takes at least one (a required item does, since a `null` is
// never required; a map's or a dictionary's key takes a byte) or a bit of
// the bitmap (a nullable item), so no count allocates past the message.
const readCount = (count, path, perByte) => {
  const left = perByte === 1 ? 'r.end-r.pos' : `(r.end-r.pos)*${perByte}`;
  return `const ${count}=r.uvar();${structure(`r.pos>r.end||${count}>${left}`, path, 'length')}`;
};

// A bitmap of `count` bits at `s`, which the count's bound made fit; `b` is
// the bytes.
const readBitmap = (bits, start, count) => {
  const end = `${start}+Math.ceil(${count}/8)`;
  return `const ${bits}=r.bytes,${start}=r.pos;r.pos=${end};`;
};
const bit = (bits, start, i) => `(${bits}[${start}+(${i}>>3)]&(1<<(${i}&7)))!==0`;

// The bytes of a struct's header: a presence bit per field, then a bit per
// boolean field.
const headerBytes = (fields) => {
  let bits = fields.length;
  for (let i = 0; i < fields.length; i++) if (isInHeader(wireOf(fields[i].node))) bits++;
  return (bits + 7) >> 3;
};

// Byte `n` of a struct's header is the variable `m<n>` on encode, stored
// from `s` once every bit is set, and `h<n>` on decode, read from `p`; `mark`
// is the statement that sets bit `i`, `marked` the test of it.
const mark = (i) => `m${i >> 3}|=${1 << (i & 7)}`;
const marked = (i) => `(h${i >> 3}&${1 << (i & 7)})!==0`;

const masksOf = (bytes) => {
  let out = 'm0=0';
  for (let i = 1; i < bytes; i++) out += `,m${i}=0`;
  return out;
};

const storesOf = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes; i++) out += `b[s+${i}]=m${i};`;
  return out;
};

const headsOf = (bytes) => {
  let out = 'h0=b[p+0]';
  for (let i = 1; i < bytes; i++) out += `,h${i}=b[p+${i}]`;
  return out;
};

// A list in source with one more item: `a,b` from `a`.
const listed = (list, item) => (list === '' ? item : `${list},${item}`);

// The source of a plan's binary codec and the helpers it reads through `H`.
// `context.validate` says whether decode checks the wire; `context.slot(slot)`
// gives the `{ write, read }` of the schema a slot calls. The emitters and
// readers of every kind of node call one another and share the helpers, the
// names and the functions written so far: one builder, whatever its length.
// oxlint-disable-next-line max-lines-per-function
const generate = (plan, context) => {
  const { validate } = context;
  const helpers = [];
  const slots = new Map();
  const structs = new Map();
  let functions = '';
  let counter = 0;
  const uniqueName = (prefix) => `${prefix}${counter++}`;

  const slot = (value) => {
    let index = slots.get(value);
    if (index === undefined) {
      index = helpers.length;
      helpers.push(value);
      slots.set(value, index);
    }
    return `H[${index}]`;
  };

  // A function of the codec, appended once its source is whole: the functions
  // it calls are written while it is generated, so they come first, which a
  // `functions +=` around a source still being generated would drop.
  const define = (source) => {
    functions += `${source}\n`;
  };

  // A decode check of a value, only with validation.
  const check = validate ? always : () => '';
  // The else branch of a presence test where the reader requires a value the
  // writer may omit (Schema.resolve), only with validation.
  const absent = (path, expected) =>
    validate ? `else{F('type',${path},${quote(expected)});}` : '';

  // The value of `source` ready for the wire, or null when nothing travels: a
  // converted scalar is packed first (an enum value not of the enum, an
  // invalid date travel as null, as on the text wire; a decimal past the safe
  // integers is refused, `isEncodeChecked`). Gives the statements and the expression.
  const ready = (node, source, path) => {
    if (node.kind !== 'scalar' || node.pack === null) return { prefix: '', x: source };
    if (node.type === 'null') return { prefix: '', x: 'null' };
    // A bridge (Schema.resolve) packs the reader's value into the writer's form.
    if (node.writer === undefined && (node.type === 'bigint' || node.type === 'bytes')) {
      return { prefix: '', x: source };
    }
    const x = uniqueName('x');
    let prefix = `const ${x}=${source}==null?null:${slot(node)}.pack(${source});`;
    if (node.isEncodeChecked === true) {
      prefix += `if(${x}===undefined)E(${quote(node.code)},${path},${quote(expectedOf(node))});`;
    }
    return { prefix, x };
  };

  // Statements that write a ready, present scalar.
  const writeScalar = (node, x, path) => {
    // A bridge writes the writer's form; a value the reader drops never travels.
    if (node.writer !== undefined && node.type !== 'null') return writeScalar(node.writer, x, path);
    if (node.decimals !== undefined) return `w.svar(${x});`;
    switch (node.type) {
      case 'number':
        return `w.f64(${x});`;
      case 'integer':
        // Only a safe integer has a form: an infinity or a fraction would read
        // back as another number (the writer's loop ends on any value).
        return `if(!Number.isSafeInteger(${x}))E('type',${path},'integer');w.svar(${x});`;
      case 'date':
        return `w.svar(${x});`;
      case 'boolean':
        return `w.u8(${x}?1:0);`;
      case 'string':
        return writeString(x, path);
      case 'enum':
        return byteTag(node) ? `w.u8(${x});` : `w.uvar(${x});`;
      case 'flags':
        return wordsOf(node) === 1 ? `w.uvar(${x});` : `w.words(${x},${wordsOf(node)});`;
      case 'bytes':
        return `if(!${slot(isBytes)}(${x}))E('type',${path},'bytes');w.raw(${x});`;
      case 'bigint':
        return `w.string(String(${x}));`;
      case 'json': {
        // A value JSON has no text for (a function) travels as null, as on
        // the text wire.
        const text = uniqueName('t');
        return `const ${text}=JSON.stringify(${x});w.string(${text}===undefined?'null':${text});`;
      }
      default:
        return '';
    }
  };

  // Statements that write a present `x` of any kind. A slot (a reference by
  // name or an embedded schema) is called as it is.
  const emit = (node, x, path) => {
    if (node.kind === 'scalar') return writeScalar(node, x, path);
    if (node.slot !== undefined) {
      return `try{${slot(context.slot(node.slot))}.write(w,${x});}catch(error){throw N(error,${path});}`;
    }
    if (node.kind === 'struct' || node.kind === 'union') {
      return `try{${record(node).encoder}(w,${x});}catch(error){throw N(error,${path});}`;
    }
    if (node.kind === 'array') return emitArray(node, x, path);
    if (node.kind === 'map') return emitMap(node, x, path);
    if (node.kind === 'dict') return emitDict(node, x, path);
    return emitTuple(node, x, path);
  };

  // The count, a bitmap when an item may be null, the items. A Set travels as
  // its elements. A null item of a list of required items has no form.
  const emitArray = (node, x, path) => {
    const { item } = node;
    const list = uniqueName('l');
    const length = uniqueName('n');
    const i = uniqueName('i');
    const start = uniqueName('s');
    const at = `${path}+"["+${i}+"]"`;
    const head =
      node.container === 'set'
        ? `const ${list}=Array.isArray(${x})?${x}:${slot(listOf)}(${x});` +
          `if(${list}===undefined)E('set',${path});`
        : `if(!Array.isArray(${x}))E('array',${path});const ${list}=${x};`;
    const { prefix, x: element } = ready(item, `${list}[${i}]`, at);
    const count = `const ${length}=${list}.length;w.uvar(${length});`;
    // The wire's optionality is the writer's (Schema.resolve).
    if (!wireOf(node).isItemRequired) {
      return (
        `${head}${count}const ${start}=w.bitmap(${length});for(let ${i}=0;${i}<${length};${i}++){${prefix}` +
        `if(${element}!=null){w.mark(${start},${i});${emit(item, element, at)}}}`
      );
    }
    return (
      `${head}${count}for(let ${i}=0;${i}<${length};${i}++){${prefix}` +
      `if(${element}==null)E('type',${at},${quote(expectedOf(item))});${emit(item, element, at)}}`
    );
  };

  // A nullable value behind a presence byte, a required one as it is.
  const emitValue = (node, isRequired, source, at) => {
    const { prefix, x: element } = ready(node, source, at);
    if (isRequired) {
      return `${prefix}if(${element}==null)E('type',${at},${quote(expectedOf(node))});${emit(node, element, at)}`;
    }
    return `${prefix}if(${element}==null)w.u8(0);else{w.u8(1);${emit(node, element, at)}}`;
  };

  // The count, then each entry: its key (a string or a number) and its value.
  // An entry's path is its index: a key may be anything.
  const emitMap = (node, x, path) => {
    const i = uniqueName('i');
    const entry = uniqueName('e');
    const at = `${path}+"["+${i}+"]"`;
    const key = node.key.type === 'string' ? writeString(`${entry}[0]`, at) : `w.f64(${entry}[0]);`;
    const value = emitValue(node.value, wireOf(node).isValueRequired, `${entry}[1]`, at);
    return (
      `if(!${slot(isMap)}(${x}))E('map',${path});w.uvar(${x}.size);let ${i}=0;` +
      `for(const ${entry} of ${x}){${key}${value}${i}++;}`
    );
  };

  const emitDict = (node, x, path) => {
    const keys = uniqueName('k');
    const i = uniqueName('i');
    const k = uniqueName('k');
    const at = `${slot(member)}(${path},${k})`;
    const value = emitValue(node.value, wireOf(node).isValueRequired, `${x}[${k}]`, at);
    return (
      `if(typeof ${x}!=='object'||Array.isArray(${x}))E('object',${path});` +
      `const ${keys}=Object.keys(${x});w.uvar(${keys}.length);` +
      `for(let ${i}=0;${i}<${keys}.length;${i}++){const ${k}=${keys}[${i}];w.string(${k});${value}}`
    );
  };

  const emitTuple = (node, x, path) => {
    const { items } = node;
    const start = uniqueName('s');
    let out = `if(!Array.isArray(${x}))E('array',${path});const ${start}=w.bitmap(${items.length});`;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const at = `${path}+${quote(`[${i}]`)}`;
      const { prefix, x: element } = ready(item.node, `${x}[${i}]`, at);
      out += `${prefix}if(${element}!=null){w.mark(${start},${i});${emit(item.node, element, at)}}`;
    }
    return out;
  };

  // The text wire's form of the writer's scalar, set into `t`, for a bridge
  // (Schema.resolve) to convert: an enum's index, a flags mask, an integer or
  // a string, the writer types a bridge reads.
  const readRaw = (node, text, path) => {
    if (node.type === 'enum') {
      return `const ${text}=${byteTag(node) ? 'r.u8()' : 'r.uvar()'};${truncated(path)}`;
    }
    if (node.type === 'flags') {
      const words = wordsOf(node);
      return `const ${text}=${words === 1 ? 'r.uvar()' : `r.words(${words})`};${truncated(path)}`;
    }
    if (node.type === 'integer') {
      return `const ${text}=r.svar();${truncated(path)}${safe(text, path, 'integer')}`;
    }
    return `const ${text}=r.string();${structure(`${text}===undefined`, path, 'length')}`;
  };

  // Statements that set `target` from a resolved scalar (Schema.resolve): a value
  // the reader drops is read in the writer's form, whatever it is, and
  // dropped; a bridge converts the writer's form, checked with validation.
  const readBridged = (node, target, path) => {
    const text = uniqueName('t');
    if (node.type === 'null') {
      return `let ${text};${readInto(node.writer, text, path)}${target}=null;`;
    }
    const raw = readRaw(node.writer, text, path);
    if (!validate) return `${raw}${target}=${slot(node)}.unpack(${text});`;
    return (
      `${raw}${target}=${slot(node)}.checkedUnpack(${text});` +
      `if(${target}===undefined)F(${quote(node.code)},${path},${quote(node.expected)});`
    );
  };

  // An integer of the wire is a safe one, under validation: the varint is
  // exact over them and no further.
  const safe = (text, path, expected) =>
    check(`!Number.isSafeInteger(${text})`, 'type', path, expected);

  // Statements that set `target` from a present scalar on the wire. A converted
  // type checks and converts through its own `checkedUnpack` (types.js) under
  // validation and its `unpack` without, as on the text wire, so the two
  // wires agree on what a date, a mask or a bigint is.
  const readScalar = (node, target, path) => {
    if (node.writer !== undefined) return readBridged(node, target, path);
    const text = uniqueName('t');
    const converted = (raw, unpack) => {
      const head = `const ${text}=${raw};${truncated(path)}`;
      if (!validate) return `${head}${target}=${unpack};`;
      const failure = `F(${quote(node.code)},${path},${quote(node.expected)});`;
      return `${head}${target}=${slot(node)}.checkedUnpack(${text});if(${target}===undefined)${failure}`;
    };
    if (node.decimals !== undefined) {
      const scale = 10 ** node.decimals;
      return `const ${text}=r.svar();${truncated(path)}${safe(text, path, node.expected)}${target}=${text}/${scale};`;
    }
    switch (node.type) {
      case 'number':
        return `${structure('r.pos+8>r.end', path, 'length')}${target}=r.f64();`;
      case 'integer':
        return `const ${text}=r.svar();${truncated(path)}${safe(text, path, 'integer')}${target}=${text};`;
      case 'date':
        return converted('r.svar()', `new Date(${text})`);
      case 'boolean':
        return (
          `const ${text}=r.u8();${truncated(path)}` +
          `${check(`!(${text}<2)`, 'type', path, 'boolean')}${target}=${text}===1;`
        );
      case 'string':
        return `${target}=r.string();${structure(`${target}===undefined`, path, 'length')}`;
      case 'enum':
        return (
          `const ${text}=${byteTag(node) ? 'r.u8()' : 'r.uvar()'};${truncated(path)}` +
          `${check(`!(${text}<${node.values.length})`, 'enum', path, node.expected)}` +
          `${target}=${slot(node.values)}[${text}];`
        );
      case 'flags': {
        const words = wordsOf(node);
        const raw = words === 1 ? 'r.uvar()' : `r.words(${words})`;
        return converted(raw, `${slot(node)}.unpack(${text})`);
      }
      case 'bytes':
        return `${target}=r.raw();${structure(`${target}===undefined`, path, 'length')}`;
      case 'bigint':
        return (
          `const ${text}=r.string();${structure(`${text}===undefined`, path, 'length')}` +
          (validate
            ? `${target}=${slot(node)}.checkedUnpack(${text});` +
              `if(${target}===undefined)F('type',${path},'bigint');`
            : `try{${target}=BigInt(${text});}catch{F('type',${path},'bigint');}`)
        );
      case 'json':
        return (
          `const ${text}=r.string();${structure(`${text}===undefined`, path, 'length')}` +
          `try{${target}=JSON.parse(${text});}catch{F('json',${path});}`
        );
      default:
        return `${target}=null;`;
    }
  };

  // Statements that set `target` from a present value of any kind.
  const readInto = (node, target, path) => {
    if (node.kind === 'scalar') return readScalar(node, target, path);
    if (node.slot !== undefined) {
      return `try{${target}=${slot(context.slot(node.slot))}.read(r);}catch(error){throw N(error,${path});}`;
    }
    if (node.kind === 'struct' || node.kind === 'union') {
      return `try{${target}=${record(node).decoder}(r);}catch(error){throw N(error,${path});}`;
    }
    if (node.kind === 'array') return readArray(node, target, path);
    if (node.kind === 'map') return readMap(node, target, path);
    if (node.kind === 'dict') return readDict(node, target, path);
    return readTuple(node, target, path);
  };

  const readArray = (node, target, path) => {
    const { item } = node;
    const count = uniqueName('c');
    const i = uniqueName('c');
    const bits = uniqueName('b');
    const start = uniqueName('s');
    const output = uniqueName('o');
    const element = uniqueName('y');
    const at = `${path}+"["+${i}+"]"`;
    const done =
      node.container === 'set' ? `${target}=new Set(${output});` : `${target}=${output};`;
    if (!wireOf(node).isItemRequired) {
      // An absent item where the reader requires one (Schema.resolve) is
      // refused as a null one is on the text wire.
      const refused = node.isItemRequired ? absent(at, expectedOf(item)) : '';
      return (
        `${readCount(count, path, 8)}${readBitmap(bits, start, count)}` +
        `const ${output}=new Array(${count});for(let ${i}=0;${i}<${count};${i}++){let ${element}=null;` +
        `if(${bit(bits, start, i)}){${readInto(item, element, at)}}${refused}${output}[${i}]=${element};}${done}`
      );
    }
    return (
      `${readCount(count, path, 1)}const ${output}=new Array(${count});` +
      `for(let ${i}=0;${i}<${count};${i}++){let ${element};${readInto(item, element, at)}${output}[${i}]=${element};}${done}`
    );
  };

  const readMap = (node, target, path) => {
    const count = uniqueName('c');
    const i = uniqueName('c');
    const k = uniqueName('k');
    const output = uniqueName('o');
    const element = uniqueName('y');
    const at = `${path}+"["+${i}+"]"`;
    const key =
      node.key.type === 'string'
        ? `const ${k}=r.string();${structure(`${k}===undefined`, at, 'length')}`
        : `${structure('r.pos+8>r.end', at, 'length')}const ${k}=r.f64();`;
    const value = readValue(
      node.value,
      wireOf(node).isValueRequired,
      node.isValueRequired,
      element,
      at,
    );
    return (
      `${readCount(count, path, 1)}const ${output}=new Map();` +
      `for(let ${i}=0;${i}<${count};${i}++){${key}let ${element}=null;${value}${output}.set(${k},${element});}` +
      `${target}=${output};`
    );
  };

  const readDict = (node, target, path) => {
    const count = uniqueName('c');
    const i = uniqueName('c');
    const k = uniqueName('k');
    const output = uniqueName('o');
    const element = uniqueName('y');
    const at = `${slot(member)}(${path},${k})`;
    const value = readValue(
      node.value,
      wireOf(node).isValueRequired,
      node.isValueRequired,
      element,
      at,
    );
    return (
      `${readCount(count, path, 1)}const ${output}={};` +
      `for(let ${i}=0;${i}<${count};${i}++){const ${k}=r.string();` +
      `${structure(`${k}===undefined`, path, 'length')}let ${element}=null;${value}` +
      `if(${k}==='__proto__')${slot(put)}(${output},${k},${element});else ${output}[${k}]=${element};}${target}=${output};`
    );
  };

  const readTuple = (node, target, path) => {
    const { items, extras } = node;
    const bits = uniqueName('b');
    const start = uniqueName('s');
    let out = `${readBitmap(bits, start, items.length)}${truncated(path)}`;
    let elements = '';
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const element = uniqueName('y');
      const at = `${path}+${quote(`[${i}]`)}`;
      // An element the reader does not have (Schema.resolve) is read and dropped.
      if (item.isSkipped === true) {
        out += `if(${bit(bits, start, i)}){let ${element};${readInto(item.node, element, at)}}`;
        continue;
      }
      out += slotValue(
        item.node,
        item.isRequired,
        item.defaultValue,
        element,
        bit(bits, start, i),
        at,
      );
      elements = listed(elements, element);
    }
    // The reader's elements the writer does not have, at their defaults.
    if (extras !== undefined) {
      for (let i = 0; i < extras.length; i++) {
        elements = listed(elements, quote(extras[i].defaultValue));
      }
    }
    return `${out}${target}=[${elements}];`;
  };

  // A map's or a dictionary's value: behind a presence byte when the writer
  // may omit it, as it is when the wire requires it; one the reader requires
  // (Schema.resolve) is refused when absent.
  const readValue = (node, onWire, isRequired, element, at) => {
    if (onWire) return readInto(node, element, at);
    const presence = uniqueName('f');
    const refused = isRequired ? absent(at, expectedOf(node)) : '';
    return (
      `const ${presence}=r.u8();${truncated(at)}${structure(`!(${presence}<2)`, at, 'presence')}` +
      `if(${presence}===1){${readInto(node, element, at)}}${refused}`
    );
  };

  // One slot (a field or a tuple element) whose presence `test` says: the
  // value, the default or, for a required one under validation, an error.
  const slotValue = (node, isRequired, defaultValue, element, test, path) => {
    const fallback = defaultValue === null ? 'null' : quote(defaultValue);
    const missing = isRequired && validate ? `else{F('required',${path});}` : '';
    return `let ${element}=${fallback};if(${test}){${readInto(node, element, path)}}${missing}`;
  };

  // The body of the decode function of a struct: its header bytes, each
  // field's slot, and the object literal of the record.
  const structDecoder = (node, bytes) => {
    const { fields, tag } = node;
    const size = fields.length;
    const lead = tag === undefined ? 0 : 1;
    let decodeText = '';
    if (bytes > 0) {
      decodeText +=
        `const b=r.bytes,p=r.pos;${structure(`p+${bytes}>r.end`, '""', 'length')}` +
        `const ${headsOf(bytes)};r.pos=p+${bytes};`;
    }
    // The record's properties; a branch's discriminator goes at its position
    // once the fields have their helpers.
    const parts = [];
    const decoded = new Map();
    let next = size;
    for (let fieldIndex = 0; fieldIndex < size; fieldIndex++) {
      const field = fields[fieldIndex];
      // A field only the writer has (Schema.resolve) is read, under the
      // writer's key on an error, and dropped.
      const isDropped = field.key === null;
      const where = quote(step(isDropped ? field.wire : field.key));
      const value = uniqueName('v');
      if (isInHeader(wireOf(field.node))) {
        const flag = marked(next++);
        if (isDropped) continue;
        if (isDroppedBit(field.node)) decodeText += `const ${value}=null;`;
        else {
          const fallback = field.defaultValue === null ? 'null' : quote(field.defaultValue);
          const missing = field.isRequired && validate ? `else{F('required',${where});}` : '';
          decodeText += `let ${value}=${fallback};if(${marked(field.index)}){${value}=${flag};}${missing}`;
        }
      } else if (isDropped) {
        decodeText += `if(${marked(field.index)}){let ${value};${readInto(field.node, value, where)}}`;
        continue;
      } else {
        decodeText += slotValue(
          field.node,
          field.isRequired,
          field.defaultValue,
          value,
          marked(field.index),
          where,
        );
      }
      if (node.order === undefined) parts.push(`${quote(field.key)}:${value}`);
      else decoded.set(field.key, value);
    }
    // A resolved record is built in the reader's key order, with the reader's
    // fields the writer does not have at their defaults.
    if (node.order !== undefined) {
      const { extras, order } = node;
      for (let i = 0; i < extras.length; i++) {
        decoded.set(extras[i].key, quote(extras[i].defaultValue));
      }
      for (let i = 0; i < order.length; i++) {
        const key = order[i];
        parts.push(`${quote(key)}:${decoded.get(key)}`);
      }
    }
    if (lead === 1) parts.splice(tag.position, 0, `${quote(tag.key)}:${slot(tag.values)}[t]`);
    decodeText += `return {${parts.join(',')}};`;
    return decodeText;
  };

  const structFunctions = (node) => {
    let functionNames = structs.get(node);
    if (functionNames !== undefined) return functionNames;
    functionNames = { encoder: uniqueName('e'), decoder: uniqueName('d') };
    structs.set(node, functionNames);
    const { fields } = node;
    const size = fields.length;
    // A branch of a union: its tag `t` fills the discriminator; the union
    // function has checked the value and written the tag already.
    const { tag } = node;
    const lead = tag === undefined ? 0 : 1;
    const bytes = headerBytes(fields);
    let encodeText = lead === 0 ? `if(typeof o!=='object'||Array.isArray(o))E('object','');` : '';
    if (bytes > 0) {
      encodeText += `w.ensure(${bytes});const s=w.pos;w.pos=s+${bytes};let ${masksOf(bytes)};`;
    }
    let next = size;
    for (let fieldIndex = 0; fieldIndex < size; fieldIndex++) {
      const field = fields[fieldIndex];
      const present = mark(field.index);
      const flag = isInHeader(wireOf(field.node)) ? mark(next++) : null;
      // A field only the writer has, or one the reader drops (Schema.resolve),
      // never travels, nor does a null one.
      if (field.key === null || field.node.type === 'null') continue;
      const key = quote(field.key);
      const where = quote(step(field.key));
      const value = uniqueName('v');
      encodeText += `const ${value}=o[${key}];`;
      if (flag !== null) {
        encodeText += `if(${value}!=null){${present};if(${value})${flag};}`;
        continue;
      }
      const { prefix, x } = ready(field.node, value, where);
      encodeText += `${prefix}if(${x}!=null){${present};${emit(field.node, x, where)}}`;
    }
    if (bytes > 0) encodeText += `const b=w.bytes;${storesOf(bytes)}`;
    define(`function ${functionNames.encoder}(w,o){${encodeText}}`);
    const decodeText = structDecoder(node, bytes);
    define(`function ${functionNames.decoder}(r${lead === 0 ? '' : ',t'}){${decodeText}}`);
    return functionNames;
  };

  // A union picks its branch by the discriminator on encode and by the tag on
  // decode; either one outside the union is an error even without validation,
  // since there is no branch to fall back to.
  const unionFunctions = (node) => {
    let functionNames = structs.get(node);
    if (functionNames !== undefined) return functionNames;
    functionNames = { encoder: uniqueName('e'), decoder: uniqueName('d') };
    structs.set(node, functionNames);
    const tag = slot(node.tag);
    const key = quote(node.key);
    const where = quote(step(node.key));
    const expected = quote(node.tag.expected);
    const wide = !byteTag(node.tag);
    // A branch the reader has no values of (Schema.resolve) has no case: its
    // tags fall through to the error.
    const cases = (call) => {
      const { branches } = node;
      let out = '';
      for (let branchIndex = 0; branchIndex < branches.length; branchIndex++) {
        const branch = branches[branchIndex];
        if (branch.node === null) continue;
        for (let i = 0; i < branch.count; i++) out += `case ${branch.first + i}:`;
        out += call(structFunctions(branch.node));
      }
      return out;
    };
    const encoder =
      `function ${functionNames.encoder}(w,o){if(typeof o!=='object'||Array.isArray(o))E('object','');` +
      `const t=${tag}.checkedPack(o[${key}]);switch(t){` +
      `${cases((branchNames) => `w.${wide ? 'uvar' : 'u8'}(t);return ${branchNames.encoder}(w,o);`)}}` +
      `E('union',${where},${expected});}`;
    define(encoder);
    const decoder =
      `function ${functionNames.decoder}(r){const t=r.${wide ? 'uvar' : 'u8'}();${truncated(where)}switch(t){` +
      `${cases((branchNames) => `return ${branchNames.decoder}(r,t);`)}}F('union',${where},${expected});}`;
    define(decoder);
    return functionNames;
  };

  const record = (node) => (node.kind === 'union' ? unionFunctions(node) : structFunctions(node));

  // The bodies of `write(w, v)` and `read(r)`.
  const bodies = () => {
    if (plan.kind === 'struct' || plan.kind === 'union') {
      const functionNames = record(plan);
      return {
        encode: `if(v==null)E('required','');${functionNames.encoder}(w,v);`,
        decode: `return ${functionNames.decoder}(r);`,
      };
    }
    if (plan.kind === 'scalar') {
      // A root scalar travels behind a presence byte.
      const { prefix, x } = ready(plan, 'v', '""');
      const encode = `${prefix}if(${x}==null)w.u8(0);else{w.u8(1);${writeScalar(plan, x, '""')}}`;
      const missing = plan.isRequired && validate ? `else{F('required',"");}` : '';
      const decode =
        `let x=null;const f=r.u8();${truncated('""')}${structure('!(f<2)', '""', 'presence')}` +
        `if(f===1){${readScalar(plan, 'x', '""')}}${missing}return x;`;
      return { encode, decode };
    }
    const encode = `if(v==null)E('required','');${emit(plan, 'v', '""')}`;
    const decode = `let x;${readInto(plan, 'x', '""')}return x;`;
    return { encode, decode };
  };

  const { encode, decode } = bodies();
  const body =
    `"use strict";\n${functions}function write(w,v){${encode}}\n` +
    `function read(r){${decode}}\nreturn {write,read};`;
  return { body, helpers };
};

// The `{ write, read }` of a plan: `write(w, v)` into a Writer, `read(r)` from
// a Reader (wire.js).
const build = (plan, context) => {
  const { body, helpers } = generate(plan, context);
  return codegen.compile(body)(helpers);
};

module.exports = { generate, build };
