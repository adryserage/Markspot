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

From a clone:

```sh
git clone https://github.com/adryserage/Markspot
cd Markspot
npm install
npm run build
node dist/cli.js install
```

Then, in `chrome://extensions`, turn on developer mode, click "Load unpacked" and choose the `extension/` folder of the repository. Remove the store copy first, since both have the same id, and check before that no note shows "Pending". From a clone, `node dist/cli.js` stands in for `markspot` in every command of the documentation.

```sh
npm run build       # dist/cli.js and extension/dist/
npm run typecheck   # tsc --noEmit
npm test            # unit tests (node --test)
npm run smoke       # the built MCP server, markspot listen and the Claude Desktop flow
npm run e2e         # end-to-end tests on a dedicated Chrome with CDP on 127.0.0.1:9223
npm run e2e:real    # a real Claude Code session end to end (costs a few turns)
```

`npm run e2e` does not build, so run `npm run build` first. Set `MARKSPOT_CDP` to use another debugging port.

Before you open a pull request, run `npm run typecheck`, `npm test` and `npm run smoke`. Run `npm run e2e` too when you change the extension or the page overlay.

The design notes are in [docs/conception.md](docs/conception.md) (in French).

## Adding a browser

Chromium-based browsers (Edge, Vivaldi, Arc…) are declared in `src/cli/browsers.ts`, one entry each, saying where the browser looks for the local program on each system. `install`, `uninstall` and `doctor` pick it up on their own. Add its test to `tests/unit/browsers.test.ts`.

## Documentation

Each guide exists in English and in French. Change both in the same pull request: `README.md` and `README.fr.md`, `docs/features.md` and `docs/fonctions.md`, and the `docs/*.md` guides with their `.fr.md` version. npm shows the README of the last published version.

## Pull requests

1. Create a branch from `main`.
2. Make one change per pull request.
3. Add a line to [CHANGELOG.md](CHANGELOG.md) and [CHANGELOG.fr.md](CHANGELOG.fr.md) when users will notice the change.
4. Open the pull request against `main` and fill in the template, including the linked issue or discussion.
