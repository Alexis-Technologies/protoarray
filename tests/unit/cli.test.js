const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const { Schema } = require('../../index.js');
const { toBinary, fromBinary } = require('../../binary.js');
const { define } = require('../support/schema.js');

const ROOT = path.join(__dirname, '../..');
const CLI = path.join(ROOT, 'bin', 'protoarray.js');

const cli = (...args) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });

// An inline module runs on its own: no require, no new Function.
const runInline = (source) => {
  const context = vm.createContext({ btoa, atob }, { codeGeneration: { strings: false } });
  const module = { exports: {} };
  vm.runInContext(`(function (module) {${source}\n})`, context)(module);
  return module.exports;
};

describe('CLI', () => {
  it('should compile the module of the schemas a module exports', () => {
    const all = cli('compile', 'tests/fixtures/schemas.js', '--runtime', 'inline');
    assert.equal(all.status, 0, all.stderr);
    const { Address, User } = runInline(all.stdout);
    assert.deepEqual(JSON.parse(JSON.stringify(Address.encode({ city: 'Kyiv' }))), ['Kyiv']);
    assert.equal(
      User.stringify({ id: 1, name: 'A', home: { city: 'K' }, role: 'user' }),
      '[1,"A",["K"],null,1]',
    );
    // The fixture exports metaschema schemas: the module has the ids protoarray gives them.
    assert.equal(User.id, Schema.from(require('../fixtures/schemas.js').User).id);
    const only = cli(
      'compile',
      'tests/fixtures/schemas.js',
      '--only',
      'Address',
      '--format',
      'esm',
    );
    assert.equal(only.status, 0, only.stderr);
    assert.match(only.stdout, /^export \{ S0 as Address \};$/m);
    assert.match(only.stdout, /^import \{ Schema \} from '@alexify\/protoarray';$/m);
    assert.doesNotMatch(only.stdout, /User/);
  });

  it('should write --out, an ES module and a single schema', () => {
    const dir = path.join(ROOT, 'tests', '.generated');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, 'cli.js');
    const written = cli(
      'compile',
      'tests/fixtures/schemas.mjs',
      '--out',
      out,
      '--runtime',
      'inline',
    );
    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, '');
    const single = runInline(fs.readFileSync(out, 'utf8'));
    assert.equal(single.stringify({ id: 1, at: new Date(2) }), '[1,2]');
    assert.equal(single.toString(), define({ id: 'integer', at: 'date' }).toString());
  });

  it('should compile protoarray schemas and the entities of a metaschema Model', () => {
    const dir = path.join(ROOT, 'tests', '.generated');
    fs.mkdirSync(dir, { recursive: true });
    const prelude = [
      "const ms = require('@alexify/metaschema');",
      "const { Schema } = require('../../index.js');",
      'const entities = new Map([',
      "  ['Point', { Struct: {}, x: 'integer', y: 'integer' }],",
      "  ['Path', { Struct: {}, points: { array: 'Point' } }],",
      ']);',
      'const model = new ms.Model({}, entities);',
      "const Tag = Schema.from({ name: 'string' }, { metaschema: ms, intern: true });",
    ];
    const file = path.join(dir, 'model.js');
    fs.writeFileSync(file, [...prelude, 'module.exports = { model, Tag };\n'].join('\n'));
    const result = cli('compile', file, '--runtime', 'inline');
    assert.equal(result.status, 0, result.stderr);
    const { Point, Path, Tag } = runInline(result.stdout);
    assert.equal(Point.stringify({ x: 1, y: 2 }), '[1,2]');
    assert.equal(Path.stringify({ points: [{ x: 1, y: 2 }] }), '[[[1,2]]]');
    assert.equal(Path.toString(), '{points:[@Point]}');
    // A protoarray schema keeps the options it was built with.
    assert.equal(Tag.stringify({ name: 'a' }), '[["a"],[0]]');
    const twice = path.join(dir, 'twice.js');
    const source = [...prelude, 'module.exports = { model, Point: Tag };\n'].join('\n');
    fs.writeFileSync(twice, source);
    const clash = cli('compile', twice);
    assert.equal(clash.status, 3);
    assert.equal(clash.stderr, 'Two schemas are exported as "Point"\n');
  });

  it('should print the version of the package with --version', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    for (const flag of ['--version', '-v']) {
      const result = cli(flag);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${version}\n`);
      assert.equal(result.stderr, '');
    }
    // Answered as it is, whatever else the command line holds.
    assert.equal(cli('check', 'x.js', '--version').stdout, `${version}\n`);
  });

  it('should refuse what it cannot handle', () => {
    const usage = /^Usage: protoarray compile <module>/m;
    // A wrong command line is exit code 2, a module that does not compile 1.
    for (const args of [[], ['build', 'x.js'], ['compile'], ['compile', 'a.js', 'b.js']]) {
      const result = cli(...args);
      assert.equal(result.status, 2, args.join(' '));
      assert.match(result.stderr, usage);
    }
    for (const flag of ['--help', '-h']) {
      const help = cli(flag);
      assert.equal(help.status, 0);
      assert.match(help.stdout, usage);
      assert.match(help.stdout, /^ {7}protoarray --help \| --version$/m);
      assert.equal(help.stderr, '');
    }
    const unknown = cli('compile', 'tests/fixtures/schemas.js', '--fast');
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /^Unknown or incomplete option --fast/);
    // A flag takes no value: one given is another file.
    const valued = cli('compile', 'tests/fixtures/schemas.js', '--binary', 'true');
    assert.equal(valued.status, 2);
    assert.match(valued.stderr, usage);
    const incomplete = cli('compile', 'tests/fixtures/schemas.js', '--out');
    assert.equal(incomplete.status, 2);
    assert.match(incomplete.stderr, /^Option --out needs a value/);
    // An option's value is never another option; `--option=value` is the other form.
    const swallowed = cli('compile', 'tests/fixtures/schemas.js', '--only', '--binary');
    assert.equal(swallowed.status, 2);
    assert.match(swallowed.stderr, /^Option --only needs a value/);
    const joined = cli('compile', 'tests/fixtures/schemas.js', '--only=Nope');
    assert.equal(joined.stderr, 'The module exports no schema "Nope"\n');
    const blank = cli('compile', 'tests/fixtures/schemas.js', '--only', 'User,');
    assert.equal(blank.status, 2);
    assert.equal(blank.stderr, '--only names an empty schema: User,\n');
    const missing = cli('compile', 'tests/fixtures/schemas.js', '--only', 'Nope');
    assert.equal(missing.status, 3);
    assert.equal(missing.stderr, 'The module exports no schema "Nope"\n');
    const empty = cli('compile', 'tests/fixtures/empty.js');
    assert.equal(empty.stderr, 'The module exports no schema\n');
    const bad = cli('compile', 'tests/fixtures/schemas.js', '--runtime', 'remote');
    assert.equal(
      bad.stderr,
      'SchemaDefinitionError ALX_ERR_INVALID_OPTIONS: Invalid option "runtime": import or inline\n',
    );
    const absent = cli('compile', 'tests/fixtures/absent.js');
    assert.equal(absent.status, 3);
    assert.match(absent.stderr, /Cannot find module/);
    // A module that does not load is reported with its file and line.
    const broken = cli('compile', 'README.md');
    assert.equal(broken.status, 3);
    assert.match(broken.stderr, /README\.md:1/);
    assert.match(broken.stderr, /SyntaxError/);
    // The module it reads is never written over.
    const over = cli('compile', 'tests/fixtures/schemas.js', '--out', 'tests/fixtures/schemas.js');
    assert.equal(over.status, 2);
    assert.match(over.stderr, /^--out names the module it reads/);
    // However the module was named: without its extension, as `require` finds
    // it, or through a link to it.
    const module = path.join(ROOT, 'tests', 'fixtures', 'schemas.js');
    const before = fs.readFileSync(module, 'utf8');
    const bare = cli('compile', 'tests/fixtures/schemas', '--out', 'tests/fixtures/schemas.js');
    assert.equal(bare.status, 2);
    assert.match(bare.stderr, /^--out names the module it reads/);
    const linked = path.join(ROOT, 'tests', '.generated', 'link-to-schemas.js');
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    fs.rmSync(linked, { force: true });
    fs.symlinkSync(module, linked);
    const viaLink = cli('compile', 'tests/fixtures/schemas.js', '--out', linked);
    assert.equal(viaLink.status, 2);
    assert.match(viaLink.stderr, /^--out names the module it reads/);
    assert.equal(fs.readFileSync(module, 'utf8'), before);
    // Without a command, the usage of every command; with one, its own.
    const all = cli();
    assert.match(all.stderr, /^ {7}protoarray snapshot <module>/m);
    assert.match(all.stderr, /^ {7}protoarray check <module> --against/m);
    const one = cli('snapshot');
    assert.match(
      one.stderr,
      /^Usage: protoarray snapshot <module> \[--only <A,B>\] \[--out <file>\]$/m,
    );
    assert.doesNotMatch(one.stderr, /compile/);
    // A flag of one command is no option of another.
    const flag = cli('snapshot', 'tests/fixtures/schemas.js', '--strict');
    assert.equal(flag.status, 2);
    assert.match(flag.stderr, /^Unknown or incomplete option --strict/);
  });

  it('should compile a Model as the whole module, names with spaces and --out in a new directory', () => {
    const dir = path.join(ROOT, 'tests', '.generated', 'model-only');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(ROOT, 'tests', '.generated'), { recursive: true });
    const file = path.join(ROOT, 'tests', '.generated', 'whole-model.js');
    fs.writeFileSync(
      file,
      [
        "const ms = require('@alexify/metaschema');",
        'module.exports = new ms.Model({}, new Map([',
        "  ['Point', { Struct: {}, x: 'integer' }],",
        "  ['Label', { Struct: {}, text: 'string' }],",
        ']));\n',
      ].join('\n'),
    );
    const out = path.join(dir, 'nested', 'module.js');
    const result = cli(
      'compile',
      file,
      '--only',
      ' Point , Label',
      '--runtime',
      'inline',
      '--out',
      out,
    );
    assert.equal(result.status, 0, result.stderr);
    const { Point, Label } = runInline(fs.readFileSync(out, 'utf8'));
    assert.equal(Point.stringify({ x: 1 }), '[1]');
    assert.equal(Label.stringify({ text: 'a' }), '["a"]');
    // An error of a schema names its code, the schema and the field.
    const bad = path.join(ROOT, 'tests', '.generated', 'bad-model.js');
    fs.writeFileSync(
      bad,
      [
        "const { Schema } = require('../../index.js');",
        "const fields = { a: { type: 'nope' } };",
        "module.exports = { Odd: Schema.from({ format: 1, root: 'T', entities: { T: { fields } } }) };\n",
      ].join('\n'),
    );
    const failed = cli('compile', bad);
    assert.equal(failed.status, 3);
    assert.equal(
      failed.stderr,
      'SchemaDefinitionError ALX_ERR_UNKNOWN_TYPE: Unknown type "nope" at "a" (schema "T", field "a")\n',
    );
  });

  it('should load a module of one schema, one that waits at its top and one that throws a string', () => {
    const dir = path.join(ROOT, 'tests', '.generated');
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, lines) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, `${lines.join('\n')}\n`);
      return file;
    };
    const one = write('one.js', [
      "const ms = require('@alexify/metaschema');",
      "const { Schema } = require('../../index.js');",
      "module.exports = Schema.from({ n: 'integer' }, { metaschema: ms });",
    ]);
    const single = cli('compile', one, '--runtime', 'inline');
    assert.equal(single.status, 0, single.stderr);
    assert.equal(runInline(single.stdout).stringify({ n: 1 }), '[1]');
    // An ES module with a top-level await is never one require() loads.
    const waiting = write('waiting.mjs', [
      "import ms from '@alexify/metaschema';",
      'await Promise.resolve();',
      "export const Point = ms.Schema.from({ x: 'integer' });",
    ]);
    const awaited = cli('compile', waiting, '--runtime', 'inline');
    assert.equal(awaited.status, 0, awaited.stderr);
    assert.equal(runInline(awaited.stdout).Point.stringify({ x: 2 }), '[2]');
    const throwing = write('throwing.js', ["throw 'not an error';"]);
    const thrown = cli('compile', throwing);
    assert.equal(thrown.status, 3);
    assert.equal(thrown.stderr, 'not an error\n');
  });

  it('should write a baseline with snapshot and compare a module with it with check', () => {
    const dir = path.join(ROOT, 'tests', '.generated', 'evolution');
    fs.rmSync(dir, { recursive: true, force: true });
    const fixture = (version) => path.join('tests', 'fixtures', 'evolution', `${version}.js`);
    const v1 = path.join(dir, 'v1.json');
    const written = cli('snapshot', fixture('v1'), '--out', v1);
    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, '');
    const { baseline } = require('../../evolve.js');
    const { Schema: Definition } = require('@alexify/metaschema');
    const User = require('../fixtures/evolution/v1.js').User;
    assert.deepEqual(
      JSON.parse(fs.readFileSync(v1, 'utf8')),
      JSON.parse(JSON.stringify(baseline({ User: Schema.from(User) }))),
    );
    assert.ok(User instanceof Definition);
    // Without --out, the baseline goes to stdout; --only keeps the named schemas.
    const printed = cli('snapshot', fixture('v4'), '--only', 'User,Address');
    assert.equal(printed.status, 0, printed.stderr);
    assert.deepEqual(Object.keys(JSON.parse(printed.stdout).schemas), ['Address', 'User']);
    // V2 keeps every position; V3 appends an enum value, a warning --strict fails on.
    const two = cli('check', fixture('v2'), '--against', v1);
    assert.equal(two.status, 0, two.stderr);
    assert.equal(two.stdout, '1 schema compared: no problems; compatible\n');
    const three = cli('check', fixture('v3'), '--against', v1);
    assert.equal(three.status, 0, three.stderr);
    // The ids of the two versions compared lead the problems of a schema.
    const idOf = (version, name = 'User') => {
      const exported = require(`../fixtures/evolution/${version}.js`);
      if (name === 'User') return Schema.from(exported.User).id;
      return Schema.fromModel(exported.model)[name].id;
    };
    assert.equal(
      three.stdout,
      `User: ${idOf('v1')} → ${idOf('v3')}\n` +
        'warning  User.role: Enum value "guest" appended: deploy decoders before encoders (appended)\n' +
        '1 schema compared: 1 warning; compatible\n',
    );
    // `--against=file` is the other form of the option.
    assert.equal(cli('check', fixture('v2'), `--against=${v1}`).status, 0);
    const strict = cli('check', fixture('v3'), '--against', v1, '--strict');
    assert.equal(strict.status, 1);
    assert.match(strict.stdout, /1 warning; incompatible\n$/);
    // V4 breaks the rules, and brings two schemas the baseline does not have.
    const four = cli('check', fixture('v4'), '--against', v1);
    assert.equal(four.status, 1);
    assert.equal(
      four.stdout,
      [
        `User: ${idOf('v1')} → ${idOf('v4')}`,
        'error    User.id: Type changed: integer → number (type)',
        'info     User.name: Field "fullName" is now "name" (renamed)',
        'error    User.role: Enum value "guest" inserted before "admin", which moves (inserted)',
        'error    User.role: Enum value "admin" moved from position 0 to 2 (moved)',
        'info     Address: "Address" is not in the baseline: nothing to compare (new)',
        'info     Contact: "Contact" is not in the baseline: nothing to compare (new)',
        '1 schema compared, 2 new: 3 errors, 3 info; incompatible',
        '',
      ].join('\n'),
    );
    const json = cli('check', fixture('v4'), '--against', v1, '--json');
    assert.equal(json.status, 1);
    const result = JSON.parse(json.stdout);
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result.schemas), ['User', 'Address', 'Contact']);
    assert.equal(result.schemas.User.ok, false);
    assert.equal(result.schemas.User.problems.length, 4);
    assert.deepEqual(result.schemas.User.previous, { id: idOf('v1') });
    assert.deepEqual(result.schemas.User.next, { id: idOf('v4') });
    assert.deepEqual(result.schemas.Address, {
      ok: true,
      problems: [
        {
          path: '',
          rule: 'new',
          severity: 'info',
          message: '"Address" is not in the baseline: nothing to compare',
        },
      ],
      next: { id: idOf('v4', 'Address') },
    });
    // --only names the pairs to check.
    const only = cli('check', fixture('v4'), '--against', v1, '--only', 'Address', '--json');
    assert.equal(only.status, 0, only.stderr);
    assert.deepEqual(Object.keys(JSON.parse(only.stdout).schemas), ['Address']);
    // A schema the module no longer exports is a warning, which --strict fails on.
    const v4 = path.join(dir, 'v4.json');
    assert.equal(cli('snapshot', fixture('v4'), '--out', v4).status, 0);
    const gone = cli('check', fixture('v2'), '--against', v4, '--only', 'Address,Contact');
    assert.equal(gone.status, 0, gone.stderr);
    assert.equal(
      gone.stdout,
      'warning  Address: The module no longer exports "Address" (missing)\n' +
        'warning  Contact: The module no longer exports "Contact" (missing)\n' +
        '0 schemas compared, 2 missing from the module: 2 warnings; compatible\n' +
        'Nothing was compared: no schema is in both the module and the baseline\n',
    );
    assert.deepEqual(
      JSON.parse(cli('check', fixture('v2'), '--against', v4, '--only', 'Address', '--json').stdout)
        .schemas.Address.previous,
      { id: idOf('v4', 'Address') },
    );
    const goneStrict = cli('check', fixture('v2'), '--against', v4, '--strict', '--json');
    assert.equal(goneStrict.status, 1);
    assert.equal(JSON.parse(goneStrict.stdout).schemas.Address.ok, false);
    const nowhere = cli('check', fixture('v2'), '--against', v4, '--only', 'User, Nope');
    assert.equal(nowhere.status, 3);
    assert.equal(nowhere.stderr, 'Neither the module nor the baseline has a schema "Nope"\n');
    // A path with brackets follows the name without a dot.
    const list = path.join(dir, 'list.js');
    fs.writeFileSync(
      list,
      [
        "const ms = require('@alexify/metaschema');",
        "module.exports = ms.Schema.from({ array: { v: 'string' } });",
        '',
      ].join('\n'),
    );
    const listed = path.join(dir, 'list.json');
    assert.equal(cli('snapshot', list, '--out', listed).status, 0);
    fs.writeFileSync(
      list,
      [
        "const ms = require('@alexify/metaschema');",
        "module.exports = ms.Schema.from({ array: { v: 'integer' } });",
        '',
      ].join('\n'),
    );
    const items = cli('check', list, '--against', listed);
    assert.equal(items.status, 1);
    assert.match(
      items.stdout,
      /^error {4}default\[\]\.v: Type changed: string → integer \(type\)$/m,
    );
  });

  it('should refuse what check cannot compare', () => {
    const dir = path.join(ROOT, 'tests', '.generated', 'evolution');
    fs.mkdirSync(dir, { recursive: true });
    const fixture = path.join('tests', 'fixtures', 'evolution', 'v1.js');
    const usage = /^Usage: protoarray check <module> --against <baseline\.json>/m;
    // No baseline named: the command line is wrong.
    const missing = cli('check', fixture);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /^check needs --against <baseline\.json>$/m);
    assert.match(missing.stderr, usage);
    // A baseline that cannot be read, is not JSON, or does not rebuild: exit 1.
    const absent = cli('check', fixture, '--against', path.join(dir, 'absent.json'));
    assert.equal(absent.status, 3);
    assert.match(absent.stderr, /^Cannot read the baseline .*absent\.json: ENOENT/);
    const text = path.join(dir, 'text.json');
    fs.writeFileSync(text, 'not json');
    const invalid = cli('check', fixture, '--against', text);
    assert.equal(invalid.status, 3);
    assert.match(invalid.stderr, /^The baseline .*text\.json is not JSON: /);
    const v1 = path.join(dir, 'forged.json');
    assert.equal(cli('snapshot', fixture, '--out', v1).status, 0);
    const forged = JSON.parse(fs.readFileSync(v1, 'utf8'));
    forged.schemas.User.canonical = '{}';
    fs.writeFileSync(v1, JSON.stringify(forged));
    const stale = cli('check', fixture, '--against', v1);
    assert.equal(stale.status, 3);
    const canonical = Schema.from(require('../fixtures/evolution/v1.js').User).toString();
    const staleMessage =
      'The entry "User" rebuilds to another canonical form than it was written with (written: {}, ' +
      `now: ${canonical}): another version of protoarray wrote the baseline, or it was edited; ` +
      'compare the versions before writing it again';
    assert.equal(
      stale.stderr,
      `SchemaDefinitionError ALX_ERR_INVALID_SNAPSHOT: ${staleMessage} (schema "User")\n`,
    );
    // With --json a failure is JSON on stdout too, told from an incompatible
    // module by the exit code.
    const staleJson = cli('check', fixture, '--against', v1, '--json');
    assert.equal(staleJson.status, 3);
    assert.equal(staleJson.stderr, '');
    assert.deepEqual(JSON.parse(staleJson.stdout), {
      ok: false,
      error: {
        code: 'ALX_ERR_INVALID_SNAPSHOT',
        message: `SchemaDefinitionError ALX_ERR_INVALID_SNAPSHOT: ${staleMessage} (schema "User")`,
      },
    });
    // The code of a failure is the error's own, or ALX_ERR_MODULE for what the
    // module threw without one, beside the name of that error or the type of
    // what was thrown.
    const thrownModule = path.join(dir, 'throwing-check.js');
    fs.writeFileSync(thrownModule, "throw 'not an error';\n");
    const thrownText = cli('check', thrownModule, '--against', v1, '--json');
    assert.equal(thrownText.status, 3);
    assert.deepEqual(JSON.parse(thrownText.stdout).error, {
      code: 'ALX_ERR_MODULE',
      name: 'string',
      message: 'not an error',
    });
    const symbolModule = path.join(dir, 'symbol-check.js');
    fs.writeFileSync(symbolModule, "throw Symbol('odd');\n");
    const symbol = cli('check', symbolModule, '--against', v1, '--json');
    assert.equal(symbol.status, 3);
    assert.deepEqual(JSON.parse(symbol.stdout).error, {
      code: 'ALX_ERR_MODULE',
      name: 'symbol',
      message: 'Symbol(odd)',
    });
    const broken = cli('check', 'README.md', '--against', v1, '--json');
    assert.equal(broken.status, 3);
    const syntax = JSON.parse(broken.stdout).error;
    assert.equal(syntax.code, 'ALX_ERR_MODULE');
    assert.equal(syntax.name, 'SyntaxError');
    const absentJson = cli('check', fixture, '--against', path.join(dir, 'absent.json'), '--json');
    assert.equal(absentJson.status, 3);
    assert.equal(JSON.parse(absentJson.stdout).error.code, 'ALX_ERR_REFUSED');
    const thrownJson = cli('check', 'tests/fixtures/empty.js', '--against', v1, '--json');
    assert.equal(thrownJson.status, 3);
    assert.deepEqual(JSON.parse(thrownJson.stdout).error, {
      code: 'ALX_ERR_REFUSED',
      message: 'The module exports no schema',
    });
    // The module is checked before the baseline is read.
    const none = cli('check', 'tests/fixtures/empty.js', '--against', v1);
    assert.equal(none.status, 3);
    assert.equal(none.stderr, 'The module exports no schema\n');
  });

  it('should write the binary wire next to the text codec with --binary', () => {
    const { Address, User } = require('../fixtures/schemas.js');
    const reference = { Address: Schema.from(Address), User: Schema.from(User) };
    const user = { id: 1, name: 'A', home: { city: 'K' }, role: 'user' };
    const inline = cli('compile', 'tests/fixtures/schemas.js', '--runtime', 'inline', '--binary');
    assert.equal(inline.status, 0, inline.stderr);
    const copies = runInline(inline.stdout);
    const bytes = copies.User.toBinary(user);
    assert.deepEqual(Array.from(bytes), Array.from(toBinary(reference.User, user)));
    assert.deepEqual(
      JSON.parse(JSON.stringify(copies.User.fromBinary(bytes))),
      JSON.parse(JSON.stringify(fromBinary(reference.User, bytes))),
    );
    assert.deepEqual(
      Array.from(copies.Address.toBinary({ city: 'K' })),
      Array.from(toBinary(reference.Address, { city: 'K' })),
    );
    // The text wire is still there.
    assert.equal(copies.User.stringify(user), '[1,"A",["K"],null,1]');
    // Without the flag a module carries no bytes.
    const text = cli('compile', 'tests/fixtures/schemas.js', '--runtime', 'inline');
    assert.equal(text.status, 0, text.stderr);
    assert.equal(runInline(text.stdout).User.toBinary, undefined);
    // An import module carries it in the compiled option, the ES format too.
    const imported = cli('compile', 'tests/fixtures/schemas.js', '--binary', '--format', 'esm');
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout.match(/binary:\(function/g).length, 2);
    assert.match(imported.stdout, /^R\.check\(2\);$/m);
    // A schema with no binary form is refused, named with its field.
    const dir = path.join(ROOT, 'tests', '.generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'interned.js');
    fs.writeFileSync(
      file,
      [
        "const ms = require('@alexify/metaschema');",
        "const { Schema } = require('../../index.js');",
        "const Tag = new Schema('Tag', { name: 'string' }, { metaschema: ms, intern: true });",
        'module.exports = { Tag };\n',
      ].join('\n'),
    );
    const refused = cli('compile', file, '--binary');
    assert.equal(refused.status, 3);
    assert.equal(
      refused.stderr,
      'SchemaDefinitionError ALX_ERR_NO_BINARY_FORM: The binary wire has no form for an interned ' +
        'string at "name" (schema "Tag", field "name")\n',
    );
    assert.equal(cli('compile', file).status, 0);
  });
});
