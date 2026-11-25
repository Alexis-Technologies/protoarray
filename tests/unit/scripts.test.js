const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');

const run = (script, args) =>
  spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, encoding: 'utf8' });

describe('Scripts', () => {
  it('should report both entries and enforce the gzip budget', () => {
    const ok = run('scripts/size.js', ['--max-gzip', '100']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\| Node entry \(index\.js\) \|/);
    assert.match(ok.stdout, /\| Browser entry \(browser\.js\) \|/);
    assert.match(
      ok.stdout,
      /\| Registry \(registry\.js\), over the core \| \| \+[\d.]+ KB \| \+[\d.]+ KB \|/,
    );
    assert.match(
      ok.stdout,
      /\| Stream \(stream\.js\), over the core \| \| \+[\d.]+ KB \| \+[\d.]+ KB \|/,
    );
    assert.match(
      ok.stdout,
      /\| Resolve \(resolve\.js\), over the core \| \| \+[\d.]+ KB \| \+[\d.]+ KB \|/,
    );
    assert.match(
      ok.stdout,
      /\| Standalone \(standalone\.js\), over the core \| \| \+[\d.]+ KB \| \+[\d.]+ KB \|/,
    );

    const over = run('scripts/size.js', ['--max-gzip', '0.01']);
    assert.equal(over.status, 1);
    assert.match(over.stderr, /Bundle budget exceeded: Node entry/);
    assert.match(over.stderr, /Bundle budget exceeded: Browser entry/);

    const bad = run('scripts/size.js', ['--max-gzip', 'lots']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /positive number of kilobytes/);
  });
});
