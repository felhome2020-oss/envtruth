import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, extract, isSecretFile, parseExample } from '../index.js';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const names = (text, file) => extract(text, file).reads.map((r) => r.name).sort();

function project(files) {
  const root = mkdtempSync(join(tmpdir(), 'envtruth-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const run = (...args) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });

// One row per language: [file name, source, expected names].
const CASES = [
  ['a.ts', `process.env.A; process.env['B']; process.env?.C; import.meta.env.VITE_D; Deno.env.get("E")`, 'A B C E VITE_D'],
  ['a.js', `const {\n  A, // the, first\n  B: b = 'x',\n} = process.env;`, 'A B'],
  ['a.svelte', `import { A, B as b } from '$env/static/private';`, 'A B'],
  ['a.py', `os.environ["A"]; os.environ.get('B', 1); os.getenv(\n  "C")`, 'A B C'],
  ['b.py', `from os import environ, getenv\nenviron["A"]; getenv("B")`, 'A B'],
  ['wsgi.py', `def app(environ, start):\n  environ["PATH_INFO"]`, ''],
  ['a.go', `os.Getenv("A"); v, ok := os.LookupEnv("B")`, 'A B'],
  ['a.rb', `ENV['A']; ENV.fetch("B", nil)`, 'A B'],
  ['a.rs', `std::env::var("A")?; env!("B"); option_env!("C")`, 'A B C'],
  ['a.php', `getenv('A'); env('B', false); $_ENV["C"]`, 'A B C'],
  ['A.java', `System.getenv("A")`, 'A'],
  ['A.cs', `Environment.GetEnvironmentVariable("A")`, 'A'],
  ['a.exs', `System.get_env("A"); System.fetch_env!("B")`, 'A B'],
  ['docker-compose.yml', 'x: ${A:-1}\ny: $B\nz: $${NOT_ME}', 'A B'],
];
for (const [file, source, expected] of CASES) {
  test(`finds reads in ${file}`, () => assert.equal(names(source, file).join(' '), expected));
}

test('skips writes, comments, ignored lines and other files', () => {
  assert.deepEqual(names(`process.env.A = '1'\n// process.env.B\nprocess.env.C // envtruth-ignore`, 'a.js'), []);
  assert.deepEqual(names(`os.environ["A"] = "1"\n# os.getenv("B")`, 'a.py'), []);
  assert.deepEqual(names('process.env.A', 'notes.md'), []);
  assert.deepEqual(names(`process.env.A === '1'; if (process.env.B == 1) {}`, 'a.js'), ['A', 'B']);
});

test('reports line numbers and computed names', () => {
  const found = extract(`\nprocess.env.A;\nprocess.env[key];\nconst {\n  B,\n  ...rest\n} = process.env`, 'a.js');
  assert.deepEqual(found.reads, [{ name: 'A', line: 2 }, { name: 'B', line: 5 }]);
  assert.deepEqual(found.dynamic.length, 2);
  assert.equal(found.dynamic.includes(3), true);
});

test('parses example files', () => {
  const vars = parseExample('A=1\nexport B=\n# C=optional\n# just a note\n');
  assert.deepEqual([...vars.keys()], ['A', 'B', 'C']);
  assert.equal(vars.get('C').optional, true);
});

test('never treats a real env file as an example', () => {
  for (const file of ['.env', '.env.local', '.env.production', 'app/.env']) assert.equal(isSecretFile(file), true);
  for (const file of ['.env.example', '.env.production.example', '.env.dist']) assert.equal(isSecretFile(file), false);
  assert.throws(() => check(project({ '.env': 'A=1' }), { example: '.env' }), /refusing/);
});

test('compares code with the example file', () => {
  const root = project({
    '.env.example': 'A=\nOLD=\n# MAYBE=\n',
    'src/a.js': 'process.env.A; process.env.NEW; process.env.NODE_ENV; process.env.AWS_KEY',
    'src/b.py': 'os.getenv("NEW")',
    'node_modules/x/i.js': 'process.env.HIDDEN',
    'scripts/c.js': 'process.env.SCRIPT',
  });
  const result = check(root, { ignore: ['AWS_*'], exclude: ['./scripts/'] });
  assert.deepEqual(result.missing.map((m) => [m.name, m.locations.length]), [['NEW', 2]]);
  assert.deepEqual(result.unused, [{ name: 'OLD', line: 2 }]);
});

test('variables read only by tests are neither missing nor unused', () => {
  const root = project({
    '.env.example': 'E2E_USER=\n',
    'src/a.test.ts': 'process.env.ONE; process.env[key]',
    'tests/login.js': 'process.env.E2E_USER',
    'pkg/b_test.go': 'os.Getenv("TWO")',
    'test_c.py': 'os.getenv("THREE")',
    'src/latest.js': 'process.env.REAL',
  });
  const names = (options) => check(root, options).missing.map((m) => m.name);
  assert.deepEqual(names(), ['REAL']);
  assert.deepEqual(check(root).unused, []);
  assert.deepEqual(check(root).dynamic, []);
  assert.deepEqual(names({ includeTests: true }), ['ONE', 'REAL', 'THREE', 'TWO']);
});

test('cli: exit codes, --fix, --strict and --json', () => {
  const root = project({ '.env.example': 'OLD=1', 'a.js': 'process.env.NEW' });
  const first = run(root);
  assert.equal(first.status, 1);
  assert.match(first.stdout, /NEW\s+a\.js:1/);
  assert.equal(run(root, '--fix').status, 0);
  assert.equal(readFileSync(join(root, '.env.example'), 'utf8'), 'OLD=1\n# read in a.js\nNEW=\n');
  assert.equal(run(root).status, 0);
  assert.equal(run(root, '--strict').status, 1);
  assert.equal(JSON.parse(run(root, '--json').stdout).unused[0].name, 'OLD');
  assert.equal(run(root, '--nope').status, 2);
  assert.equal(run(join(root, 'missing')).status, 2);
});
