# Markspot privacy policy

Français : [PRIVACY.fr.md](PRIVACY.fr.md)

Effective date: December 27, 2026.

Markspot is a Chrome extension and a local program. You use them to leave notes on web pages for your own Claude Code or Codex session. This policy covers the extension published on the Chrome Web Store and the `markspot` npm package.

## What Markspot handles

When you annotate a page, Markspot records:

- the page address and title;
- the element you marked: its selector, visible text, useful attributes, computed styles and, for these styles, the CSS declaration behind them (with its variables, its selector and the file of its style sheet, when the page lets the extension read it), its accessibility: role, accessible name, states (disabled, expanded, checked) and text contrast, with the role and the name of up to five ancestors and five direct children. What you type or choose in a field is never read as a name;
- the size of the browser window;
- if you check "Attach other screen sizes", which is off by default, the CSS values of that element that change at the widths chosen in the options. No screenshot is taken at these sizes;
- two screenshots of the visible tab: a close-up of the area and the whole screen with the area framed;
- your comment, and any drawing you add to the screenshot;
- when you reply to an answer from Claude: your reply and two new screenshots of the same kind, taken when you click "Reply", if the element is on screen. Claude's answers are kept with the note;
- on a site in development, the component name and source file path that the build tool exposes;
- if you leave "Attach to the note" checked, the page's console errors and failed requests listed in the comment box;
- if you also check "Also attach the failed responses", the responses shown there;
- if you click "Record the steps", what you do in the page until the recording stops, as described below.

When Claude resolves a note, Markspot also keeps:

- the diffs of the files Claude changed, with their path in the project, a fingerprint of each file, and the name of the project and of the computer, in the notes folder. Secrets of a known shape are masked in the diffs;
- one more screenshot of the marked element, taken when you open Markspot on the page once it is reloaded. It is covered like the others and stays in the browser's extension storage until the note is deleted or reopened.

Markspot does not record text typed in form fields in the note itself, but a screenshot shows the ordinary fields as they are on screen (a name, an email). It does not read pages you have not annotated, and it does not track your browsing.

Before it keeps a screenshot, Markspot covers what looks sensitive with solid rectangles: filled password, one-time code and payment card fields, fields named like a secret, tokens and keys of a known shape, and frames from another site. The uncovered image is never stored. Markspot cannot recognize everything, so a screenshot can still show something sensitive. The comment box, or the reply form, shows the close-up before you save, so you can cancel. Screenshots that Claude Desktop or Claude Code adds to the notes it writes are not covered.

### Console errors and failed requests

From the first time you turn annotation mode on in a page, and until you leave or reload that page, even after Esc, Markspot keeps the last 50 of these events in the page's own memory: `console.error` messages, uncaught exceptions, rejected promises, and requests that fail or get a 4xx or 5xx status. For a request, it keeps the method, the address, the status and the duration. It never reads the body or the headers of what the page sends. For an object written to the console, it keeps only its type, because it could hold them; for an error, it keeps the name, the message and the first five lines of the stack. A message that the site itself writes as text is kept as text, whatever the site put in it.

The responses of the last 5 requests with a 4xx or 5xx status also stay in the page's memory, without their text being read. To choose the ones it can show, Markspot reads their type and their announced size in the response headers, and keeps neither. It reads the text of these responses only if you check "Also attach the failed responses" in the comment box. That box is unchecked every time, on `localhost` too. Only plain text and JSON responses of 1 MB at most give an excerpt: the whole response, with its known secrets masked. The box shows each excerpt before you save, and you can remove it. Those you leave are kept with the note, on your computer, and your own session reads them with the rest of the note.

Nothing is kept before you turn annotation mode on, with one exception that you choose: "Listen from page load on localhost", in the options, is off by default. When it is on, pages of `localhost` and of this computer's own address are listened to from the start, in the tabs where you already turned annotation mode on.

These events leave the page only when you open the comment box, which lists them. You can remove each one. "Attach to the note" is checked by default on `localhost` and unchecked everywhere else; unchecked, none of them goes into the note. Values of address parameters named like a secret (`token`, `key`, `password`, `code`…) and tokens of a known shape are masked, and so are JSON values named like a secret in an excerpt. Markspot cannot recognize every secret, and a response can hold personal data such as a name or an email: read the list and the excerpts before you save.

### Recorded steps

Markspot records your steps only after you click "Record the steps" in its menu. A bar with a red dot stays on the page during the recording. It ends when you click "Stop" or press Alt+C, after 30 steps, when the tab goes to another site, or when you close the tab or the browser.

A step is a click, a field you filled in, a choice in a list, the Enter or Escape key, a form you sent, or a page that opened. Markspot keeps the kind of step, the name of the element (its label or its text), a way to find it in the page, and the address of each page. Only the first address keeps its parameters, masked as above. If a request failed after a step, that step also carries the method, the address without its parameters, and the status of the first one.

Markspot never records what you type, the option you choose in a list, or any other key. A name comes from the page, though: if the page repeats what you typed, on a "Delete Paris" button or in the path of an address, that text is in the step.

The steps stay in the browser's memory, for that tab, so that they can follow you from page to page on the same site. The comment box lists them, and you can remove each one: a removed step is in neither the note nor the test written from it. Those that remain are saved in the note. The copy in the browser is deleted when you save the note, close annotation mode, or close the tab or the browser.

## Where the data goes

- The extension keeps a note in the browser's local extension storage until the local program receives it.
- The local program, started by the browser through native messaging, writes notes as JSON and PNG files in a folder on your computer: `~/.local/share/markspot` on Linux, `~/Library/Application Support/markspot` on macOS, `%LOCALAPPDATA%\markspot` on Windows, or the folder you chose with `--data-dir`.
- Your Claude Code session reads the notes when you ask it to. What Claude Code then sends to Anthropic is governed by your Claude Code account and Anthropic's terms, not by Markspot. If you connect Claude Desktop, it can read the notes too, under the same terms. If you installed Markspot for Codex, your Codex session reads them the same way, and what Codex sends to OpenAI is governed by your Codex account and OpenAI's terms.

- If you paste a link from `markspot link` in the Setup page, the extension sends your notes and screenshots to that other computer of yours instead, at the address in the link. It accepts only HTTPS addresses and addresses of this computer, such as the entry of an SSH tunnel. You can undo it on the same page.
- If you click "Create a GitHub issue" (or "Create a Linear ticket") on a note, then "Open", Markspot opens a new tab of your browser on GitHub or Linear. The address of that tab holds the text of the ticket: your comment, the page address, and the element's selector, component, source file and styles. GitHub or Linear receives this text as soon as the tab opens, before you submit the ticket, and your browser can keep the address in its history. What they do with it is governed by their terms and your account there. In a public repository, anyone can read the ticket once you submit it. Secrets of a known shape are masked. A personal folder at the start of a path, which holds your user name, becomes `~/` in the page address, the element's data and the comment of an agent. There, after a user name with no folder behind it (`/home/jane doe is broken`), the words that follow are removed with it, up to a comma, a full stop or the end of the line. Your own comment leaves as you wrote it, apart from the masked secrets. The page's console errors and failed requests, its title, the element's text and attributes, and the thread are not included. The covered close-up goes to your clipboard only: it leaves when you paste it. The repository or team you chose is kept for each site in the browser's extension storage.

- If you link a note to a GitHub or Linear issue and turn on "Sync this site's notes with their tickets", the local program talks to GitHub or Linear for the notes of that site, under your own account:
  - when a linked note is resolved, it adds a comment to the issue with the reply and the name of the agent that wrote it. Known secrets are masked first. Your comment, your screenshots, the page address and the diffs are not sent;
  - when you open the card of a linked note, or before it adds a reply, it reads the issue: whether it is closed, and its comments. The card shows the last three. They are not written to the disk and do not reach Claude.

  This is off by default, for each site and on each computer. Anyone can read the issues of a public repository. What GitHub or Linear does with this data is governed by your account there and by their terms. For GitHub, Markspot goes through GitHub CLI (`gh`) and never reads its token. For Linear, your API key stays in the keychain of your system, and goes only to Linear.

Apart from these choices of yours, Markspot sends nothing to any other server, and it never sends anything to the developer. It has no telemetry, no analytics, no advertising and no account. Without a link to another computer, the extension makes no network requests: to open a ticket, it is your browser that opens the tab. The local program opens no network port; `markspot link`, which you start yourself, listens on that computer's own address (127.0.0.1) only.

## Sharing and sale

The developer does not collect your data, so there is nothing to sell or share. Markspot does not use your data for any purpose other than delivering your notes to your own Claude Code or Codex session, to Claude Desktop if you connect it, and to GitHub or Linear when you open a ticket there or, if you turn the sync on, in the issues you link. This data never goes to the developer.

## Keeping and deleting data

Notes stay on your computer until you delete them. You can delete them in the extension ("Delete", "Clear resolved", "Clear all") or by deleting the notes folder. `markspot uninstall` deletes the notes too, except a notes folder you chose with `--data-dir`, which another computer may share. It also removes the Linear key from the keychain, and says so if it could not. A comment added to a GitHub or Linear issue stays there: delete it on that service. Removing the extension from Chrome deletes what it kept in browser storage.

## Changes

Changes to this policy are published in this file, with a new effective date. The history is in the repository's commit log.

## Contact

Questions about this policy: open an issue at https://github.com/adryserage/Markspot/issues.
