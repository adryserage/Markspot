# Contributing to Markspot

Français : [CONTRIBUTING.fr.md](CONTRIBUTING.fr.md)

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

Then, in `chrome://extensions`, turn on developer mode, click "Load unpacked" and choose the `extension/` folder of the repository. Remove the store copy first, since both have the same id, and check before that no note shows "Pending". From a clone, `node dist/cli.js` stands in for `markspot` in every command of the documentation. Do not use the Claude Code plugin with a clone: it runs the `markspot` of your `PATH`, not the clone.

```sh
npm run build       # dist/cli.js and extension/dist/
npm run typecheck   # tsc --noEmit
npm test            # unit tests (node --test)
npm run smoke       # the built MCP server, markspot listen, the review flow and the install
npm run smoke:old   # markspot 0.5.0 from npm on the same notes folder (needs a network connection)
npm run e2e         # end-to-end tests, each in its own Chrome and notes folder
npm run e2e:real    # a real Claude Code session end to end (costs a few turns)
npm run e2e:real:codex   # the same with a real Codex session, on Linux or Windows (costs a few turns)
npm run e2e:store   # the extension the Chrome Web Store serves now, with this local program
npm run site        # the website, in site/dist/
```

`npm run e2e` does not build, so run `npm run build` first. It needs `google-chrome` (or `MARKSPOT_CHROME`). That Chrome reaches this computer only, never the internet. Add names to run only some tests: `npm run e2e copy masks`. `npm test` includes random data with a fixed seed (`tests/unit/fuzz.test.ts`); `MARKSPOT_FUZZ_SEED=<number>` tries another one.

npm serves a new version before Google has reviewed its extension, so the local program must keep working with the extension the store serves. `npm run e2e:store` checks it in its own Chrome and notes folder, and `npm publish` stops when it fails. It needs `google-chrome` (or `MARKSPOT_CHROME`), `unzip` and a network connection.

`npm run e2e:real` and `npm run e2e:real:codex` use your account, your installed Markspot and the Chrome at `MARKSPOT_CDP` (by default `http://127.0.0.1:9223`). For Codex, run `codex login` and `node dist/cli.js install --agent claude,codex` first.

Before you open a pull request, run `npm run typecheck`, `npm test` and `npm run smoke`. Run `npm run e2e` too when you change the extension or the page overlay.

The design notes are in [docs/conception.md](docs/conception.md).

## Adding a browser

Chromium-based browsers (Edge, Vivaldi, Arc…) are declared in `src/cli/browsers.ts`, one entry each, saying where the browser looks for the local program on each system. `install`, `uninstall` and `doctor` pick it up on their own. Add its test to `tests/unit/browsers.test.ts`.

## Changing the version

The version is in `package.json`, `package-lock.json`, `extension/manifest.json` and `.claude-plugin/plugin.json`. Change them together: `npm run build` stops when the extension manifest differs from `package.json`, and `npm test` fails when the plugin or `package-lock.json` does.

## Publishing a version

1. Change the version (above), date its section in both changelogs, and merge into `main`.
2. Put the tag on that commit: `git tag v<version> <commit> && git push origin v<version>`.
3. [`release.yml`](.github/workflows/release.yml) refuses a tag that differs from `package.json` or is not on `main`. It then runs the checks of `npm publish`, `npm run e2e:store` included, and waits.
4. The maintainer opens the run in [Actions](https://github.com/adryserage/Markspot/actions/workflows/release.yml) and approves it with "Review deployments". GitHub gives 30 days to do so. An AI agent never approves, even when it is signed in to the maintainer's account.
5. npm gets the package, then the GitHub release appears with the npm package, the Chrome Web Store ZIP and the English section of the changelog.

The Chrome Web Store is a separate step: see [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md). If a step fails for a passing reason, use "Re-run failed jobs". If the code is at fault, fix it and publish the next version number.

To try the checks without publishing, start the workflow by hand ("Run workflow").

npm accepts the package without a password or a token because it trusts this workflow ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). The maintainer sets this once, in the [settings of the package](https://www.npmjs.com/package/markspot/access), under "Trusted publishing", with GitHub Actions. Case matters:

| Field | Value |
| --- | --- |
| Organization or user | `adryserage` |
| Repository | `Markspot` |
| Workflow filename | `release.yml` |
| Environment name | `npm` |
| Allowed actions | tick `npm publish`; leave `npm dist-tag` off |

Do it just before pushing a tag: npm drops the setting if no version is published with it within two days. npm does not check the values when you save them, so a mistake shows only when publishing.

## Language and documentation

English is the default language: code comments, commits, pull requests and every document. Each document has a French translation next to it, named `<name>.fr.md` (`docs/features.md` and `docs/features.fr.md`). Change both in the same pull request. `LICENSE`, `NOTICE`, `skill/SKILL.md` and the GitHub templates exist in English only.

The interface texts are in English and in French in `src/core/i18n.ts` and `extension/_locales/`.

npm shows the README of the last published version.

The [website](https://adryserage.github.io/Markspot/) is built from these same documents and from `site/landing.ts`, where each text has its English and its French side by side. A merge into `main` publishes it. What the extension of the Chrome Web Store does not have yet is marked there with `since("<version>")`: the mark goes away when `CHROMEWEBSTORE.md` gives that version, or a later one, as published. `npm test` checks every link between its pages.

## Pull requests

1. Create a branch from `main`.
2. Make one change per pull request.
3. Add a line to [CHANGELOG.md](CHANGELOG.md) and [CHANGELOG.fr.md](CHANGELOG.fr.md) when users will notice the change. Git keeps both lines when two pull requests each add one (`.gitattributes`); after a merge, check that no heading is repeated and that no reworded or removed line came back.
4. Open the pull request against `main` and fill in the template, including the linked issue or discussion.
