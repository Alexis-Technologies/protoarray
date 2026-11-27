// The codegen backend: every struct of the plan becomes one specialised
// encode function and one decode function through `new Function`. Array and
// object literals give V8 packed arrays and one shared hidden class per
// schema, so decoded objects are as cheap to use as the ones JSON.parse
// builds. This is the only file that may compile source text; the platform
// test enforces it.
//
// The generated source is one `function eN(o){…}` and one `function
// dN(a,strict){…}` per struct, then `encode` and `decode` over the root;
// with the builder on, one `sN(o)` per struct that writes its JSON text and a
// `stringify` over the root (see the builder below). `H`
// holds the helpers (type nodes and codec slots), `F` throws a DecodeError,
// `E` an EncodeError and `N` re-throws one with a key or index prepended. A
// `path` below is a source expression that is only evaluated on an error
// branch.

const { expectedOf, fail, nest, refuse, step } = require('./errors.js');
const { WORD_BITS, isMap, listOf, put, member, quoted, text } = require('./types.js');

const toLiteral = JSON.stringify;

// Above this many records a collection's text comes from JSON.stringify of
// its wire: building the text by hand wins on small payloads (a call per
// value instead of a walk over a fresh array) and loses on long lists, where
// the native serializer's single pass is cheaper (see bench/bench.js).
const THRESHOLD_RECORDS = 64;

// Whether the runtime compiles source text: tried once, when the first schema
// that may use generated code is built. A program that never asks (`{ codegen:
// false }`, the schemas of a generated module) never tries, so a strict CSP
// never reports it.
let isProbed = false;
let canCompile = false;
const available = () => {
  if (!isProbed) {
    isProbed = true;
    try {
      // oxlint-disable-next-line no-new-func
      canCompile = new Function('return 1')() === 1;
    } catch {
      canCompile = false;
    }
  }
  return canCompile;
};

// True when `value` is not of an identity scalar's type: typeof, or a call for
// the one type typeof cannot tell.
const invalid = (node, value) => {
  if (node.type === 'integer') return `!Number.isInteger(${value})`;
  return `typeof ${value}!==${toLiteral(node.type)}`;
};

// An item or a value that travels as it is.
const isIdentity = (item) => item.kind === 'scalar' && item.pack === null;

const isRecord = (node) => {
  if (node.slot !== undefined) return true;
  return node.kind === 'struct' || node.kind === 'union';
};

// Whether a union has a branch the reader has no values of (Schema.resolve).
const dropsBranch = (node) => {
  const { branches } = node;
  for (let i = 0; i < branches.length; i++) if (branches[i].node === null) return true;
  return false;
};

// The source of a plan's codec and the helpers it reads through `H`. It is
// deterministic, so the source can be generated again on demand instead of
// being kept on every codec.
// One build: every writer reads its names (`uid`), its helpers (`H`) and its functions.
// oxlint-disable-next-line max-lines-per-function
const generate = (plan, options) => {
  // Whether the wire is checked on decode. The values given to encode are
  // trusted: checking them is metaschema's (`check`, `parse`).
  const { validate } = options;
  // Whether `stringify` builds the text itself (see textInto).
  const { builder } = options;
  const helpers = [];
  const slots = new Map();
  const functions = [];
  const structs = new Map();
  let counter = 0;
  const uniqueName = (prefix) => `${prefix}${counter++}`;

  // Everything the generated code needs arrives through `H`: a minifier may
  // rename module-level identifiers, parameters it cannot touch.
  const slot = (value) => {
    let index = slots.get(value);
    if (index === undefined) {
      index = helpers.length;
      helpers.push(value);
      slots.set(value, index);
    }
    return `H[${index}]`;
  };

  // Identity scalars are checked inline; the other types go through the type
  // table, as closures do.
  const pack = (node, value) => (node.pack === null ? value : `${slot(node)}.pack(${value})`);
  const unpack = (node, value) => (node.unpack === null ? value : `${slot(node)}.unpack(${value})`);
  // The wire check of an identity scalar (json has none).
  const check = (node, value, path) => {
    if (!validate.decode || node.check === null) return '';
    return `if(${invalid(node, value)})F(${toLiteral(node.code)},${path},${toLiteral(node.expected)});`;
  };

  // Statements that set `target` to the decoded form of a non-null scalar `source`:
  // a converted type checks and converts in one call, an identity type is
  // checked inline and travels as it is.
  const convert = (node, source, target, path) => {
    if (validate.decode && node.checkedUnpack !== undefined) {
      return (
        `${target}=${slot(node)}.checkedUnpack(${source});` +
        `if(${target}===undefined)F(${toLiteral(node.code)},${path},${toLiteral(node.expected)});`
      );
    }
    return `${check(node, source, path)}${target}=${unpack(node, source)};`;
  };

  // An own key of a fresh object; `__proto__` goes through put, which keeps it
  // from setting the prototype.
  const assign = (target, key, value) => {
    const guarded = `if(${key}==='__proto__')${slot(put)}(${target},${key},${value});`;
    return `${guarded}else ${target}[${key}]=${value};`;
  };

  // The statements of encodeInto for a Map: `[k0, v0, k1, v1, …]`.
  const encodeMap = (node, source, target, path) => {
    const nullCase = `${target}=null;`;
    const built = uniqueName('r');
    const i = uniqueName('i');
    const entry = uniqueName('e');
    const x = uniqueName('x');
    // An entry's path is its index: a key may be anything.
    const at = `${path}+"["+${i}+"]"`;
    return (
      `if(${source}==null)${nullCase}else{if(!${slot(isMap)}(${source}))E('map',${path});` +
      `const ${built}=[];let ${i}=0;for(const ${entry} of ${source}){let ${x};` +
      `${encodeInto(node.value, `${entry}[1]`, x, at)}${built}.push(${entry}[0],${x});${i}++;}` +
      `${target}=${built};}`
    );
  };

  // The statements of encodeInto for a dictionary: an object of the encoded values.
  const encodeDict = (node, source, target, path) => {
    const nullCase = `${target}=null;`;
    const { value } = node;
    const keys = uniqueName('k');
    const built = uniqueName('r');
    const i = uniqueName('i');
    const k = uniqueName('k');
    const x = uniqueName('x');
    const at = `${slot(member)}(${path},${k})`;
    const isObject = `if(typeof ${source}!=='object'||Array.isArray(${source}))E('object',${path});`;
    // Identity values travel in the same object.
    if (isIdentity(value)) {
      return `if(${source}==null)${nullCase}else{${isObject}${target}=${source};}`;
    }
    return (
      `if(${source}==null)${nullCase}else{${isObject}const ${built}={};` +
      `const ${keys}=Object.keys(${source});for(let ${i}=0;${i}<${keys}.length;${i}++){` +
      `const ${k}=${keys}[${i}];let ${x};` +
      `${encodeInto(value, `${source}[${k}]`, x, at)}${assign(built, k, x)}}${target}=${built};}`
    );
  };

  // Statements that set `target` to the wire form of `source`, null for a nullish
  // one. Nothing is checked but the shapes the wire is built from and the
  // values of a list of differences (`isEncodeChecked`), which only integers have
  // exactly. A slot (a reference by name or an embedded schema) is called as
  // it is.
  const encodeInto = (node, source, target, path) => {
    const nullCase = `${target}=null;`;
    if (node.kind === 'scalar') {
      if (node.isEncodeChecked !== true) {
        return `${target}=${source}==null?null:${pack(node, source)};`;
      }
      const failed = `E(${toLiteral(node.code)},${path},${toLiteral(expectedOf(node))});`;
      return (
        `if(${source}==null)${nullCase}else{${target}=${slot(node)}.checkedPack(${source});` +
        `if(${target}===undefined)${failed}}`
      );
    }
    if (node.slot !== undefined || node.kind === 'struct' || node.kind === 'union') {
      const callee =
        node.slot !== undefined ? `${slot(node.slot)}.codec.encode` : record(node).encoder;
      return (
        `if(${source}==null)${nullCase}else try{${target}=${callee}(${source});}` +
        `catch(error){throw N(error,${path});}`
      );
    }
    if (node.kind === 'map') return encodeMap(node, source, target, path);
    if (node.kind === 'dict') return encodeDict(node, source, target, path);
    const isArray = `if(!Array.isArray(${source}))E('array',${path});`;
    if (node.kind === 'tuple') {
      let out = '';
      const parts = [];
      for (let i = 0; i < node.items.length; i++) {
        const encodedItem = uniqueName('t');
        const at = `${path}+${toLiteral(`[${i}]`)}`;
        out += `let ${encodedItem};${encodeInto(node.items[i].node, `${source}[${i}]`, encodedItem, at)}`;
        parts.push(encodedItem);
      }
      return `if(${source}==null)${nullCase}else{${isArray}${out}${target}=[${parts}];}`;
    }
    const { item } = node;
    const length = uniqueName('n');
    const i = uniqueName('i');
    const result = uniqueName('r');
    const x = uniqueName('x');
    // A Set travels as the array of its elements; an array is taken as it is.
    let list = source;
    let head = isArray;
    if (node.container === 'set') {
      list = uniqueName('l');
      head =
        `const ${list}=Array.isArray(${source})?${source}:${slot(listOf)}(${source});` +
        `if(${list}===undefined)E('set',${path});`;
    }
    // Identity items travel in the same array.
    if (isIdentity(item)) return `if(${source}==null)${nullCase}else{${head}${target}=${list};}`;
    const at = `${path}+"["+${i}+"]"`;
    return (
      `if(${source}==null)${nullCase}else{${head}const ${length}=${list}.length,${result}=new Array(${length});` +
      `for(let ${i}=0;${i}<${length};${i}++){let ${x};` +
      `${encodeInto(item, `${list}[${i}]`, x, at)}${result}[${i}]=${x};}${target}=${result};}`
    );
  };

  // The statements of decodeInto for a dictionary.
  const dictInto = (node, source, target, path) => {
    const { value } = node;
    let out =
      `if(${source}===null||typeof ${source}!=='object'||Array.isArray(${source}))` +
      `F('structure',${path},'object');`;
    const keys = uniqueName('k');
    const result = uniqueName('r');
    const i = uniqueName('i');
    const k = uniqueName('k');
    const element = uniqueName('e');
    const x = uniqueName('x');
    const at = `${slot(member)}(${path},${k})`;
    const nullCheck =
      node.isValueRequired && validate.decode
        ? `F('type',${at},${toLiteral(expectedOf(value))});`
        : '';
    const loop =
      `const ${keys}=Object.keys(${source});for(let ${i}=0;${i}<${keys}.length;${i}++){` +
      `const ${k}=${keys}[${i}],${element}=${source}[${k}];`;
    if (value.kind === 'scalar' && value.pack === null) {
      const checks = check(value, element, at);
      if (checks !== '' || nullCheck !== '') {
        out += `${loop}if(${element}==null){${nullCheck}}else{${checks}}}`;
      }
      return `${out}${target}=${source};`;
    }
    const body = decodeInto(value, element, x, at);
    return (
      `${out}const ${result}={};${loop}let ${x}=null;if(${element}==null){${nullCheck}}else{${body}}` +
      `${assign(result, k, x)}}${target}=${result};`
    );
  };

  // The statements of decodeInto for a tuple, after its array check.
  const tupleInto = (node, source, target, path, out) => {
    const { items } = node;
    if (validate.decode) {
      out.push(`if(${source}.length!==${items.length})F('structure',${path},'length');`);
    }
    const parts = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      // An element the reader does not have (Schema.resolve) is not read.
      if (item.isSkipped === true) continue;
      const value = uniqueName('v');
      out.push(`const ${value}=${source}[${i}];`);
      parts.push(
        slotValue(
          item.node,
          item.isRequired,
          item.defaultValue,
          value,
          `${path}+${toLiteral(`[${i}]`)}`,
          out,
        ),
      );
    }
    // The reader's elements the writer does not have.
    if (node.extras !== undefined) {
      for (let i = 0; i < node.extras.length; i++) {
        parts.push(toLiteral(node.extras[i].defaultValue));
      }
    }
    out.push(`${target}=[${parts}];`);
    return out.join('');
  };

  // Statements that set `target` from a non-null `source`. `path` is a source
  // expression evaluated only on error branches, relative to the enclosing
  // struct function: the caller prepends its own key through N.
  const decodeInto = (node, source, target, path) => {
    if (node.kind === 'scalar') return convert(node, source, target, path);
    if (node.slot !== undefined || node.kind === 'struct' || node.kind === 'union') {
      const callee =
        node.slot !== undefined ? `${slot(node.slot)}.codec.decode` : record(node).decoder;
      return `try{${target}=${callee}(${source},strict);}catch(error){throw N(error,${path});}`;
    }
    if (node.kind === 'dict') return dictInto(node, source, target, path);
    const out = [`if(!Array.isArray(${source}))F('structure',${path},'array');`];
    if (node.kind === 'tuple') return tupleInto(node, source, target, path, out);
    if (node.kind === 'map') {
      const count = uniqueName('n');
      const i = uniqueName('i');
      const k = uniqueName('k');
      const entry = uniqueName('e');
      const built = uniqueName('r');
      const x = uniqueName('x');
      const at = `${path}+"["+(${i}/2)+"]"`;
      const nullCheck =
        node.isValueRequired && validate.decode
          ? `F('type',${at},${toLiteral(expectedOf(node.value))});`
          : '';
      out.push(
        `const ${count}=${source}.length;if(${count}%2!==0)F('structure',${path},'length');` +
          `const ${built}=new Map();for(let ${i}=0;${i}<${count};${i}+=2){` +
          `const ${k}=${source}[${i}],${entry}=${source}[${i}+1];${check(node.key, k, at)}let ${x}=null;` +
          `if(${entry}==null){${nullCheck}}else{${decodeInto(node.value, entry, x, at)}}` +
          `${built}.set(${k},${x});}${target}=${built};`,
      );
      return out.join('');
    }
    const { item } = node;
    const isSet = node.container === 'set';
    const length = uniqueName('n');
    const i = uniqueName('i');
    const element = uniqueName('e');
    const result = uniqueName('r');
    const x = uniqueName('x');
    const at = `${path}+"["+${i}+"]"`;
    const nullCheck =
      node.isItemRequired && validate.decode
        ? `F('type',${at},${toLiteral(expectedOf(item))});`
        : '';
    const loop = `const ${length}=${source}.length;for(let ${i}=0;${i}<${length};${i}++){const ${element}=${source}[${i}];`;
    if (item.kind === 'scalar' && item.pack === null) {
      const checks = check(item, element, at);
      if (checks !== '' || nullCheck !== '') {
        out.push(`${loop}if(${element}==null){${nullCheck}}else{${checks}}}`);
      }
      out.push(isSet ? `${target}=new Set(${source});` : `${target}=${source};`);
      return out.join('');
    }
    const body = decodeInto(item, element, x, at);
    out.push(
      `const ${result}=new Array(${source}.length);${loop}let ${x}=null;` +
        `if(${element}==null){${nullCheck}}else{${body}}${result}[${i}]=${x};}` +
        (isSet ? `${target}=new Set(${result});` : `${target}=${result};`),
    );
    return out.join('');
  };

  // One slot (a field or a tuple element): the required check, the wire
  // check, the default and the conversion. Returns the expression to use.
  const slotValue = (node, isRequired, defaultValue, value, path, out) => {
    const requiredCheck = isRequired && validate.decode ? `F('required',${path});` : '';
    const fallback = defaultValue === null ? 'null' : toLiteral(defaultValue);
    if (node.kind === 'scalar') {
      if (node.pack === null) {
        const checks = check(node, value, path);
        if (requiredCheck !== '' || checks !== '') {
          out.push(`if(${value}==null){${requiredCheck}}else{${checks}}`);
        }
        // A validated required slot is never nullish past its check; any other
        // slot normalises undefined to null (or to its default).
        return requiredCheck !== '' ? value : `(${value}==null?${fallback}:${value})`;
      }
      const result = uniqueName('w');
      out.push(
        `let ${result}=${fallback};if(${value}==null){${requiredCheck}}else{${convert(node, value, result, path)}}`,
      );
      return result;
    }
    const decoded = uniqueName('w');
    out.push(
      `let ${decoded}=null;if(${value}==null){${requiredCheck}}else{${decodeInto(node, value, decoded, path)}}`,
    );
    return decoded;
  };

  // The encode function of a struct. A branch of a union: its tag `t` leads
  // the wire and fills the discriminator; the union function has checked the
  // value already.
  const structEncoder = (node, name) => {
    const size = node.fields.length;
    const lead = node.tag === undefined ? 0 : 1;
    const width = size + lead;
    const tail = node.tail + lead;
    const encodeLines =
      lead === 0 ? [`if(typeof o!=='object'||Array.isArray(o))E('object','');`] : [];
    const values = lead === 0 ? [] : ['t'];
    for (const field of node.fields) {
      if (field.key === null) {
        // A field only the writer has (Schema.resolve): null on the wire.
        values.push('null');
        continue;
      }
      const value = uniqueName('v');
      const decoded = uniqueName('w');
      const key = toLiteral(field.key);
      const where = toLiteral(step(field.key));
      encodeLines.push(
        `const ${value}=o[${key}];let ${decoded};${encodeInto(field.node, value, decoded, where)}`,
      );
      values.push(decoded);
    }
    if (node.isSparse && size <= WORD_BITS) {
      encodeLines.push('const r=[0];let m=0;');
      for (let i = 0; i < size; i++) {
        encodeLines.push(`if(${values[i]}!==null){m|=${1 << i};r.push(${values[i]});}`);
      }
      encodeLines.push('r[0]=m;return r;');
    } else if (node.isSparse) {
      // One [mask, ...present values] segment per 31 fields; `l` is where the
      // last segment with something in it ends, the first one always kept.
      encodeLines.push('const r=[0];let m=0,s=0,l=0;');
      for (let i = 0; i < size; i++) {
        if (i > 0 && i % WORD_BITS === 0) {
          encodeLines.push(
            `r[s]=m;${i === WORD_BITS ? '' : 'if(m!==0)'}l=r.length;s=r.length;r.push(0);m=0;`,
          );
        }
        encodeLines.push(
          `if(${values[i]}!==null){m|=${1 << (i % WORD_BITS)};r.push(${values[i]});}`,
        );
      }
      encodeLines.push('r[s]=m;if(m!==0)l=r.length;if(l<r.length)r.length=l;return r;');
    } else if (tail === width) {
      encodeLines.push(`return [${values}];`);
    } else {
      encodeLines.push(
        `const r=[${values}];let l=${width};while(l>${tail}&&r[l-1]===null)l--;` +
          `if(l<${width})r.length=l;return r;`,
      );
    }
    functions.push(`function ${name}(o${lead === 0 ? '' : ',t'}){${encodeLines.join('')}}`);
  };

  // The decode function of a struct, its tag in `t` for a union's branch.
  const structDecoder = (node, name) => {
    const size = node.fields.length;
    const { tag } = node;
    const lead = tag === undefined ? 0 : 1;
    const width = size + lead;
    const decodeLines = lead === 0 ? [`if(!Array.isArray(a))F('structure',"",'array');`] : [];
    const mask = `if(typeof m!=='number'||(m|0)!==m||m<0)F('structure',"",'mask');`;
    if (node.isSparse) {
      decodeLines.push(`${size <= WORD_BITS ? 'const' : 'let'} m=a[0];${mask}let p=1;`);
    } else decodeLines.push(`const n=a.length;if(strict&&n>${width})F('extra',"");`);
    const read = node.isSparse
      ? (i) => `(m&${1 << (i % WORD_BITS)})!==0?a[p++]:null`
      : (i) => `n>${i + lead}?a[${i + lead}]:null`;
    const parts = [];
    const decoded = new Map();
    for (const field of node.fields) {
      // A later segment may be missing: its fields are all null.
      if (node.isSparse && field.index > 0 && field.index % WORD_BITS === 0) {
        decodeLines.push(`m=p<a.length?a[p++]:0;${mask}`);
      }
      // A field the reader does not have (Schema.resolve) is not read; in a
      // sparse record its value still takes its place.
      if (field.key === null) {
        if (node.isSparse) decodeLines.push(`if((m&${1 << (field.index % WORD_BITS)})!==0)p++;`);
        continue;
      }
      const wire = uniqueName('v');
      decodeLines.push(`const ${wire}=${read(field.index)};`);
      const where = toLiteral(step(field.key));
      const value = slotValue(
        field.node,
        field.isRequired,
        field.defaultValue,
        wire,
        where,
        decodeLines,
      );
      if (node.order === undefined) parts.push(`${toLiteral(field.key)}:${value}`);
      else decoded.set(field.key, value);
    }
    // A resolved record is built in the reader's key order, with the reader's
    // fields the writer does not have at their defaults.
    if (node.order !== undefined) {
      for (const extra of node.extras) decoded.set(extra.key, toLiteral(extra.defaultValue));
      for (const key of node.order) parts.push(`${toLiteral(key)}:${decoded.get(key)}`);
    }
    if (lead === 1) parts.splice(tag.position, 0, `${toLiteral(tag.key)}:${slot(tag.values)}[t]`);
    if (node.isSparse) decodeLines.push(`if(strict&&p!==a.length)F('extra',"");`);
    decodeLines.push(`return {${parts}};`);
    functions.push(`function ${name}(a,strict${lead === 0 ? '' : ',t'}){${decodeLines.join('')}}`);
  };

  const structFunctions = (node) => {
    let functionNames = structs.get(node);
    if (functionNames !== undefined) return functionNames;
    functionNames = { encoder: uniqueName('e'), decoder: uniqueName('d') };
    structs.set(node, functionNames);
    structEncoder(node, functionNames.encoder);
    structDecoder(node, functionNames.decoder);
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
    const key = toLiteral(node.key);
    const where = toLiteral(step(node.key));
    const expected = toLiteral(node.tag.expected);
    // A branch the reader has no values of (Schema.resolve) has no case: its
    // tags fall through to the error.
    const cases = (call) => {
      const out = [];
      for (const branch of node.branches) {
        if (branch.node === null) continue;
        for (let i = 0; i < branch.count; i++) out.push(`case ${branch.first + i}:`);
        out.push(`return ${call(structFunctions(branch.node))};`);
      }
      return out.join('');
    };
    const dropped = dropsBranch(node);
    functions.push(
      `function ${functionNames.encoder}(o){if(typeof o!=='object'||Array.isArray(o))E('object','');const v=o[${key}];` +
        `const t=${tag}.checkedPack(v);switch(t){${cases((branchNames) => `${branchNames.encoder}(o,t)`)}}` +
        `E('union',${where},${expected});}`,
    );
    functions.push(
      `function ${functionNames.decoder}(a,strict){if(!Array.isArray(a))F('structure',"",'array');const t=a[0];` +
        `if(!${tag}.check(t))F('union',${where},${expected});` +
        `switch(t){${cases((branchNames) => `${branchNames.decoder}(a,strict,t)`)}}` +
        `${dropped ? `F('union',${where},${expected});` : ''}}`,
    );
    return functionNames;
  };

  const record = (node) => (node.kind === 'union' ? unionFunctions(node) : structFunctions(node));

  // The builder: `stringify` writes the JSON text of the wire as it encodes,
  // with the checks and errors of encode, in its order, and the text
  // JSON.stringify of the wire would give. `target` is set to null for a null on
  // the wire and to its text otherwise; `key` is the position the value has in
  // its array, for a toJSON. A record or a collection of records is written by
  // hand; any other value is encoded, then written as JSON.stringify would.
  const quote = (decoded) => `${slot(quoted)}(${decoded})`;

  // The text of a scalar's wire `decoded`, not null: typeof tells a trusted value of
  // another type (written as it is) from one of the type.
  const textOf = (node, decoded, key) => {
    const keyText = `${slot(text)}(${decoded},${key})`;
    const number = `(${decoded}-${decoded}===0?''+${decoded}:'null')`;
    if (node.type === 'json' || node.type === 'null') return keyText;
    if (node.pack === null) {
      if (node.type === 'number' || node.type === 'integer') {
        return `(typeof ${decoded}==='number'?${number}:${keyText})`;
      }
      if (node.type === 'boolean') {
        return `(${decoded}===true?'true':${decoded}===false?'false':${keyText})`;
      }
      return `(typeof ${decoded}==='string'?${quote(decoded)}:${keyText})`;
    }
    return `(typeof ${decoded}==='number'?${number}:${keyText})`;
  };

  const textInto = (node, source, target, path, key) => {
    // An embedded schema's codec writes its own layout: it is called as it is.
    const recordArray =
      node.slot === undefined &&
      node.kind === 'array' &&
      node.container === undefined &&
      isRecord(node.item);
    if (!isRecord(node) && !recordArray) {
      const result = uniqueName('w');
      return (
        `let ${result};${encodeInto(node, source, result, path)}` +
        `${target}=${result}===null?null:${textOf(node, result, key)};`
      );
    }
    const nullCase = `${target}=null;`;
    if (!recordArray) {
      // An embedded schema writes its own text where its codec can; a nested
      // record is written in place.
      const callee = node.slot === undefined ? null : `${slot(node.slot)}.codec`;
      let write = '';
      if (callee !== null) {
        write =
          `${target}=${callee}.stringify!==undefined?${callee}.stringify(${source}):` +
          `${slot(text)}(${callee}.encode(${source}),${key});`;
      } else if (node.kind === 'union') write = `${target}=${builderFunctions(node)}(${source});`;
      else write = structText(node, source, target, null);
      return `if(${source}==null)${nullCase}else try{${write}}catch(error){throw N(error,${path});}`;
    }
    const length = uniqueName('n');
    const i = uniqueName('i');
    const x = uniqueName('x');
    const decoded = uniqueName('w');
    const at = `${path}+"["+${i}+"]"`;
    return (
      `if(${source}==null)${nullCase}else{if(!Array.isArray(${source}))E('array',${path});` +
      `const ${length}=${source}.length;if(${length}>${THRESHOLD_RECORDS}){let ${decoded};` +
      `${encodeInto(node, source, decoded, path)}${target}=JSON.stringify(${decoded});}else{` +
      `let s='[';for(let ${i}=0;${i}<${length};${i}++){let ${x};` +
      `${textInto(node.item, `${source}[${i}]`, x, at, i)}` +
      `s+=(${i}===0?'':',')+(${x}===null?'null':${x});}${target}=s+']';}}`
    );
  };

  // A function for a union, a union's branch or the root; a record nested in
  // another is written in place instead (structText).
  const builderFunctions = (node) => {
    const name = uniqueName('s');
    if (node.kind === 'union') unionBuilder(node, name);
    else {
      const output = uniqueName('d');
      const body = structText(node, 'o', output, node.tag === undefined ? null : 't');
      const params = node.tag === undefined ? 'o' : 'o,t';
      functions.push(`function ${name}(${params}){let ${output};${body}return ${output};}`);
    }
    return name;
  };

  // Statements that set `target` to the text of the record in `o` (a variable),
  // its tag in `t` for a union's branch. Inlined where a record nests in
  // another: a call per nested record costs more than the text it writes.
  const structText = (node, object, target, tag) => {
    const size = node.fields.length;
    const lead = tag === null ? 0 : 1;
    const width = size + lead;
    const tail = node.tail + lead;
    const out =
      lead === 0
        ? [`if(typeof ${object}!=='object'||Array.isArray(${object}))E('object','');`]
        : [];
    const texts = lead === 0 ? [] : [`''+${tag}`];
    const presentCount = uniqueName('p');
    const result = uniqueName('r');
    const pending = uniqueName('q');
    const mask = uniqueName('m');
    const segment = uniqueName('s');
    // A sparse record's positions depend on what is present: `presentCount` counts them.
    if (node.isSparse) out.push(`let ${presentCount}=1;`);
    for (const field of node.fields) {
      const x = uniqueName('t');
      if (node.isSparse && field.index > 0 && field.index % WORD_BITS === 0) {
        out.push(`${presentCount}++;`);
      }
      if (field.key === null) out.push(`const ${x}=null;`);
      else {
        const value = uniqueName('v');
        const key = toLiteral(field.key);
        const where = toLiteral(step(field.key));
        const position = node.isSparse ? presentCount : field.index + lead;
        out.push(
          `const ${value}=${object}[${key}];let ${x};${textInto(field.node, value, x, where, position)}`,
        );
        if (node.isSparse) out.push(`if(${x}!==null)${presentCount}++;`);
      }
      texts.push(x);
    }
    const textAt = (x) => (lead === 1 && x === texts[0] ? x : `(${x}===null?'null':${x})`);
    if (node.isSparse) {
      // One mask and its present values per 31 fields; the first segment is
      // always kept, a later one up to the last that has something in it.
      out.push(`let ${result}='',${pending}='',${mask}=0,${segment}='';`);
      for (let i = 0; i < size; i++) {
        if (i > 0 && i % WORD_BITS === 0) {
          out.push(
            i === WORD_BITS
              ? `${result}='['+${mask}+${segment};`
              : `${pending}+=','+${mask}+${segment};if(${mask}!==0){${result}+=${pending};${pending}='';}`,
          );
          out.push(`${mask}=0;${segment}='';`);
        }
        out.push(
          `if(${texts[i]}!==null){${mask}|=${1 << (i % WORD_BITS)};${segment}+=','+${texts[i]};}`,
        );
      }
      out.push(
        size > WORD_BITS
          ? `${pending}+=','+${mask}+${segment};if(${mask}!==0)${result}+=${pending};${target}=${result}+']';`
          : `${target}='['+${mask}+${segment}+']';`,
      );
      return out.join('');
    }
    // The trailing run of optional fields is trimmed of its nulls: `q` holds
    // the nulls that a value after them would keep.
    let head = '';
    for (let i = 0; i < tail; i++) head += `${i === 0 ? '' : "+','+"}${textAt(texts[i])}`;
    if (tail === width) {
      out.push(`${target}='['+${head}+']';`);
      return out.join('');
    }
    out.push(`let ${segment}='['${tail === 0 ? '' : `+${head}`},${pending}='';`);
    for (let i = tail; i < width; i++) {
      const separator = i === 0 ? '' : ',';
      out.push(
        `if(${texts[i]}!==null){${segment}+=${pending}+'${separator}'+${texts[i]};${pending}='';}else ${pending}+='${separator}null';`,
      );
    }
    out.push(`${target}=${segment}+']';`);
    return out.join('');
  };

  const unionBuilder = (node, name) => {
    const tag = slot(node.tag);
    const key = toLiteral(node.key);
    const where = toLiteral(step(node.key));
    const out = [];
    for (const branch of node.branches) {
      if (branch.node === null) continue;
      for (let i = 0; i < branch.count; i++) out.push(`case ${branch.first + i}:`);
      out.push(`return ${builderFunctions(branch.node)}(o,t);`);
    }
    functions.push(
      `function ${name}(o){if(typeof o!=='object'||Array.isArray(o))E('object','');` +
        `const t=${tag}.checkedPack(o[${key}]);switch(t){${out.join('')}}` +
        `E('union',${where},${toLiteral(node.tag.expected)});}`,
    );
  };

  let encodeBody = '';
  let decodeBody = '';
  if (plan.kind === 'struct' || plan.kind === 'union') {
    const functionNames = record(plan);
    encodeBody = `return v==null?null:${functionNames.encoder}(v);`;
    decodeBody = `return ${functionNames.decoder}(v,strict);`;
  } else {
    const isRequired = plan.kind === 'scalar' && plan.isRequired;
    const requiredCheck = isRequired && validate.decode ? `F('required',"");` : '';
    encodeBody = `let w;${encodeInto(plan, 'v', 'w', '""')}return w;`;
    decodeBody =
      plan.kind === 'scalar'
        ? `let w=null;if(v==null){${requiredCheck}}else{${decodeInto(plan, 'v', 'w', '""')}}return w;`
        : `let w;${decodeInto(plan, 'v', 'w', '""')}return w;`;
  }
  // The builder serves the payloads it writes by hand: a record, a union, a
  // collection.
  const stringify =
    builder && (plan.kind === 'struct' || plan.kind === 'union' || plan.kind === 'array');
  let stringifyBody = '';
  if (stringify && plan.kind === 'array') {
    stringifyBody = `let t;${textInto(plan, 'v', 't', '""', '""')}return t===null?'null':t;`;
  } else if (stringify) {
    stringifyBody = `return v==null?'null':${builderFunctions(plan)}(v);`;
  }
  const body = [
    '"use strict";',
    ...functions,
    `function encode(v){${encodeBody}}`,
    `function decode(v,strict){${decodeBody}}`,
    stringify ? `function stringify(v){${stringifyBody}}` : '',
    `return {encode,decode${stringify ? ',stringify' : ''}};`,
  ].join('\n');
  return { body, helpers };
};

// The one place source text becomes a function: the body of a generated
// codec, with its helpers `H` and the error functions `F`, `N` and `E` as
// parameters. The binary wire's generator (src/binary/generate.js) compiles
// through it too, so the platform test's count of `new Function` holds.
const compile = (body) => {
  // oxlint-disable-next-line no-new-func
  const factory = new Function('H', 'F', 'N', 'E', body);
  return (helpers) => factory(helpers, fail, nest, refuse);
};

const build = (plan, options) => {
  const { body, helpers } = generate(plan, options);
  const codec = compile(body)(helpers);
  // Off the public surface, for debugging through the codec symbol: generated
  // again when read, so a codec does not hold its source text.
  Object.defineProperty(codec, 'source', { get: () => generate(plan, options).body });
  return codec;
};

module.exports = { available, generate, compile, build };
