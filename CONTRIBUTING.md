# Contributing

You need Node 20 or later. There is nothing to install: clone the repository and run `npm test`.

## Add a language

This is the best first contribution, and it usually takes about ten lines.

1. In `index.js`, add an entry to `LANGUAGES` with the file extensions, the comment style and the calls that read a variable.
2. In `test/envtruth.test.js`, add a row to `CASES` with a snippet and the names it should find.
3. Add the language to the table in `README.md`.

## Report a wrong result

Open an issue with the smallest snippet that shows it and the output you expected. A failing row in `CASES` is even better. Please remove any real secrets first.

## Ground rules

- No runtime dependencies.
- envtruth never opens a real `.env` file. Changes that would are declined, even behind an option.
