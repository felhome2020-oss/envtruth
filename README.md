# envtruth

[![CI](https://github.com/felhome2020-oss/envtruth/actions/workflows/ci.yml/badge.svg)](https://github.com/felhome2020-oss/envtruth/actions/workflows/ci.yml)

`.env.example` goes out of date the day someone adds `process.env.NEW_KEY` and forgets to write it down. The next person to clone the project finds out from a crash.

envtruth reads your code, compares it with `.env.example`, and fails the build when they disagree.

```console
$ npx envtruth
envtruth: 2 files scanned, 3 variables read

Missing from .env.example (2)
  QUEUE_URL       src/worker.py:2
  STRIPE_KEY      src/pay.ts:3

Documented but never read (1)
  OLD_REDIS_HOST  .env.example:2

Computed names, check by hand (1)
  src/worker.py:3
```

- **Safe with secrets.** It never opens a real `.env` file, and refuses if you point it at one.
- **One tool for mixed repositories.** A TypeScript front end, a Python worker and a compose file are checked together.
- **Honest about what it can't see.** Names built at run time, like `process.env[key]`, are listed instead of silently skipped.
- **No dependencies.** It needs Node 20 or later and nothing else.

## Use it in GitHub Actions

```yaml
- uses: actions/checkout@v4
- uses: felhome2020-oss/envtruth@main
  with:
    args: --ignore AWS_* --exclude scripts
```

Missing variables show up as annotations on the lines that read them. `path` checks a subfolder, which is handy in a monorepo.

## Options

| Option | What it does |
| --- | --- |
| `--fix` | Adds the missing variables to the example file, with empty values |
| `--strict` | Also fails on documented variables that nothing reads |
| `--include-tests` | Also requires variables that only test files read; they are skipped by default |
| `--ignore A,B_*` | Skips these names; a trailing `*` matches a prefix |
| `--exclude a,b/c` | Skips these files or folders |
| `--example <file>` | Uses another example file. By default it looks for `.env.example`, `.env.sample`, `.env.template` and `.env.dist` |
| `--json` | Prints the full result as JSON |

Exit codes: `0` in sync, `1` out of sync, `2` wrong usage.

To skip one line of code, add a comment containing `envtruth-ignore`. To mark a variable as optional, comment it out in the example file: `# DEBUG=` counts as documented.

## Languages

| Language | What it finds |
| --- | --- |
| JavaScript, TypeScript, Vue, Svelte, Astro | `process.env`, `import.meta.env`, `Bun.env`, `Deno.env.get`, destructuring, `$env/static` |
| Python | `os.environ`, `os.getenv` |
| Go | `os.Getenv`, `os.LookupEnv` |
| Ruby | `ENV[]`, `ENV.fetch` |
| Rust | `env::var`, `env!`, `option_env!` |
| PHP | `getenv`, `env()`, `$_ENV` |
| Java, Kotlin, Scala, C# | `System.getenv`, `Environment.GetEnvironmentVariable` |
| Elixir | `System.get_env`, `System.fetch_env` |
| Docker Compose | `${NAME}`, `$NAME` |

Missing yours? [Adding a language](CONTRIBUTING.md) takes about ten lines, and [these ones are waiting for someone](https://github.com/felhome2020-oss/envtruth/issues?q=is%3Aopen+label%3A%22good+first+issue%22). First-time contributors are welcome.

## Use it from code

```js
import { check } from 'envtruth';

const { missing, unused, dynamic } = check('./packages/api', { ignore: ['AWS_*'] });
```

## Limits

envtruth matches patterns; it does not parse or run your code. It won't see variables read through a wrapper, such as Pydantic settings or a `config('NAME')` helper, and may list those as never read. That is why unused variables only fail the build with `--strict`.

It also won't tell you whether your own `.env` is complete, because it doesn't open it. For that, look at [dotenv-linter](https://github.com/dotenv-linter/dotenv-linter) or [dotenv-diff](https://www.npmjs.com/package/dotenv-diff).

## License

[MIT](LICENSE)
