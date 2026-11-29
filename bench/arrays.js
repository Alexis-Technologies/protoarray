/**
 * The arrays the codecs fill by index (`new Array(n)`), each measured in a
 * process of its own, as alexiskills asks of a hand-optimization.
 *
 * Run: node bench/arrays.js [filter] [--root <checkout>] [--json]
 *
 * Every scenario runs in a fresh child process (a shared harness would make
 * the call sites megamorphic). `--root` measures another checkout with the
 * same scenarios: a copy of the tree where the arrays are built with `push`,
 * run in turns with this one, is how the comments of src/ got their numbers.
 * Manual only, not part of CI.
 */

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const root = path.resolve(option('--root') ?? path.join(__dirname, '..'));
const child = option('--scenario');
const json = args.includes('--json');
const filter = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? '';

const load = (file) => require(path.join(root, file));

const RECORD = { id: 'number', name: 'string', active: 'boolean', balance: 'number' };
const LIST = 64;

const scenarios = () => {
  const { define } = load('tests/support/schema.js');
  const { RECORDS } = load('bench/helpers.js');
  const { toBinary, fromBinary } = load('binary.js');
  const closures = { codegen: false };
  const records = RECORDS.slice(0, LIST);
  const dates = Array.from({ length: LIST }, (_, i) => new Date(1e12 + i));
  const tuples = Array.from({ length: LIST }, (_, i) => [i, `t${i}`, i % 2 === 0]);
  const integers = Array.from({ length: LIST }, (_, i) => i * 7);
  const ids = Array.from({ length: 1000 }, (_, i) => 1000 + i * 3);
  const flat = { name: 'Alex', age: 27, email: 'alex@example.com', active: true };
  const wide = {};
  const wideValue = {};
  for (let i = 0; i < 128; i++) {
    wide[`f${i}`] = 'number';
    wideValue[`f${i}`] = i;
  }
  const names = [];
  for (let i = 0; i < 70; i++) names.push(`n${i}`);
  const flagsValue = { perms: { n1: true, n40: true, n69: true } };
  const TUPLE = { tuple: ['number', 'string', 'boolean'] };
  const text = (definition, options, value) => {
    const schema = define(definition, options);
    const wire = schema.encode(value);
    return { encode: () => schema.encode(value), decode: () => schema.decode(wire) };
  };
  const binary = (definition, options, value) => {
    const schema = define(definition, options);
    const bytes = toBinary(schema, value);
    return { encode: () => toBinary(schema, value), decode: () => fromBinary(schema, bytes) };
  };
  const browser = load('src/runtime/browser.js');
  const utf16 = new Uint8Array(2000);
  const written = browser.writeUtf16(utf16, 'ü'.repeat(1000), 0);
  const all = {
    'closures: a record of 4 fields': text(
      { name: 'string', age: 'number', email: 'string', active: 'boolean' },
      closures,
      flat,
    ),
    'closures: a record of 128 fields': text(wide, closures, wideValue),
    'closures: 64 records': text({ array: RECORD }, closures, records),
    'closures: 64 dates': text({ array: 'date' }, closures, dates),
    'closures: 64 tuples': text({ array: TUPLE }, closures, tuples),
    'flat: 1000 records': text({ array: RECORD }, { layout: 'flat' }, RECORDS),
    'columns: 1000 records': text({ array: RECORD }, { layout: 'columns' }, RECORDS),
    'columns: 1000 records, delta': text(
      { array: RECORD },
      { layout: 'columns', delta: ['[].id'] },
      RECORDS,
    ),
    'delta: a list of 1000 integers': text(
      { ids: { array: 'integer' } },
      { delta: ['ids'] },
      { ids },
    ),
    'delta: a list of 1000 integers, unvalidated': text(
      { ids: { array: 'integer' } },
      { delta: ['ids'], validate: false },
      { ids },
    ),
    'binary closures: 64 integers': binary({ array: 'integer' }, closures, integers),
    'binary closures: 64 tuples': binary({ array: TUPLE }, closures, tuples),
    'binary closures: flags of 70 names': binary({ perms: { flags: names } }, closures, flagsValue),
    'browser twin: 1000 characters of UTF-16': {
      decode: () => browser.readUtf16(utf16, 0, written),
    },
  };
  return all;
};

const run = (name) => {
  const { bench } = load('bench/helpers.js');
  const [scenario, side] = name.split(' :: ');
  const fn = scenarios()[scenario][side];
  return bench(name, fn, { quiet: true, rounds: 7, roundMs: 250 });
};

const main = () => {
  if (child !== undefined) {
    process.stdout.write(`${JSON.stringify(run(child))}\n`);
    return;
  }
  const names = [];
  const all = scenarios();
  for (const scenario of Object.keys(all)) {
    for (const side of Object.keys(all[scenario])) names.push(`${scenario} :: ${side}`);
  }
  const results = [];
  for (const name of names) {
    if (!name.includes(filter)) continue;
    const out = execFileSync(process.execPath, [__filename, '--root', root, '--scenario', name], {
      encoding: 'utf8',
    });
    const result = JSON.parse(out);
    results.push(result);
    if (!json) {
      const ops = result.opsPerSec.toLocaleString('en-US').padStart(12);
      console.log(`${name.padEnd(56)} ${ops} ops/sec  ±${result.spread}%`);
    }
  }
  if (json) console.log(JSON.stringify(results, null, 2));
};

main();
