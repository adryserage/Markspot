# Contributing to Markspot

Thanks for helping. Bug reports, ideas and fixes are all welcome.

## Ways to contribute

- Report a bug: open an [issue](https://github.com/adryserage/Markspot/issues/new) with your browser, your system, the Markspot version (first line printed by `markspot` with no arguments) and the steps that show the bug.
- Ask a question or propose an idea in [Discussions](https://github.com/adryserage/Markspot/discussions).
- Fix something: see the next section first.

## Discuss before you code

Open a pull request directly only for a small, obvious fix: a typo, a broken link, a bug with a clear cause and a one-place fix.

Everything else starts as an issue or a [discussion](https://github.com/adryserage/Markspot/discussions), and waits for the maintainer to agree before anyone writes code. That covers a new feature, a new browser, a change to how notes are stored or sent, a change to the extension's permissions, a new dependency and any refactor. A pull request without a linked issue or discussion may be closed without review.

AI tools are welcome. Say in the pull request which ones you used and for what, and make sure you understand and have run every line you submit.

## Development setup

The [Development](README.md#development) section of the README explains how to build from a clone and load the extension. Before you open a pull request, run:

```sh
npm run typecheck
npm test
npm run smoke
```

Run `npm run e2e` too when you change the extension or the page overlay.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make one change per pull request.
3. Add a line to [CHANGELOG.md](CHANGELOG.md) and [CHANGELOG.fr.md](CHANGELOG.fr.md) when users will notice the change.
4. Open the pull request against `main` and fill in the template, including the linked issue or discussion.
