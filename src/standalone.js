// The `./standalone` subpath: a schema's codec as the source of a module, for
// runtimes that forbid compiling source text (a strict CSP, Cloudflare
// Workers, Vercel Edge), where the generated code of a schema is otherwise
// replaced by the closures backend.
//
// `toSource(schemas, { runtime, format, binary })` writes a CommonJS or ES
// module with the code codegen.js generates for each schema and every schema
// they reach, the functions it calls written as the expressions that make
// them (`recipe`s from types.js):
//
// - `runtime: 'import'` (the default) imports this package and builds real
//   Schema instances from the snapshots they were read from with `{ compiled
//   }`, the entities of one snapshot together (Schema.fromModel): the full
//   API, `instanceof` the package's errors, and an error when the module is
//   older than the schema (ALX_ERR_COMPILED_MISMATCH). metaschema is not needed;
// - `runtime: 'inline'` carries its own runtime instead: the source of the
//   closed kernels of errors.js, types.js, layouts.js, the browser base64 and
//   `inline` below, and exports plain objects with `encode`, `decode`,
//   `stringify` and `parse`. Nothing to import; errors are told by their
//   `name` and `code`.
//
// With `binary: true` each schema's codec of the binary wire (./binary) is
// written next to its text codec, as binary/generate.js generates it: an
// import module carries it as `compiled.binary`, which `toBinary` and
// `fromBinary` of `./binary` run instead of building one; an inline module
// embeds the wire kernel (binary/wire.js) too and its schemas get `toBinary`
// and `fromBinary`. A schema with no binary form is refused.
//
// `runtime` is what modules of the first kind import.

const {
  Schema,
  SETTINGS,
  ENTITY,
  SHAPE,
  RECURSIVE,
  codecOptions,
  registrar,
} = require('./schema.js');
const codegen = require('./codegen.js');
const errors = require('./errors.js');
const types = require('./types.js');
const layouts = require('./layouts.js');
const base64 = require('./runtime/browser.js');
const binaryCodegen = require('./binary/generate.js');
const wire = require('./binary/wire.js');
const { inspect, readsNumbers } = require('./binary/inspect.js');
const { SchemaDefinitionError } = errors;
const { PLAN, CODEC, children, isSchema } = require('./plan.js');

// What an import module is written against: the helpers of generated code,
// the recipes of types.js, the runtime below. A module written for a later
// ABI refuses to load rather than run against helpers it does not know; one
// written for an earlier ABI still loads, since the number moves only when
// something is added (an addition leaves what older modules call as it was),
// never when something is removed or changes shape, which would be a new
// major. 1: 2.0. 2: the binary codec next to the text one (`compiled.binary`,
// `R.depth`, the slots' `write` and `read`, the recipe `T.isBytes`). 3: the
// option `strings` of a schema (3.1).
const ABI = 3;
// What a module that uses nothing of ABI 3 is written against: the least
// number that has what a module needs, so it loads on every runtime that can
// run it, and one that cannot says so by the number.
const PLAIN_ABI = 2;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const RUNTIMES = new Set(['import', 'inline']);
const FORMATS = new Set(['cjs', 'esm']);
const OPTION_KEYS = new Set(['runtime', 'format', 'binary']);

// The options a schema of the module is built with again, without its
// compiled codecs. A built-in fingerprint travels by name when it is not the
// default, so what the module derives at runtime (`list`) has the same id as
// here; a fingerprint function has no source: the id travels instead. A limit
// of the nesting is written only when there is one, since JSON has no
// Infinity.
const OPTIONS = ['validate', 'sparse', 'layout', 'intern', 'delta', 'stringify', 'references'];

const invalid = (text) => new SchemaDefinitionError(text, { code: 'ALX_ERR_INVALID_OPTIONS' });

// A collection in a layout of its own inside a record: its record's codec in
// the layout, and the string table where the schema has one. Closed.
const nesting = (kernelLayouts) => (spec) => {
  let codec = kernelLayouts[spec.layout](spec.codec, spec.record, spec.validate);
  if (spec.interned) codec = kernelLayouts.withTable(codec, spec.validate.decode);
  return { codec };
};

const runtime = {
  types,
  fail: errors.fail,
  nest: errors.nest,
  refuse: errors.refuse,
  // A slot over a schema of the module, read when the codec is called: a
  // schema may reach one defined after it, itself included. The binary codec
  // reads the one the schema carries: every schema of a module written with
  // `binary` has one.
  slot: (target) => ({
    get codec() {
      return target()[CODEC];
    },
    get write() {
      return target()[SETTINGS].compiled.binary.write;
    },
    get read() {
      return target()[SETTINGS].compiled.binary.read;
    },
  }),
  nested: nesting(layouts),
  // The binary codec of a recursive schema counted against its `maxDepth`, as
  // ./binary.js counts one it builds: a module's codec is guarded where it is
  // written, so a slot that reaches it through `compiled.binary` is counted too.
  depth: (codec, limit) => layouts.guardedBinary(codec, limit),
  // The generated codecs a schema of the module was built with, for another
  // build of the same entity.
  compiled: (schema) => schema[SETTINGS].compiled,
  check: (abi) => {
    if (Number.isInteger(abi) && abi >= 1 && abi <= ABI) return;
    const text =
      `The module was generated for ABI ${abi} of protoarray, this version takes 1 to ${ABI}: ` +
      'generate it again';
    throw new SchemaDefinitionError(text, { code: 'ALX_ERR_COMPILED_MISMATCH' });
  },
};

// What an inline module written with `binary` gives its schemas: ./binary's
// work around a binary codec, `toBinary` and `fromBinary`. Closed, like the
// kernels it runs on (the wire kernel among them), and written into a module
// only with `binary`, so one without it carries nothing of that wire.
const inlineBinary = (kernelErrors, kernelTypes, kernelLayouts, kernelWire) => {
  const { DecodeError, decodeError, boundary } = kernelErrors;
  // The binary wire's `toBinary` and `fromBinary` of a schema: one writer and
  // one reader, reset on each message; a call made while the schema is
  // encoding (from a toJSON of a json value) takes ones of its own, and
  // `isBusy` is restored, not cleared, so the outer call keeps its claim.
  return (spec, schema) => {
    // A recursive schema's codec is counted against its `maxDepth`, slots
    // included: they read `schema.binary`, which is the counted one.
    const codec =
      spec.maxDepth === undefined
        ? spec.binary
        : kernelLayouts.guardedBinary(spec.binary, spec.maxDepth);
    const { write, read } = codec;
    // Made on the first call: a schema only reached through slots needs none.
    let writer = null;
    let reader = null;
    let isBusy = false;
    schema.toBinary = (value) => {
      let current = null;
      if (isBusy) current = new kernelWire.Writer(spec.isUtf8 === true);
      else {
        if (writer === null) writer = new kernelWire.Writer(spec.isUtf8 === true);
        current = writer;
      }
      const was = isBusy;
      isBusy = true;
      let bytes = null;
      try {
        current.reset();
        write(current, value);
        bytes = current.finish();
      } catch (error) {
        isBusy = was;
        throw boundary(error, spec.name, false);
      }
      isBusy = was;
      return bytes;
    };
    schema.fromBinary = (bytes) => {
      if (!kernelTypes.isBytes(bytes)) {
        throw decodeError('structure', '', 'bytes', { schema: spec.name });
      }
      let current = null;
      if (isBusy) current = new kernelWire.Reader();
      else {
        if (reader === null) reader = new kernelWire.Reader();
        current = reader;
      }
      const was = isBusy;
      isBusy = true;
      let value = undefined;
      try {
        value = read(current.reset(bytes, spec.hasNumbers));
        // Nothing follows a message: bytes past it are another schema's, or garbage.
        if (current.pos !== current.end) throw decodeError('extra', '');
      } catch (error) {
        isBusy = was;
        current.release();
        // Where the reader stood when it refused the message.
        if (error instanceof DecodeError) error.offset = Math.min(current.pos, current.end);
        throw boundary(error, spec.name, true);
      }
      isBusy = was;
      current.release();
      return value;
    };
    Object.defineProperty(schema, 'binary', { value: codec });
  };
};

// What an inline module defines its schemas with: Schema's work around a
// codec (the layouts, the string table, the shape of the value, the schema's
// name on its errors), and `binary` (inlineBinary above, or null) around a
// binary codec where the module carries one, no more. Closed, like the kernels
// it runs on, and given `nesting` from outside, since its source is written
// into the module apart.
const inline = (kernelErrors, kernelTypes, kernelLayouts, nested, binary) => {
  const { encodeError, parseText, boundary } = kernelErrors;
  const define = (spec) => {
    let codec = spec.codec;
    const { validate } = spec;
    if (spec.layout === 'flat' || spec.layout === 'columns') {
      codec = kernelLayouts[spec.layout](codec, spec.record, validate);
    }
    if (spec.interned) codec = kernelLayouts.withTable(codec, validate.decode);
    if (spec.maxDepth !== undefined) codec = kernelLayouts.guarded(codec, spec.maxDepth);
    const run = (call) => (spec.interned ? kernelLayouts.isolated(call) : call());
    const encodeWith = (target, value, method) => {
      if (spec.kind !== 'scalar' && (value === null || typeof value !== 'object')) {
        const form = spec.kind === 'array' || spec.kind === 'tuple' ? 'array' : 'object';
        throw encodeError(form, '', '', { schema: spec.name });
      }
      try {
        return run(() => target[method](value));
      } catch (error) {
        throw boundary(error, spec.name, false);
      }
    };
    const schema = {
      name: spec.name,
      id: spec.id,
      keys: spec.keys,
      layout: spec.layout,
      backend: 'standalone',
      encode: (value) => encodeWith(codec, value, 'encode'),
      decode: (array, options) => {
        const isStrict = options !== undefined && options !== null && options.strict === true;
        try {
          return run(() => codec.decode(array, isStrict));
        } catch (error) {
          throw boundary(error, spec.name, true);
        }
      },
      stringify: (value) =>
        codec.stringify === undefined
          ? JSON.stringify(schema.encode(value))
          : encodeWith(codec, value, 'stringify'),
      parse: (text, options) => {
        const array = parseText(text, '', spec.name);
        return schema.decode(array, options);
      },
      toString: () => spec.canonical,
    };
    Object.defineProperty(schema, 'codec', { value: codec });
    if (spec.binary !== undefined) binary(spec, schema);
    return schema;
  };
  return {
    define,
    slot(target) {
      return {
        get codec() {
          return target().codec;
        },
        get write() {
          return target().binary.write;
        },
        get read() {
          return target().binary.read;
        },
      };
    },
    nested: nested(kernelLayouts),
    types: kernelTypes,
  };
};

const optionsOf = (options) => {
  const source = options === undefined || options === null ? {} : options;
  if (typeof source !== 'object') throw invalid('Invalid options: expected an object');
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    if (!OPTION_KEYS.has(keys[i])) throw invalid(`Invalid option "${keys[i]}"`);
  }
  const { runtime: kind = 'import', format = 'cjs', binary = false } = source;
  if (!RUNTIMES.has(kind)) throw invalid('Invalid option "runtime": import or inline');
  if (!FORMATS.has(format)) throw invalid('Invalid option "format": cjs or esm');
  if (typeof binary !== 'boolean') throw invalid('Invalid option "binary": true or false');
  return { kind, format, binary };
};

// The schemas to write, as `[name, schema]` pairs: one as the module's
// default export (named null), or several by the names they are exported
// under.
const exportsOf = (input) => {
  if (isSchema(input)) return [[null, input]];
  if (input === null || typeof input !== 'object') {
    throw new SchemaDefinitionError('A schema or a record of schemas expected', {
      code: 'ALX_ERR_SCHEMA_EXPECTED',
    });
  }
  const keys = Object.keys(input);
  const entries = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const schema = input[key];
    if (!IDENTIFIER.test(key)) throw invalid(`"${key}" is not a name a module can export`);
    if (!isSchema(schema)) {
      throw new SchemaDefinitionError(`"${key}" is not a schema`, {
        code: 'ALX_ERR_SCHEMA_EXPECTED',
      });
    }
    entries.push([key, schema]);
  }
  return entries;
};

// The schemas of the module a plan calls through slots: the entities it
// references, its own included. A collection in a layout of its own inside a
// record has no snapshot: its codec is written in place (`R.nested`).
const reached = (node, out) => {
  if (node === null || node.kind === 'scalar') return;
  if (node.slot !== undefined) {
    if (node.slot.schema.snapshot !== null) {
      out.add(node.slot.schema);
      return;
    }
    return void reached(node.slot.schema[PLAN].item, out);
  }
  const nodes = children(node);
  for (let i = 0; i < nodes.length; i++) reached(nodes[i], out);
};

// What the record of a flat or columns collection is for the layouts.
const recordOf = (plan) => {
  const fields = [];
  for (let i = 0; i < plan.item.fields.length; i++) {
    const field = plan.item.fields[i];
    fields.push({
      index: field.index,
      key: field.key,
      wire: field.wire,
      node: { delta: field.node.delta === true, expected: field.node.expected },
    });
  }
  return { fields };
};

// A helper of generated code as the expression that makes it again: a type
// node by its recipe, a schema of the module by its name, a nested layout in
// place.
const recipeOf = (helper, names) => {
  if (Array.isArray(helper)) return JSON.stringify(helper);
  if (helper.recipe !== undefined) return helper.recipe;
  const { schema } = helper;
  if (schema.snapshot !== null) return `R.slot(()=>${names.get(schema)})`;
  const plan = schema[PLAN];
  const { isInterned, options } = codecOptions(plan, schema[SETTINGS]);
  const spec = [
    `layout:${JSON.stringify(plan.layout)}`,
    `record:${JSON.stringify(recordOf(plan))}`,
    `interned:${isInterned}`,
    `validate:${JSON.stringify(options.validate)}`,
    `codec:${codecSource(schema, names)}`,
  ];
  return `R.nested({${spec.join(',')}})`;
};

// The helpers of generated code as the list of expressions that make them.
const recipesOf = (helpers, names) => {
  let out = '';
  for (let i = 0; i < helpers.length; i++) {
    if (i > 0) out += ',';
    out += recipeOf(helpers[i], names);
  }
  return out;
};

// The codec of a plan as an expression: the generated function body run with
// its helpers, as codegen.build runs it.
const planSource = (plan, settings, names) => {
  const { target, options } = codecOptions(plan, settings);
  const { body, helpers } = codegen.generate(target, options);
  return `(function(H,F,N,E){${body}})([${recipesOf(helpers, names)}],F,N,E)`;
};

const codecSource = (schema, names) => planSource(schema[PLAN], schema[SETTINGS], names);

// The binary codec of a schema as an expression, as binary/generate.js
// generates it: its slots are the plan's, written as the schemas of the
// module they call (`R.slot`, whose `write` and `read` are the binary wire's).
const binarySource = (schema, names) => {
  const context = { validate: schema[SETTINGS].validate, slot: (slot) => slot };
  const { body, helpers } = binaryCodegen.generate(schema[PLAN], context);
  return `(function(H,F,N,E){${body}})([${recipesOf(helpers, names)}],F,N,E)`;
};

const settingsSource = (schema) => {
  const settings = schema[SETTINGS];
  const options = [];
  for (let i = 0; i < OPTIONS.length; i++) {
    options.push(`${OPTIONS[i]}:${JSON.stringify(settings[OPTIONS[i]])}`);
  }
  options.push(`types:${JSON.stringify(settings.types)}`);
  if (settings.strings !== 'utf16') options.push(`strings:${JSON.stringify(settings.strings)}`);
  if (settings.maxDepth !== Infinity) options.push(`maxDepth:${settings.maxDepth}`);
  const { fingerprint } = settings;
  if (typeof fingerprint === 'string' && fingerprint !== 'fnv1a32') {
    options.push(`fingerprint:${JSON.stringify(fingerprint)}`);
  }
  return options;
};

// A rows collection streams its records one at a time: their codec travels
// with the collection's, unless a record is a schema of its own (a slot) or
// the payload has a string table, which no record holds alone.
const itemsOf = (schema) => {
  const plan = schema[PLAN];
  if (plan.kind !== 'array' || plan.layout !== 'rows' || plan.item.slot !== undefined) {
    return false;
  }
  return !codecOptions(plan, schema[SETTINGS]).isInterned;
};

// The options a schema of the module is built with, its compiled codecs
// among them, the binary one where the module carries it.
const optionsSource = (schema, names, hasBinary) => {
  const options = settingsSource(schema);
  const compiled = [
    `canonical:${JSON.stringify(schema.toString())}`,
    `id:${JSON.stringify(schema.id)}`,
    `codec:${codecSource(schema, names)}`,
  ];
  if (itemsOf(schema)) {
    compiled.push(`items:${planSource(schema[PLAN].item, schema[SETTINGS], names)}`);
  }
  if (hasBinary) {
    // A recursive schema's codec is counted against its `maxDepth` by the
    // module, where every slot reaches it.
    const { maxDepth } = schema[SETTINGS];
    const source = binarySource(schema, names);
    const isCounted = schema[RECURSIVE] && maxDepth !== Infinity;
    compiled.push(`binary:${isCounted ? `R.depth(${source},${maxDepth})` : source}`);
  }
  options.push(`compiled:{${compiled.join(',')}}`);
  return `{${options.join(',')}}`;
};

// The part of a snapshot a module builds again: the entities of its schemas,
// which hold every entity they reach. One nothing reaches is not read again,
// a broken one included.
const trimmed = (snapshot, entities) => {
  const out = { ...snapshot, entities: Object.create(null) };
  const names = Object.keys(snapshot.entities);
  for (let i = 0; i < names.length; i++) {
    if (entities.has(names[i])) out.entities[names[i]] = snapshot.entities[names[i]];
  }
  if (out.root !== undefined && !entities.has(out.root)) delete out.root;
  return out;
};

// The schemas a schema of the module calls, through any chain of slots, its
// own entity's aside: an entity built again with other options reads them
// from the module too.
const membersOf = (schema) => {
  const out = new Set();
  const pending = [schema];
  while (pending.length > 0) {
    const deps = new Set();
    reached(pending.pop()[PLAN], deps);
    for (const dependency of deps) {
      if (dependency === schema || out.has(dependency)) continue;
      out.add(dependency);
      pending.push(dependency);
    }
  }
  return out;
};

const inlineDefinition = (schema, names, hasBinary) => {
  const plan = schema[PLAN];
  const settings = schema[SETTINGS];
  const { isInterned, options } = codecOptions(plan, settings);
  const spec = [
    `name:${JSON.stringify(schema.name)}`,
    `id:${JSON.stringify(schema.id)}`,
    `canonical:${JSON.stringify(schema.toString())}`,
    `kind:${JSON.stringify(schema[SHAPE].kind)}`,
    `keys:${JSON.stringify(schema.keys)}`,
    `layout:${JSON.stringify(schema.layout)}`,
    `interned:${isInterned}`,
    `validate:${JSON.stringify(options.validate)}`,
    `codec:${codecSource(schema, names)}`,
  ];
  if (schema.layout === 'flat' || schema.layout === 'columns') {
    spec.push(`record:${JSON.stringify(recordOf(plan))}`);
  }
  if (schema[RECURSIVE] && settings.maxDepth !== Infinity) {
    spec.push(`maxDepth:${settings.maxDepth}`);
  }
  if (hasBinary) {
    spec.push(`binary:${binarySource(schema, names)}`, `hasNumbers:${readsNumbers(schema)}`);
    if (settings.strings === 'utf8') spec.push('isUtf8:true');
  }
  return `R.define({${spec.join(',')}})`;
};

// Every schema the exports reach, the ones it depends on before it, and its
// name in the module.
const orderOf = (entries, hasBinary) => {
  const names = new Map();
  const order = [];
  // An export that is built at runtime is named in the error.
  const visit = (schema, key) => {
    if (names.has(schema)) return;
    const plan = schema[PLAN];
    const named = key === null ? '' : `"${key}": `;
    if (plan.text !== undefined) {
      const text = 'A resolved schema is built at runtime: write its writer and reader instead';
      throw invalid(named + text);
    }
    if (schema.snapshot === null) {
      throw invalid(`${named}The list of a schema is built at runtime: write the schema instead`);
    }
    // A schema reached by a reference has no binary form either: the module
    // would carry a codec that calls one it cannot have.
    if (hasBinary) inspect(plan, schema.name);
    names.set(schema, `S${names.size}`);
    const deps = new Set();
    reached(plan, deps);
    deps.delete(schema);
    for (const dependency of deps) visit(dependency, key);
    order.push(schema);
  };
  for (let i = 0; i < entries.length; i++) visit(entries[i][1], entries[i][0]);
  return { names, order };
};

// The entities of one snapshot are built together, so that their references
// reach one another; one entity built twice with other options is built on
// its own.
const groupsOf = (order) => {
  const groups = new Map();
  const alone = [];
  for (let i = 0; i < order.length; i++) {
    const schema = order[i];
    if (!groups.has(schema.snapshot)) groups.set(schema.snapshot, new Map());
    const group = groups.get(schema.snapshot);
    if (group.has(schema[ENTITY])) alone.push(schema);
    else group.set(schema[ENTITY], schema);
  }
  return { groups, alone };
};

// An entity built again with other options, on its own: the entities it
// reaches come from their own schemas of the module.
const aloneSource = (schema, names, model, hasBinary) => {
  const own = optionsSource(schema, names, hasBinary).slice(0, -1);
  const entity = `entity:${JSON.stringify(schema[ENTITY])}`;
  const members = [];
  for (const member of membersOf(schema)) {
    const settings = settingsSource(member).join(',');
    const compiled = `compiled:R.compiled(${names.get(member)})`;
    members.push(`${JSON.stringify(member[ENTITY])}:{${settings},${compiled}}`);
  }
  const entities = `entities:{${members.join(',')}}`;
  const name = JSON.stringify(schema.name);
  const spec = `${own},${entity},${entities}}`;
  return `const ${names.get(schema)} = new Schema(${name},${model}$,${spec});`;
};

// The ABI a module is written against, by the options of its schemas.
const abiOf = (order) => {
  for (let i = 0; i < order.length; i++) {
    if (order[i][SETTINGS].strings !== 'utf16') return ABI;
  }
  return PLAIN_ABI;
};

// A module of the import runtime: Schema builds each snapshot's entities with
// the codecs written here.
const importBody = (lines, order, names, hasBinary, isEsm) => {
  if (isEsm) {
    lines.push("import { Schema } from '@alexify/protoarray';");
    lines.push("import { runtime as R } from '@alexify/protoarray/standalone';");
  } else {
    lines.push("const { Schema } = require('@alexify/protoarray');");
    lines.push("const { runtime: R } = require('@alexify/protoarray/standalone');");
  }
  lines.push(
    `R.check(${abiOf(order)});`,
    'const F = R.fail;',
    'const N = R.nest;',
    'const E = R.refuse;',
    'const T = R.types;',
  );
  const { groups, alone } = groupsOf(order);
  let index = 0;
  const snapshots = new Map();
  for (const entry of groups) {
    const snapshot = entry[0];
    const group = entry[1];
    const model = `M${index++}`;
    snapshots.set(snapshot, model);
    // JSON text, parsed: an object literal would read a "__proto__" key as
    // the prototype, where the snapshot has a key.
    const text = JSON.stringify(JSON.stringify(trimmed(snapshot, group)));
    lines.push(`const ${model}$ = JSON.parse(${text});`);
    const entities = [];
    for (const member of group) {
      entities.push(`${JSON.stringify(member[0])}:${optionsSource(member[1], names, hasBinary)}`);
    }
    lines.push(`const ${model} = Schema.fromModel(${model}$,{entities:{${entities.join(',')}}});`);
    for (const member of group) {
      lines.push(`const ${names.get(member[1])} = ${model}[${JSON.stringify(member[0])}];`);
    }
  }
  for (let i = 0; i < alone.length; i++) {
    const schema = alone[i];
    lines.push(aloneSource(schema, names, snapshots.get(schema.snapshot), hasBinary));
  }
};

// A module of the inline runtime: the kernels, then the schemas defined with
// them.
const inlineBody = (lines, order, names, hasBinary) => {
  lines.push(`const errors = (${errors.kernel})();`);
  lines.push(`const base64 = (${base64.kernel})();`);
  lines.push(`const T = (${types.kernel})(base64);`);
  lines.push(`const layouts = (${layouts.kernel})(errors, T);`);
  // The wire kernel runs over the runtime twin, for its strings; the binary
  // part of the inline kernel is written only with `binary`, so a module
  // without it carries nothing of that wire.
  if (hasBinary) {
    lines.push(`const wire = (${wire.kernel})(base64);`);
    lines.push(`const binaryOf = (${inlineBinary})(errors, T, layouts, wire);`);
  }
  const kernels = `errors, T, layouts, ${nesting}, ${hasBinary ? 'binaryOf' : 'null'}`;
  lines.push(`const R = (${inline})(${kernels});`);
  lines.push('const F = errors.fail;', 'const N = errors.nest;', 'const E = errors.refuse;');
  for (let i = 0; i < order.length; i++) {
    const schema = order[i];
    lines.push(`const ${names.get(schema)} = ${inlineDefinition(schema, names, hasBinary)};`);
  }
};

// What the module exports: a lone schema as its default, several by name.
const exportSource = (entries, names, isEsm) => {
  if (entries.length === 1 && entries[0][0] === null) {
    const name = names.get(entries[0][1]);
    return isEsm ? `export default ${name};` : `module.exports = ${name};`;
  }
  let list = '';
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i][0];
    const name = names.get(entries[i][1]);
    if (i > 0) list += ', ';
    list += isEsm ? `${name} as ${key}` : `${key}: ${name}`;
  }
  return isEsm ? `export { ${list} };` : `module.exports = { ${list} };`;
};

const toSource = (input, options) => {
  const { kind, format, binary: hasBinary } = optionsOf(options);
  const entries = exportsOf(input);
  const { names, order } = orderOf(entries, hasBinary);
  const isEsm = format === 'esm';
  const lines = [
    `// Generated by @alexify/protoarray toSource (runtime: ${kind}, format: ${format}).`,
    '// Do not edit: generate it again when a schema changes.',
  ];
  if (!isEsm) lines.push("'use strict';");
  if (kind === 'import') importBody(lines, order, names, hasBinary, isEsm);
  else inlineBody(lines, order, names, hasBinary);
  lines.push(exportSource(entries, names, isEsm));
  return `${lines.join('\n')}\n`;
};

// Adds `schema.toSource(options)`. Once per process.
const register = registrar(Schema.prototype, {
  toSource(options) {
    return toSource(this, options);
  },
});

module.exports = { runtime, toSource, register };
// The inline kernel itself, for the tests that run it in process; not
// enumerable, so not part of the subpath's exports.
Object.defineProperty(module.exports, 'inline', { value: inline });
Object.defineProperty(module.exports, 'inlineBinary', { value: inlineBinary });
