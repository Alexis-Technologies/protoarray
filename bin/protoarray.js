#!/usr/bin/env node
/**
 * protoarray compile <module> [--out <file>] [--format cjs|esm] [--runtime import|inline]
 *                              [--only <A,B>] [--binary]
 * protoarray snapshot <module> [--only <A,B>] [--out <file>]
 * protoarray check <module> --against <baseline.json> [--only <A,B>] [--strict] [--json]
 *
 * Every command loads a module (CommonJS or ES) and takes the schemas it
 * exports. A schema is a protoarray Schema or a metaschema Schema (built with
 * Schema.from); a metaschema Model stands for its entities, each under its
 * name. A module whose export is one schema stands for that one (as `default`
 * where a name is needed); otherwise the schemas keep their export names.
 * `--only` keeps the named ones. An option takes its value as the next word
 * or after `=`. Without `--out` the output goes to stdout; `--out` makes the
 * directory it names and never writes over the module it reads, however the
 * module was named (`./schemas` for `schemas.js`, a link to it).
 *
 * `compile` writes the module @alexify/protoarray/standalone's toSource makes
 * of the schemas: their generated code, for runtimes that forbid compiling
 * source text; `--binary` writes each schema's codec of the binary wire next to
 * its text codec (a module without it carries no bytes). The generated module
 * needs no metaschema.
 *
 * `snapshot` writes the baseline of @alexify/protoarray/evolve: the schemas as
 * JSON, to keep with the code. `check` compares the schemas of the module with
 * the ones of a baseline, by export name, and reports every place where the
 * module reads an older payload differently (one line per problem, or
 * `{ ok, schemas }` with `--json`, each schema with the ids of its two
 * versions); `--strict` fails on warnings too.
 *
 * `--help` prints the usage and `--version` the version of protoarray.
 *
 * Exit codes: 0 done (`--help` and `--version` included; `check`: compatible), 1 `check`:
 * incompatible, 2 the command line is wrong, 3 the module, its schemas or the
 * baseline could not be used (as `{ ok: false, error }` on stdout with
 * `--json`).
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { Schema } = require('../index.js');
const { toSource } = require('../standalone.js');
const { compatible, baseline, restore } = require('../evolve.js');
const { join, step } = require('../src/errors.js');
const { isSchema, FOREIGN } = require('../src/plan.js');
const { VERSION } = require('../src/version.js');

const SEVERITIES = ['error', 'warning', 'info'];
const HELP = new Set(['--help', '-h']);
const VERSION_FLAGS = new Set(['--version', '-v']);

const isForeign = (value, brand) => {
  if (value === null || typeof value !== 'object') return false;
  return value[FOREIGN] === brand;
};

// A key of a record as given, `__proto__` included: an ES module may export it.
const put = (object, key, value) => {
  const descriptor = { value, enumerable: true, writable: true, configurable: true };
  return Object.defineProperty(object, key, descriptor);
};

// CommonJS first; an ES module through import(), which require() cannot load
// on older Node.js versions.
const load = async (file) => {
  const full = path.resolve(file);
  try {
    return require(full);
  } catch (error) {
    if (error.code !== 'ERR_REQUIRE_ESM' && error.code !== 'ERR_REQUIRE_ASYNC_MODULE') throw error;
  }
  return import(pathToFileURL(full).href);
};

// The file a path names as `require` finds it (`./schemas` is `schemas.js`
// or `schemas/index.js`), through its links; a path nothing is at yet, or an
// ES module, as given.
const fileOf = (file) => {
  const full = path.resolve(file);
  let target = full;
  try {
    target = require.resolve(full);
  } catch {
    target = full;
  }
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
};

// A protoarray schema of an export: itself, or the one a metaschema Schema
// builds; anything else is not a schema.
const schemaOf = (value) => {
  if (isSchema(value)) return value;
  if (isForeign(value, 'Schema')) return Schema.from(value);
  return null;
};

// The schemas a module exports by name: a metaschema Model's entities under
// their own names.
const exported = (loaded) => {
  const out = {};
  const add = (name, schema) => {
    if (Object.hasOwn(out, name)) throw new RefusedError(`Two schemas are exported as "${name}"`);
    put(out, name, schema);
  };
  const keys = Object.keys(loaded);
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i];
    const value = loaded[name];
    if (isForeign(value, 'Model')) {
      const entities = Schema.fromModel(value);
      const entityNames = Object.keys(entities);
      for (let k = 0; k < entityNames.length; k++) add(entityNames[k], entities[entityNames[k]]);
    } else {
      const schema = schemaOf(value);
      if (schema !== null) add(name, schema);
    }
  }
  return out;
};

// The names `--only` lists, each one a name.
const names = (only) => {
  const parts = only.split(',');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i].trim();
    if (name === '') throw new UsageError(`--only names an empty schema: ${only}`);
    out.push(name);
  }
  return out;
};

// The schemas a module exports: itself when it is one, the entities of a
// Model it is, its schemas by name otherwise (an ES module's default export
// when it has nothing else).
const schemasOf = (loaded, only) => {
  const single = schemaOf(loaded);
  if (single !== null) return single;
  const all = isForeign(loaded, 'Model') ? { ...Schema.fromModel(loaded) } : exported(loaded);
  const keys = Object.keys(all);
  if (keys.length === 1 && keys[0] === 'default') return all.default;
  const chosen = only === undefined ? keys : names(only);
  const out = {};
  for (let i = 0; i < chosen.length; i++) {
    const name = chosen[i];
    if (!Object.hasOwn(all, name)) throw new RefusedError(`The module exports no schema "${name}"`);
    put(out, name, all[name]);
  }
  if (Object.keys(out).length === 0) throw new RefusedError('The module exports no schema');
  return out;
};

// The schemas by name, a lone one as `default`.
const record = (schemas) => (isSchema(schemas) ? { default: schemas } : schemas);

// What a command writes: to stdout, or to the file `--out` names, which is
// never the module it reads.
const write = (args, text) => {
  if (args.out === undefined) return void process.stdout.write(text);
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, text);
};

const compile = async (args) => {
  const schemas = schemasOf(await load(args.file), args.only);
  write(
    args,
    toSource(schemas, { runtime: args.runtime, format: args.format, binary: args.binary }),
  );
};

const snapshot = async (args) => {
  const schemas = record(schemasOf(await load(args.file), args.only));
  write(args, `${JSON.stringify(baseline(schemas), null, 2)}\n`);
};

// The baseline file as JSON; what is wrong with it is told without a stack.
const readBaseline = (file) => {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new RefusedError(`Cannot read the baseline ${file}: ${error.message}`, {
      cause: error,
    });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new RefusedError(`The baseline ${file} is not JSON: ${error.message}`, {
      cause: error,
    });
  }
};

// The ids of the two versions compared, where a schema has problems; one
// line per problem; then a summary that counts what was compared, what the
// module no longer exports and what the baseline does not have.
const formatted = (result) => {
  const lines = [];
  const counts = { error: 0, warning: 0, info: 0 };
  let compared = 0;
  let missing = 0;
  let added = 0;
  const keys = Object.keys(result.schemas);
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i];
    const entry = result.schemas[name];
    const isBoth = entry.previous !== undefined && entry.next !== undefined;
    if (isBoth) compared += 1;
    else if (entry.next === undefined) missing += 1;
    else added += 1;
    if (isBoth && entry.problems.length > 0) {
      lines.push(`${name}: ${entry.previous.id} → ${entry.next.id}`);
    }
    for (let k = 0; k < entry.problems.length; k++) {
      const problem = entry.problems[k];
      counts[problem.severity] += 1;
      const where = join(step(name), problem.path);
      lines.push(`${problem.severity.padEnd(7)}  ${where}: ${problem.message} (${problem.rule})`);
    }
  }
  let found = '';
  for (let i = 0; i < SEVERITIES.length; i++) {
    const severity = SEVERITIES[i];
    const count = counts[severity];
    if (count === 0) continue;
    if (found !== '') found += ', ';
    found += `${count} ${severity}${count !== 1 && severity !== 'info' ? 's' : ''}`;
  }
  const parts = [`${compared} schema${compared === 1 ? '' : 's'} compared`];
  if (missing > 0) parts.push(`${missing} missing from the module`);
  if (added > 0) parts.push(`${added} new`);
  const problems = found === '' ? 'no problems' : found;
  lines.push(`${parts.join(', ')}: ${problems}; ${result.ok ? 'compatible' : 'incompatible'}`);
  if (compared === 0) {
    lines.push('Nothing was compared: no schema is in both the module and the baseline');
  }
  return `${lines.join('\n')}\n`;
};

// One schema's result: gone from the module, new in it, or the two versions
// compared.
const resultOf = (name, was, now, isStrict) => {
  if (now === undefined) {
    const message = `The module no longer exports "${name}"`;
    const problem = { path: '', rule: 'missing', severity: 'warning', message };
    return { ok: !isStrict, problems: [problem], previous: { id: was.id } };
  }
  if (was === undefined) {
    const message = `"${name}" is not in the baseline: nothing to compare`;
    const problem = { path: '', rule: 'new', severity: 'info', message };
    return { ok: true, problems: [problem], next: { id: now.id } };
  }
  return {
    ...compatible(was, now, { strict: isStrict }),
    previous: { id: was.id },
    next: { id: now.id },
  };
};

// The schemas of the module against the ones of the baseline, paired by
// export name: one the module no longer exports is a warning (`missing`), a
// new one is noted (`new`). `--only` names the pairs to check, on either side.
const check = async (args, usage) => {
  if (args.against === undefined) {
    throw new UsageError(`check needs --against <baseline.json>\n${usage}`);
  }
  const isStrict = args.strict === true;
  const current = record(schemasOf(await load(args.file)));
  const previous = restore(readBaseline(args.against));
  const all = new Set(Object.keys(previous).concat(Object.keys(current)));
  const only = args.only === undefined ? [...all] : names(args.only);
  const result = { ok: true, schemas: {} };
  for (let i = 0; i < only.length; i++) {
    const name = only[i];
    if (!all.has(name)) {
      throw new RefusedError(`Neither the module nor the baseline has a schema "${name}"`);
    }
    const was = Object.hasOwn(previous, name) ? previous[name] : undefined;
    const now = Object.hasOwn(current, name) ? current[name] : undefined;
    const entry = resultOf(name, was, now, isStrict);
    put(result.schemas, name, entry);
    if (!entry.ok) result.ok = false;
  }
  process.stdout.write(args.json === true ? `${JSON.stringify(result)}\n` : formatted(result));
  if (!result.ok) process.exitCode = 1;
};

// The commands: their usage, the options that take a value, the flags, and
// what they do.
const COMMANDS = {
  compile: {
    usage:
      'protoarray compile <module> [--out <file>] [--format cjs|esm] ' +
      '[--runtime import|inline] [--only <A,B>] [--binary]',
    valued: new Set(['out', 'format', 'runtime', 'only']),
    flags: new Set(['binary']),
    run: compile,
  },
  snapshot: {
    usage: 'protoarray snapshot <module> [--only <A,B>] [--out <file>]',
    valued: new Set(['only', 'out']),
    flags: new Set(),
    run: snapshot,
  },
  check: {
    usage: 'protoarray check <module> --against <baseline.json> [--only <A,B>] [--strict] [--json]',
    valued: new Set(['against', 'only']),
    flags: new Set(['strict', 'json']),
    run: check,
  },
};

const usageOf = (commands) => {
  const keys = Object.keys(commands);
  let out = '';
  for (let i = 0; i < keys.length; i++) out += `${commands[keys[i]].usage}\n       `;
  return `Usage: ${out}protoarray --help | --version`;
};

const USAGE = usageOf(COMMANDS);

const hasFlag = (argv, flags) => {
  for (let i = 0; i < argv.length; i++) if (flags.has(argv[i])) return true;
  return false;
};

// `--option value`, `--option=value`, `--flag`; an option's value is never
// another option.
// `--help` and `--version` are answered as they are, whatever else is given.
const parseArgs = (argv) => {
  if (hasFlag(argv, HELP)) return { answer: `${USAGE}\n` };
  if (hasFlag(argv, VERSION_FLAGS)) return { answer: `${VERSION}\n` };
  const name = argv[0];
  if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(USAGE);
  const command = COMMANDS[name];
  const usage = `Usage: ${command.usage}`;
  const options = {};
  const files = [];
  for (let i = 1; i < argv.length; i++) {
    const argument = argv[i];
    if (!argument.startsWith('--')) {
      files.push(argument);
      continue;
    }
    const at = argument.indexOf('=');
    const option = at === -1 ? argument.slice(2) : argument.slice(2, at);
    if (at === -1 && command.flags.has(option)) options[option] = true;
    else if (command.valued.has(option)) {
      if (at !== -1) options[option] = argument.slice(at + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) options[option] = argv[++i];
      else throw new UsageError(`Option ${argument} needs a value\n${usage}`);
    } else throw new UsageError(`Unknown or incomplete option ${argument}\n${usage}`);
  }
  if (files.length !== 1) throw new UsageError(usage);
  return { command, usage, file: files[0], ...options };
};

// What went wrong, enough to act on: an error of protoarray or metaschema with
// its code and the schema and field it names; anything else (a module that
// does not load) with its stack, which names the file and the line.
const report = (error) => {
  if (error instanceof UsageError || error instanceof RefusedError) return error.message;
  if (error instanceof Error && error.name === 'SchemaDefinitionError') {
    const where = [];
    if (error.schema) where.push(`schema "${error.schema}"`);
    if (error.field) where.push(`field "${error.field}"`);
    const place = where.length === 0 ? '' : ` (${where.join(', ')})`;
    return `${error.name} ${error.code}: ${error.message}${place}`;
  }
  // A module may throw anything, a symbol included, which a template refuses.
  return error instanceof Error ? `${error.stack}` : String(error);
};

// The code of a failure: the error's own (protoarray's, metaschema's, one of
// Node.js), or ALX_ERR_MODULE for what the module threw without one, with the
// name of that error (or the type of what was thrown) beside it.
const failureOf = (error) => {
  const isError = error instanceof Error;
  const message = report(error);
  if (isError && typeof error.code === 'string') return { code: error.code, message };
  const name = isError ? error.name : typeof error;
  return { code: 'ALX_ERR_MODULE', name, message };
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.answer !== undefined) return void process.stdout.write(args.answer);
  if (args.out !== undefined && fileOf(args.out) === fileOf(args.file)) {
    throw new UsageError(`--out names the module it reads: ${args.out}`);
  }
  try {
    await args.command.run(args, args.usage);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    // The module, its schemas or the baseline could not be used: told apart
    // from an incompatible module by the exit code, and as JSON where the
    // result would have been JSON.
    if (args.json === true) {
      const failure = { ok: false, error: failureOf(error) };
      process.stdout.write(`${JSON.stringify(failure)}\n`);
    } else process.stderr.write(`${report(error)}\n`);
    process.exitCode = 3;
  }
};

// A mistake on the command line, and what the CLI itself refuses of a module
// that loads: told from an error inside the module, whose stack is reported.
// Each takes Error's `(message, options = {})` and has a code of its own, as
// the errors of protoarray do, for the JSON of a failure.
class UsageError extends Error {
  code = 'ALX_ERR_USAGE';
}
UsageError.prototype.name = 'UsageError';

class RefusedError extends Error {
  code = 'ALX_ERR_REFUSED';
}
RefusedError.prototype.name = 'RefusedError';

// What reaches here is the command line (`parseArgs`, the guard of `--out`,
// a command's own usage): everything a command runs into is reported above.
main().catch((error) => {
  process.stderr.write(`${report(error)}\n`);
  process.exitCode = 2;
});
