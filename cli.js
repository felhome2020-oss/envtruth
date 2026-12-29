#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { check } from './index.js';

const HELP = `envtruth [path] [options]

Checks that .env.example lists every environment variable your code reads.

  --example <file>   example file, relative to path (default: .env.example)
  --ignore <names>   comma-separated names to skip; a trailing * matches a prefix
  --exclude <paths>  comma-separated files or folders to skip, relative to path
  --include-tests    also require variables that only test files read
  --fix              add the missing variables to the example file, with empty values
  --strict           also fail on documented variables that nothing reads
  --json             print the full result as JSON
  -h, --help         show this help
  -v, --version      show the version

Exit codes: 0 in sync, 1 out of sync, 2 wrong usage.`;

const list = (values) => (values ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function main() {
  const { values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      example: { type: 'string' },
      ignore: { type: 'string', multiple: true },
      exclude: { type: 'string', multiple: true },
      'include-tests': { type: 'boolean' },
      fix: { type: 'boolean' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (opt.help) return console.log(HELP);
  if (opt.version) {
    return console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
  }
  if (positionals.length > 1) throw new Error('expected a single path');
  const root = positionals[0] ?? '.';
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);

  const result = check(root, {
    example: opt.example,
    ignore: list(opt.ignore),
    exclude: list(opt.exclude),
    includeTests: opt['include-tests'],
  });
  const { example, missing, unused, dynamic } = result;
  const examplePath = join(root, example);

  if (opt.fix && missing.length) {
    const before = existsSync(examplePath) ? readFileSync(examplePath, 'utf8') : '';
    const lines = missing.map((m) => `# read in ${m.locations[0].file}\n${m.name}=\n`);
    appendFileSync(examplePath, (before && !before.endsWith('\n') ? '\n' : '') + lines.join(''));
  }

  const failed = (missing.length > 0 && !opt.fix) || (opt.strict && unused.length > 0);
  process.exitCode = failed ? 1 : 0;
  if (opt.json) return console.log(JSON.stringify(result, null, 2));

  console.log(`envtruth: ${plural(result.files, 'file')} scanned, ${plural(result.used, 'variable')} read`);
  const width = Math.max(0, ...[...missing, ...unused].map((v) => v.name.length)) + 2;
  if (missing.length) {
    console.log(`\n${opt.fix ? 'Added to' : 'Missing from'} ${example} (${missing.length})`);
    for (const { name, locations: [first, ...rest] } of missing) {
      const more = rest.length ? ` (+${rest.length} more)` : '';
      console.log(`  ${name.padEnd(width)}${first.file}:${first.line}${more}`);
    }
  }
  if (unused.length) {
    console.log(`\nDocumented but never read (${unused.length})`);
    for (const { name, line } of unused) console.log(`  ${name.padEnd(width)}${example}:${line}`);
  }
  if (dynamic.length) {
    console.log(`\nComputed names, check by hand (${dynamic.length})`);
    for (const { file, line } of dynamic) console.log(`  ${file}:${line}`);
  }
  if (!missing.length && !unused.length) console.log(`${example} is in sync.`);

  if (process.env.GITHUB_ACTIONS === 'true' && !opt.fix) {
    for (const { name, locations: [at] } of missing) {
      console.log(`::error file=${join(root, at.file)},line=${at.line}::${name} is read here but missing from ${example}`);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`envtruth: ${error.message}`);
  process.exitCode = 2;
}
