/**
 * Bundle-size report and budget gate, run with `pnpm size`.
 *
 * Bundles every entry of the package.json `exports` map with esbuild the way a
 * consumer's bundler would, then reports:
 *   - raw:      bundled, un-minified
 *   - min:      fully minified (whitespace + identifier mangling + syntax)
 *   - min+gzip: the number that matters for download and cold-start budgets
 *
 * Each entry has its budget in kilobytes of min+gzip in scripts/size-budgets.json
 * (`--budgets <file>` reads another file): an entry over its budget, or an entry
 * without one, fails the run. The root entry is bundled twice, for Node.js and
 * for browsers; a subpath is bundled for browsers with the core it requires, and
 * reported with what it adds to the core, which a consumer who imports it pays
 * on top of the package itself.
 *
 * The browser bundles resolve the package.json `browser` map
 * (src/runtime/node.js → src/runtime/browser.js), which makes this report a
 * tripwire: if a Node builtin ever leaks into the browser graph, esbuild cannot
 * resolve it and the script fails.
 */

const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const BUDGETS = path.join(__dirname, 'size-budgets.json');
const KB = 1024;

const kb = (bytes) => `${(bytes / KB).toFixed(1)} KB`;

const bundle = async (entry, platform, minify) => {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    minify,
    platform,
    write: false,
    logLevel: 'silent',
  });
  return Buffer.from(result.outputFiles[0].contents);
};

const measure = async (entry, platform) => {
  const raw = await bundle(entry, platform, false);
  const min = await bundle(entry, platform, true);
  const gzip = gzipSync(min, { level: 9 });
  return { raw: raw.length, min: min.length, gzip: gzip.length };
};

const budgetsPath = () => {
  const args = process.argv.slice(2);
  const index = args.indexOf('--budgets');
  if (index === -1) return BUDGETS;
  const file = args[index + 1];
  if (file === undefined) throw new Error('--budgets needs a file');
  return path.resolve(file);
};

const readBudgets = (file) => {
  const budgets = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [entry, limit] of Object.entries(budgets)) {
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new Error(`The budget of ${entry} needs a positive number of kilobytes`);
    }
  }
  return budgets;
};

// The entries of the exports map that hold code: every key but package.json.
const exportsOf = () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return Object.keys(manifest.exports).filter((key) => key !== './package.json');
};

const fileOf = (entry) => (entry === '.' ? 'index.js' : `${entry.slice(2)}.js`);

const main = async () => {
  const budgets = readBudgets(budgetsPath());
  const entries = exportsOf();
  const missing = entries.filter((entry) => !Object.hasOwn(budgets, entry));
  for (const entry of missing) console.error(`No size budget for ${entry} in the budgets file`);

  const node = await measure('index.js', 'node');
  const core = await measure('browser.js', 'browser');
  const rows = [
    { label: 'Node entry (index.js)', entry: '.', ...node, extra: '' },
    { label: 'Browser entry (browser.js)', entry: '.', ...core, extra: '' },
  ];
  for (const entry of entries) {
    if (entry === '.') continue;
    const file = fileOf(entry);
    const size = await measure(file, 'browser');
    const extra = `+${kb(size.min - core.min)} / +${kb(size.gzip - core.gzip)}`;
    rows.push({ label: `${entry} (${file})`, entry, ...size, extra });
  }

  console.log('| Entry | raw | min | min+gzip | over the core (min / gzip) | budget |');
  console.log('| ----- | ---:| ---:| --------:| --------------------------:| ------:|');
  for (const row of rows) {
    const budget = Object.hasOwn(budgets, row.entry) ? `${budgets[row.entry]} KB` : 'none';
    const sizes = `${kb(row.raw)} | ${kb(row.min)} | ${kb(row.gzip)}`;
    console.log(`| ${row.label} | ${sizes} | ${row.extra} | ${budget} |`);
  }

  const over = rows.filter(
    (row) => Object.hasOwn(budgets, row.entry) && row.gzip > budgets[row.entry] * KB,
  );
  for (const row of over) {
    const limit = `${budgets[row.entry]} KB`;
    console.error(`Bundle budget exceeded: ${row.label} is ${kb(row.gzip)} min+gzip, max ${limit}`);
  }
  if (over.length > 0 || missing.length > 0) process.exitCode = 1;
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
