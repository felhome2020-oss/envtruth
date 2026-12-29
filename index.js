import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';

const NAME = '([A-Za-z_][A-Za-z0-9_]*)';
const STR = `['"]${NAME}['"]`;
const NOT_WRITE = '(?!\\s*=(?![=>~]))'; // skip `process.env.X = 1`, keep `== 1`
const rx = (source) => new RegExp(source, 'g');

const SLASH = /^\s*(\/\/|\/\*|\*)/;
const HASH = /^\s*#/;

// To add a language: list its extensions, comment style and the calls that read a variable.
// `reads` capture the name, `lists` capture a `{ A, B: b }` body, `dynamic` marks computed names.
const LANGUAGES = [
  {
    ext: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.svelte', '.astro'],
    comment: SLASH,
    reads: [
      rx(`(?:process|Bun)\\.env\\??\\.${NAME}\\b${NOT_WRITE}`),
      rx(`(?:process|Bun)\\.env(?:\\?\\.)?\\[\\s*${STR}\\s*\\]${NOT_WRITE}`),
      rx(`import\\.meta\\.env\\.(?!(?:MODE|DEV|PROD|SSR|BASE_URL)\\b)${NAME}`),
      rx(`Deno\\.env\\.get\\(\\s*${STR}`),
    ],
    lists: [
      /\{([^{}]*)\}\s*=\s*(?:process|Bun|import\.meta)\.env\b(?!\s*[.[?])/g,
      /import\s*\{([^{}]*)\}\s*from\s*['"]\$env\/static\/(?:private|public)['"]/g,
    ],
    dynamic: [/(?:process|Bun)\.env(?:\?\.)?\[\s*[^'"\s]/g, /Deno\.env\.get\(\s*[^'"\s)]/g],
  },
  {
    ext: ['.py'],
    comment: HASH,
    // Bare `environ` only counts when it comes from os: WSGI code uses the name for request data.
    prepare: (code) =>
      /^\s*from\s+os\s+import\b/m.test(code) ? code.replace(/(?<![\w.])(environ|getenv)\b/g, 'os.$1') : code,
    reads: [
      rx(`\\bos\\.environ\\[\\s*${STR}\\s*\\]${NOT_WRITE}`),
      rx(`\\bos\\.(?:environ\\.get|getenv)\\(\\s*${STR}`),
    ],
    dynamic: [/\bos\.environ\[\s*[^'"\s]/g, /\bos\.(?:environ\.get|getenv)\(\s*[^'"\s)]/g],
  },
  {
    ext: ['.go'],
    comment: SLASH,
    reads: [rx(`os\\.(?:Getenv|LookupEnv)\\(\\s*${STR}`)],
    dynamic: [/os\.(?:Getenv|LookupEnv)\(\s*[^"\s)]/g],
  },
  {
    ext: ['.rb', '.rake', '.erb'],
    comment: HASH,
    reads: [rx(`\\bENV\\[\\s*${STR}\\s*\\]${NOT_WRITE}`), rx(`\\bENV\\.fetch\\(?\\s*${STR}`)],
    dynamic: [/\bENV\[\s*[^'"\s]/g, /\bENV\.fetch\(\s*[^'"\s]/g],
  },
  {
    ext: ['.rs'],
    comment: SLASH,
    reads: [rx(`\\benv::var(?:_os)?\\(\\s*${STR}`), rx(`\\b(?:option_)?env!\\(\\s*${STR}`)],
    dynamic: [/\benv::var(?:_os)?\(\s*[^"\s)]/g],
  },
  {
    ext: ['.php'],
    comment: /^\s*(\/\/|\/\*|\*|#(?!\[))/,
    reads: [rx(`\\b(?:getenv|env)\\(\\s*${STR}`), rx(`\\$_ENV\\[\\s*${STR}\\s*\\]${NOT_WRITE}`)],
    dynamic: [/\b(?:getenv|env)\(\s*\$/g, /\$_ENV\[\s*\$/g],
  },
  {
    ext: ['.java', '.kt', '.kts', '.scala', '.cs'],
    comment: SLASH,
    reads: [rx(`System\\.getenv\\(\\s*${STR}`), rx(`Environment\\.GetEnvironmentVariable\\(\\s*${STR}`)],
    dynamic: [/System\.getenv\(\s*[^"\s)]/g, /Environment\.GetEnvironmentVariable\(\s*[^"\s)]/g],
  },
  {
    ext: ['.ex', '.exs'],
    comment: HASH,
    reads: [rx(`System\\.(?:get_env|fetch_env!?)\\(\\s*${STR}`)],
    dynamic: [/System\.(?:get_env|fetch_env!?)\(\s*[^"\s)]/g],
  },
];

const COMPOSE = { comment: HASH, reads: [rx(`(?<!\\$)\\$\\{?${NAME}`)], dynamic: [] };
const BY_EXT = new Map(LANGUAGES.flatMap((lang) => lang.ext.map((ext) => [ext, lang])));

const SKIP_DIRS = new Set(
  ('node_modules bower_components vendor dist build out target coverage venv env site-packages ' +
    '__pycache__ deps _build tmp').split(' '),
);
const EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.dist'];
const MAX_BYTES = 1024 * 1024;
const TESTS = new RegExp(
  '(^|/)(tests?|specs?|e2e|fixtures|cypress|playwright|__(tests|mocks|fixtures)__)/|' +
    '[._](test|spec|e2e|cy)\\.\\w+$|(^|/)(test_[^/]*|conftest)\\.py$',
);

/** Variables set by the OS, the runtime or CI, which nobody documents. */
export const BUILTIN = (
  'NODE_ENV CI HOME PATH PWD USER SHELL TERM LANG TZ TMPDIR TEMP TMP APPDATA USERPROFILE ' +
  'GITHUB_ACTIONS NO_COLOR FORCE_COLOR hasOwnProperty npm_* CARGO_*'
).split(' ');

export function languageFor(file) {
  if (/^(docker-)?compose.*\.ya?ml$/.test(basename(file))) return COMPOSE;
  return BY_EXT.get(extname(file).toLowerCase());
}

/** Find variable reads in one file's text: `{ reads: [{ name, line }], dynamic: [line] }`. */
export function extract(text, file) {
  const lang = languageFor(file);
  if (!lang) return { reads: [], dynamic: [] };
  const visible = text
    .split('\n')
    .map((line) => (lang.comment.test(line) || line.includes('envtruth-ignore') ? '' : line))
    .join('\n');
  const code = lang.prepare?.(visible) ?? visible;
  const lineAt = (index) => code.slice(0, index).split('\n').length;
  const reads = [];
  const dynamic = [];

  for (const re of lang.reads) {
    for (const m of code.matchAll(re)) reads.push({ name: m[1], line: lineAt(m.index) });
  }
  for (const re of lang.lists ?? []) {
    for (const m of code.matchAll(re)) {
      let offset = m.index + m[0].indexOf('{') + 1;
      // Blank out trailing comments but keep the length, so line numbers stay right.
      const body = m[1].replace(/\/\/.*/g, (c) => ' '.repeat(c.length));
      for (const part of body.split(',')) {
        const key = part.match(/^(\s*)([A-Za-z_]\w*)\s*(?:[:=]|as\b|$)/);
        if (key) reads.push({ name: key[2], line: lineAt(offset + key[1].length) });
        else if (part.includes('...')) dynamic.push(lineAt(offset));
        offset += part.length + 1;
      }
    }
  }
  for (const re of lang.dynamic) {
    for (const m of code.matchAll(re)) dynamic.push(lineAt(m.index));
  }
  return { reads, dynamic };
}

/** Parse an example file. `# NAME=` counts as documented but optional. */
export function parseExample(text) {
  const vars = new Map();
  text.split('\n').forEach((line, i) => {
    const m = line.match(/^\s*(#\s*)?(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m && !vars.has(m[2])) vars.set(m[2], { line: i + 1, optional: Boolean(m[1]) });
  });
  return vars;
}

/** True for files that hold real values. envtruth never opens these. */
export function isSecretFile(file) {
  const name = basename(file);
  return /^\.env(\..+)?$/.test(name) && !/\.(example|sample|template|dist)$/.test(name);
}

function* walk(dir, root, exclude) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(root, path).split(sep).join('/');
    if (exclude.some((e) => rel === e || rel.startsWith(`${e}/`))) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) yield* walk(path, root, exclude);
    } else if (entry.isFile() && languageFor(entry.name) && statSync(path).size <= MAX_BYTES) {
      yield { path, rel };
    }
  }
}

/** Compare the variables a project reads with the ones its example file documents. */
export function check(root = '.', { example, ignore = [], exclude = [], includeTests = false } = {}) {
  const exampleName = example ?? EXAMPLES.find((name) => existsSync(join(root, name))) ?? EXAMPLES[0];
  if (isSecretFile(exampleName)) throw new Error(`refusing to open ${exampleName}: it may hold real secrets`);
  const examplePath = join(root, exampleName);
  if (example && !existsSync(examplePath)) throw new Error(`${examplePath} does not exist`);
  const documented = existsSync(examplePath) ? parseExample(readFileSync(examplePath, 'utf8')) : new Map();

  const patterns = [...BUILTIN, ...ignore];
  const ignored = (name) =>
    patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));

  const used = new Map();
  const inTests = new Set(); // read by tests only: never missing, never unused
  const dynamic = [];
  let files = 0;
  const skip = exclude.map((e) => e.replace(/^\.\//, '').replace(/\/+$/, ''));
  for (const { path, rel } of walk(root, root, skip)) {
    files += 1;
    const isTest = !includeTests && TESTS.test(rel);
    const found = extract(readFileSync(path, 'utf8'), rel);
    for (const { name, line } of found.reads) {
      if (ignored(name)) continue;
      if (isTest) {
        inTests.add(name);
        continue;
      }
      if (!used.has(name)) used.set(name, []);
      used.get(name).push({ file: rel, line });
    }
    if (!isTest) for (const line of found.dynamic) dynamic.push({ file: rel, line });
  }

  const byName = (a, b) => (a.name < b.name ? -1 : 1);
  return {
    example: exampleName,
    files,
    used: used.size,
    missing: [...used]
      .filter(([name]) => !documented.has(name))
      .map(([name, locations]) => ({ name, locations }))
      .sort(byName),
    unused: [...documented]
      .filter(([name, d]) => !d.optional && !used.has(name) && !inTests.has(name) && !ignored(name))
      .map(([name, d]) => ({ name, line: d.line }))
      .sort(byName),
    dynamic,
  };
}
