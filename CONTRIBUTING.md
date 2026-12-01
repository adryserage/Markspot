# Contributing to Markspot

Thanks for helping. Bug reports, ideas and fixes are all welcome.

## Ways to contribute

- Report a bug: open an [issue](https://github.com/adryserage/Markspot/issues/new) with your browser, your system, the Markspot version (first line printed by `markspot` with no arguments) and the steps that show the bug.
- Ask a question or propose an idea in [Discussions](https://github.com/adryserage/Markspot/discussions).
- Fix something: see the next section first.

## Discuss before you code

Only collaborators can open pull requests in this repository. To propose a change, open an issue or a [discussion](https://github.com/adryserage/Markspot/discussions) that says what you want to change and why. If the maintainer agrees in that thread, they make the change or invite you as a collaborator so you can send the pull request. No agreed discussion or issue means no collaborator invitation and no pull request.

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

1. Create a branch from `main`.
2. Make one change per pull request.
3. Add a line to [CHANGELOG.md](CHANGELOG.md) and [CHANGELOG.fr.md](CHANGELOG.fr.md) when users will notice the change.
4. Open the pull request against `main` and fill in the template, including the linked issue or discussion.
