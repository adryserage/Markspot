# Markspot

[![npm version](https://img.shields.io/npm/v/markspot)](https://www.npmjs.com/package/markspot) [![License: Apache 2.0](https://img.shields.io/npm/l/markspot)](https://github.com/adryserage/Markspot/blob/main/LICENSE)

Click what is wrong on a web page and write a note. Claude Code, or Codex, finds the source file, fixes it and answers on the page.

[![Mark a button, write a note, then Claude answers on the page](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/demo.gif)](https://www.youtube.com/watch?v=Qc0xEFUuMCg)

[Watch the demo (45 s)](https://www.youtube.com/watch?v=Qc0xEFUuMCg) · [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie) · [Website and guides](https://adryserage.github.io/Markspot/) · [Français](README.fr.md)

## Why Markspot

Describing a visual problem in a terminal takes longer than pointing at it. With Markspot, you point:

- Claude sees what you see. Each note carries the element (selector, text, styles), a close-up and the whole screen. On a Vue, Svelte or React site in development, it also carries the component, and its source file when the page gives it.
- The answer comes back on the page. The pin turns to "Resolved" and shows what Claude changed.
- Your notes stay with you. They are files on your computer. No account, no telemetry. Passwords, card fields and known tokens are covered in the screenshots the extension takes.

| What sets it apart | How it works |
| --- | --- |
| Review by an AI | Claude Desktop, or Claude Code with a browser tool, prepares the notes and a Claude Code session fixes those you confirm. Read each note before you send it, above all on a site that is not yours. |
| Two computers, one notes folder | Notes and dispatches are signed with a key that only your computers have. |
| Drawing on the screenshot | An arrow, a rectangle or a free line shows what words do not. |
| No open network port | In the normal install, nothing listens on the network. Only `markspot link`, which you start yourself, opens a port, on `127.0.0.1`. |

## Install

You need Node 20 or later, Claude Code or Codex, and Chrome or Brave.

Paste this in Claude Code. It installs everything, and one click is left for you: "Add to Chrome".

```text
Install Markspot on this computer: run `npm install -g markspot && markspot install`, then `markspot doctor`.
Fix each step that fails, without sudo and without turning off any Claude Code permission.
Then tell me what is left for me to do in the browser.
```

Or install the Claude Code plugin, then run `/markspot:install`:

```
/plugin marketplace add adryserage/Markspot
/plugin install markspot@markspot
```

Or do it yourself in a terminal:

```sh
npm install -g markspot
markspot install
```

With Codex CLI, name the agents you use: `markspot install --agent codex`, or `--agent claude,codex` for both. See [With Codex](docs/installation.md#with-codex).

Then:

1. `install` opens the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie): click "Add to Chrome". Brave uses the same page.
2. Open a new terminal, so that your shell picks up what `install` added.
3. Open a web page and press Alt+C.
4. Run `markspot doctor` to check every step.

Markspot is tested on Linux and Windows. The install on macOS has not been tried on a real machine yet.

To try it first, add only the extension: "Copy for Claude" copies a note as text, to paste in Claude Code or any other agent.

To update, run the two terminal commands again. Do not run `markspot uninstall` to update: it deletes your notes. Options, details and [troubleshooting](docs/installation.md#troubleshooting) are in the [installation guide](docs/installation.md).

## Use

1. Press Alt+C, or click the Markspot icon.
2. Click an element, or drag over an area.
3. Write what is wrong, draw on the screenshot if it helps, and press Enter.
4. In Claude Code or Codex, say "fix my annotations".

Claude reads each note, fixes the source, checks the result in the browser (with the `chrome-devtools` MCP server) and answers in the pin.

Every button is described in the [feature guide](docs/features.md).

## Features

### Every note of the site in one place

The menu at the top right lists the notes of the page and of the whole site. Send them together, and follow the answers from there.

![Two notes from two pages of a site, sent together and resolved by Claude](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/whole-site.gif)

### Send notes without leaving the page

"Send to Claude" hands your open notes to a Claude Code session that is listening:

- say "listen to my annotations" to a session. It uses no tokens while it waits;
- or answer `y` when `claude` starts and asks "Should Markspot listen to this session?". The session then wakes up on its own. This uses Claude Code channels, a research preview.

In Codex, say "listen to my Markspot annotations". "Send to" then names the agent of each session, for example "site (Codex)". See [Sending notes to Claude](docs/sending-notes.md).

### Copy for Claude, with nothing to install

The extension works alone: copy a note as text and paste it in Claude Code or any other agent.

![A note copied from the page and pasted in a coding agent](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/copy.gif)

### Sensitive parts are covered

Filled password and card fields, known tokens and frames from another site are covered before the extension keeps the screenshot. Screenshots that Claude Desktop or Claude Code adds to its own notes are not covered.

![A payment form: the password, the card number and the token are covered in the screenshot](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/masks.gif)

### A setup page that checks each step

It opens when you add the extension, gives the command that is missing and updates by itself.

![The setup page turns green as the local program is installed and a session starts to listen](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/setup.gif)

### Review: let Claude review a site

![Notes prepared by Claude Desktop on a page, the numbers to send confirmed, then the pins resolved](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/review.gif)

Turn on "Claude Desktop and Claude Code can send notes" (right-click the Markspot icon, then "Options"; off by default). Then ask [Claude Desktop](docs/sending-notes.md#from-claude-desktop), or a [Claude Code session with a browser tool](docs/sending-notes.md#from-claude-code):

```text
Analyze this website and send it to one of my sessions.
```

Claude shows its notes as a numbered list and sends only the numbers you confirm. Read each note before you send it, above all on a site that is not yours: a page can hide text written to steer an AI.

[Three prompts to copy](docs/features.md#prompts-to-copy): accessibility, mobile and texts.

### Claude Code on another computer

When Claude Code runs on a server, run `markspot link` there and paste the link in the extension's setup page. Your notes go through your own SSH tunnel. See [Using Markspot with another computer](docs/other-computers.md).

![The link of another computer pasted in the setup page, then connected](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/link.gif)

## Commands

| Command | What it does |
| --- | --- |
| `markspot install` | Installs or updates the local program, the MCP server and the skill |
| `markspot doctor` | Checks every step |
| `markspot listen` | Waits for notes sent with "Send to Claude" |
| `markspot claude` | Starts Claude Code with Markspot listening |
| `markspot link` | Takes the notes of a browser on another computer |
| `markspot uninstall` | Undoes the install and deletes your notes |

The options are in the [feature guide](docs/features.md#commands).

## How it works

- A Chrome extension (Manifest V3) marks the page and takes the screenshots.
- A local program, `markspot host`, started by the browser through native messaging, writes the notes as JSON and PNG files on your computer. It opens no network port.
- An MCP server, `markspot mcp`, started by Claude Code or Codex, reads the notes and resolves them.

## Privacy and security

Notes reach the model only when your own Claude Code or Codex session reads them, or Claude Desktop if you connected it, or when you paste them somewhere yourself. GitHub or Linear receives the text of a note only when you open a ticket with it. Markspot sends nothing to its developer. The extension makes no network request, unless you connect it to another computer of yours. The local program makes none either, unless you turn on the [sync with GitHub or Linear issues](docs/features.md#following-a-github-or-linear-issue) for a site.

The covering of screenshots does not catch everything: a secret with no known shape stays visible. Look at the preview before you save.

Read [what is kept and what is not protected](docs/privacy-and-security.md), the [privacy policy](PRIVACY.md) and the [security policy](SECURITY.md), which says how to report a vulnerability in private.

## Documentation

- [Installation, updates and troubleshooting](docs/installation.md)
- [Feature guide](docs/features.md)
- [Sending notes to Claude, automatic wake-up and review](docs/sending-notes.md)
- [Using Markspot with another computer](docs/other-computers.md)
- [Privacy and security](docs/privacy-and-security.md)
- [Changelog](CHANGELOG.md)

## Contributing

Report bugs in [Issues](https://github.com/adryserage/Markspot/issues). Ask questions and share ideas in [Discussions](https://github.com/adryserage/Markspot/discussions). Only collaborators can open pull requests, so start there. [CONTRIBUTING.md](CONTRIBUTING.md) explains why, and how to build from a clone.

## Author

Markspot is created and maintained by [Adryan Serage](https://adryanserage.ca/en/).

## License

Apache 2.0. See the LICENSE and NOTICE files (the Atkinson Hyperlegible fonts are under the SIL OFL 1.1 license).

Markspot is an independent tool. It is not affiliated with, endorsed by or sponsored by Anthropic or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC. "Codex" is a product of OpenAI.
