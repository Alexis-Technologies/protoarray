/**
 * What the tarball ships, run with `pnpm check:pack`: reads pnpm's packing list
 * (`pnpm pack --dry-run --json`, lifecycle scripts off) and fails when it holds
 * anything that must stay in the repository (notes for agents, tests, docs,
 * benchmarks, scripts) or lacks a file that package.json names (a `files`
 * entry, an `exports` target, the `bin`). `--list <file>` reads the JSON of a
 * packing list from a file instead, for the tests.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const FORBIDDEN = [
  { test: (file) => file === 'CLAUDE.md' || file.endsWith('/CLAUDE.md'), what: 'notes for agents' },
  { test: (file) => file.startsWith('.claude/'), what: 'the linked skills' },
  { test: (file) => file.startsWith('tests/'), what: 'tests' },
  { test: (file) => file.startsWith('docs/'), what: 'docs' },
  { test: (file) => file.startsWith('bench/'), what: 'benchmarks' },
  { test: (file) => file.startsWith('scripts/'), what: 'scripts' },
  { test: (file) => file.startsWith('coverage/'), what: 'coverage' },
];

const readList = () => {
  const args = process.argv.slice(2);
  const index = args.indexOf('--list');
  if (index !== -1) return fs.readFileSync(path.resolve(args[index + 1]), 'utf8');
  // pnpm runs `prepare` before it packs, and prints its output on stdout.
  return execFileSync('pnpm', ['--config.ignore-scripts=true', 'pack', '--dry-run', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
};

// Every path package.json says the tarball holds: a `files` entry that names a
// file, each `exports` target and the `bin`.
const requiredOf = (manifest) => {
  const required = new Set();
  for (const entry of manifest.files) {
    const isFile = !entry.startsWith('!') && fs.statSync(path.join(ROOT, entry)).isFile();
    if (isFile) required.add(entry);
  }
  const targets = (value) => {
    if (typeof value === 'string') return void required.add(value.replace(/^\.\//, ''));
    for (const nested of Object.values(value)) targets(nested);
  };
  targets(manifest.exports);
  for (const bin of Object.values(manifest.bin)) required.add(bin.replace(/^\.\//, ''));
  return required;
};

const main = () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const list = JSON.parse(readList());
  const files = new Set(list.files.map((file) => file.path.replaceAll('\\', '/')));
  const problems = [];
  for (const file of files) {
    const rule = FORBIDDEN.find((forbidden) => forbidden.test(file));
    if (rule !== undefined) problems.push(`${file} ships, but ${rule.what} stay out`);
  }
  for (const file of requiredOf(manifest)) {
    if (!files.has(file)) problems.push(`${file} is named by package.json but does not ship`);
  }
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`${files.size} files ship, none of them out of place`);
};

main();
