const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'protoarray-scripts-'));
const ENTRIES = [
  '.',
  './registry',
  './resolve',
  './stream',
  './standalone',
  './evolve',
  './binary',
];

const run = (script, args) =>
  spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, encoding: 'utf8' });

const written = (name, value) => {
  const file = path.join(TEMP, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};

const budgets = (limit, skip = '') => {
  const out = {};
  for (const entry of ENTRIES) if (entry !== skip) out[entry] = limit;
  return out;
};

const packed = (paths) => ({ files: paths.map((file) => ({ path: file })) });

const SHIPPED = [
  'index.js',
  'index.d.ts',
  'browser.js',
  'registry.js',
  'registry.d.ts',
  'resolve.js',
  'resolve.d.ts',
  'stream.js',
  'stream.d.ts',
  'standalone.js',
  'standalone.d.ts',
  'evolve.js',
  'evolve.d.ts',
  'binary.js',
  'binary.d.ts',
  'bin/protoarray.js',
  'src/index.js',
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'SECURITY.md',
];

after(() => fs.rmSync(TEMP, { recursive: true, force: true }));

describe('Scripts', () => {
  it('should report every entry of the exports map within its budget', () => {
    const ok = run('scripts/size.js', ['--budgets', written('loose.json', budgets(100))]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\| Node entry \(index\.js\) \|/);
    assert.match(ok.stdout, /\| Browser entry \(browser\.js\) \|/);
    for (const entry of ENTRIES.slice(1)) {
      const row = `| ${entry} (${entry.slice(2)}.js) |`;
      assert.ok(ok.stdout.includes(row), entry);
    }
    assert.match(ok.stdout, /\| \.\/binary \(binary\.js\) \|.*\| \+[\d.]+ KB \/ \+[\d.]+ KB \|/);
  });

  it('should hold the repository to its own budgets', () => {
    const ok = run('scripts/size.js', []);
    assert.equal(ok.status, 0, ok.stderr);
  });

  it('should fail an entry over its budget and an entry without one', () => {
    const over = run('scripts/size.js', ['--budgets', written('tight.json', budgets(0.01))]);
    assert.equal(over.status, 1);
    assert.match(over.stderr, /Bundle budget exceeded: Node entry/);
    assert.match(over.stderr, /Bundle budget exceeded: Browser entry/);
    assert.match(over.stderr, /Bundle budget exceeded: \.\/binary/);

    const missing = run('scripts/size.js', [
      '--budgets',
      written('missing.json', budgets(100, './evolve')),
    ]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No size budget for \.\/evolve/);

    const bad = run('scripts/size.js', ['--budgets', written('bad.json', { '.': 'lots' })]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /The budget of \. needs a positive number of kilobytes/);
  });

  it('should pass a packing list that ships what package.json names', () => {
    const ok = run('scripts/check-pack.js', ['--list', written('ok.json', packed(SHIPPED))]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /22 files ship, none of them out of place/);
  });

  it('should fail a packing list with files that stay in the repository', () => {
    const extra = ['src/CLAUDE.md', '.claude/skills/x.md', 'docs/index.md', 'tests/unit/a.js'];
    const list = written('extra.json', packed(SHIPPED.concat(extra)));
    const out = run('scripts/check-pack.js', ['--list', list]);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /src\/CLAUDE\.md ships, but notes for agents stay out/);
    assert.match(out.stderr, /\.claude\/skills\/x\.md ships, but the linked skills stay out/);
    assert.match(out.stderr, /docs\/index\.md ships, but docs stay out/);
    assert.match(out.stderr, /tests\/unit\/a\.js ships, but tests stay out/);
  });

  it('should fail a packing list that lacks a file package.json names', () => {
    const list = written('short.json', packed(SHIPPED.filter((file) => file !== 'binary.d.ts')));
    const out = run('scripts/check-pack.js', ['--list', list]);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /^binary\.d\.ts is named by package\.json but does not ship$/m);
  });
});
