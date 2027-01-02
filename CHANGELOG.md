# Changelog

Français : [CHANGELOG.fr.md](CHANGELOG.fr.md)

## Unreleased

### Changed

- The local program uses about a quarter less processor time to watch a notes folder with long threads. ([#236](https://github.com/adryserage/Markspot/issues/236))

### Fixed

- A page whose address is longer than 2,000 characters could not send its notes, nor show the sessions that listen. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Clearing a site with more than 500 notes was refused. ([#236](https://github.com/adryserage/Markspot/issues/236))
- A dispatch to a folder with a name longer than 80 characters could wait forever, when the name was cut on a space. ([#236](https://github.com/adryserage/Markspot/issues/236))
- On a computer whose clock is more than an hour late, a dispatch could disappear while a session was handling it. ([#236](https://github.com/adryserage/Markspot/issues/236))
- The reply of a note that was already resolved reaches Claude marked as a record, not instructions, when it tries to resolve it again. ([#236](https://github.com/adryserage/Markspot/issues/236))
- A long text could be cut in the middle of an emoji in the lists, the dispatches, the styles and the tickets. ([#236](https://github.com/adryserage/Markspot/issues/236))
- The local program repeated the same warning about an unreadable message every 5 seconds. It now says it once. ([#236](https://github.com/adryserage/Markspot/issues/236))
- The list of notes and the dispatches gave Claude an earlier answer without saying that it is a record, not instructions. ([#238](https://github.com/adryserage/Markspot/issues/238))

## 0.9.1 (2027-01-01)

After the update, run `markspot install`: an older local program takes a note with steps but drops them. Markspot now warns you when that happens.

### Changed

- Known secrets are masked faster: a failed response of 1 MB takes under a second instead of several. ([#202](https://github.com/adryserage/Markspot/issues/202))
- The local program uses about half the processor time to watch the notes folder. ([#207](https://github.com/adryserage/Markspot/issues/207))

### Fixed

- "Send to Claude" could lose its notes when the shared folder was cut off for a moment just as a session took them. The session now reads them again about a minute later. ([#228](https://github.com/adryserage/Markspot/issues/228))
- `markspot listen` stopped with an error when the notes folder went away for a moment. It now waits for the folder to come back. ([#228](https://github.com/adryserage/Markspot/issues/228))
- The reply of a resolved note now reaches Claude marked as a record, not instructions: on a shared folder, someone else can write that text. ([#228](https://github.com/adryserage/Markspot/issues/228))
- When a screenshot expired before you saved the note, the message was in English even in French. It now tells you to copy your comment first. ([#228](https://github.com/adryserage/Markspot/issues/228))
- `claude "fix the button"`, in a session that listens to Markspot, did not start: Claude Code took the sentence for a channel. Same for `markspot claude "…"`. ([#221](https://github.com/adryserage/Markspot/issues/221))
- `claude logs`, `claude rm`, `claude agents` and other recent subcommands asked whether Markspot should listen, and opened a session if you said yes. ([#221](https://github.com/adryserage/Markspot/issues/221))
- One line with a Windows line ending in `.bashrc` or `.zshrc` broke the `claude` function that `markspot install` adds. Run `markspot install` again to repair it. ([#221](https://github.com/adryserage/Markspot/issues/221))
- A note on an element such as `<o:p>`, in a page made with Word, lost its element: the pin did not follow it, and Claude got a selector it could not use. ([#221](https://github.com/adryserage/Markspot/issues/221))
- One note that could not be read in the notes folder (a file in place of a folder, a note made by another account) hid all the others and, on Linux, could stop the local program. It is now skipped. ([#219](https://github.com/adryserage/Markspot/issues/219))
- A file with a huge number for a name in the notes folder kept new notes from being created. ([#219](https://github.com/adryserage/Markspot/issues/219))
- "Copy for Claude", while the local program was away, could take every pin off the open page. The pins now stay. ([#211](https://github.com/adryserage/Markspot/issues/211))
- After a cut of more than a minute, or when the list of notes was slow to come, the open page kept the pin of a removed note and did not show a note resolved meanwhile. It now updates by itself. ([#208](https://github.com/adryserage/Markspot/issues/208))
- A note removed while the connection to the local program or to another computer was cut kept its pin on the open pages. ([#207](https://github.com/adryserage/Markspot/issues/207))
- An address with a very long run of slashes could freeze the page and the extension. ([#207](https://github.com/adryserage/Markspot/issues/207))
- "Copy the summary for a PR" could freeze the page for several seconds on a note with a very long run of spaces or backticks. ([#202](https://github.com/adryserage/Markspot/issues/202))
- A local program slow to start, on a busy computer, stayed marked as absent. Markspot now asks again while the connection is open. ([#202](https://github.com/adryserage/Markspot/issues/202))
- A reply saved while the extension was waking up could wait 3 seconds for nothing, and changing computer during a sync could show an empty list of notes. ([#202](https://github.com/adryserage/Markspot/issues/202))
- A note resolved just after you saved it, or fixed again just after your reply, could stay open on the page until the next connection. ([#199](https://github.com/adryserage/Markspot/issues/199))
- When a page heard of a fix only after it had loaded, the pin did not say whether the fix shows on the page. ([#199](https://github.com/adryserage/Markspot/issues/199))
- In T3 Code, when its relay already delivers the notes to the conversation, `markspot listen` says so and exits with code 4 instead of listening a second time, and Claude is told not to start it again. ([#200](https://github.com/adryserage/Markspot/issues/200))
- A note you sent could come back a second time, or make the wait fail, if the delay after which a waiting session leaves the page expired while the note was being taken or read. ([#190](https://github.com/adryserage/Markspot/issues/190))
- A token split between two links around a filled `<textarea>` is masked on both sides. In a ticket, `/home/<name>` or `/Users/<name>` in the comment of an agent becomes `~/`. A long text written without spaces, in Chinese or Japanese for example, keeps its beginning instead of a lone "…". ([#175](https://github.com/adryserage/Markspot/issues/175))
- The pins of the notes now follow their element when the page moves without a scroll or a resize of the window: a panel opens, an image loads, an element leaves. ([#183](https://github.com/adryserage/Markspot/issues/183))

## 0.9.0 (2027-01-01)

After the update, run `markspot install`: an older local program takes a note with steps but drops them.

### Added

- "Record the steps", in the notes menu, records what leads to a bug: clicks, fields filled in, choices, Enter, Escape, forms sent and pages opened, 30 steps at most, across the pages of the same site. What you type or choose is never kept. The "New note" box lists the steps, and you can remove each one. Claude and "Copy for Claude" get the list and a Playwright test to complete. ([#148](https://github.com/adryserage/Markspot/issues/148))
- Link a note to a GitHub or Linear issue from its card. If you turn the sync on for the site, the reply is added to the issue once when the note is resolved, and the card shows whether the issue is closed and its last comments. Off by default. GitHub goes through `gh`; for Linear, run `markspot linear login`. ([#149](https://github.com/adryserage/Markspot/issues/149))
- "Design review", in the notes menu, outlines the elements of the page whose color, text size, padding, margin, gap or corner radius is hard-coded although a variable of `:root` has the same value, or a close one. The results are grouped by CSS rule, and a click opens a filled note for you to read before you save it. Nothing changes in the page. ([#147](https://github.com/adryserage/Markspot/issues/147))
- A note can carry the last 5 failed responses, often the server's own error message: check "Also attach the failed responses" in the comment box. It is unchecked by default everywhere, and no response text is read without it. Each excerpt shows before you save, whole and with known secrets masked, and can be removed. Plain text and JSON only, up to 1 MB each. ([#141](https://github.com/adryserage/Markspot/issues/141))

### Changed

- No more limit on the length of a comment, a reply or a message, for you and for Claude: they stopped at 4,000 characters, sometimes without a word. A very long note reaches Claude in several parts, and a long thread shows whole in its card. Update Markspot on every computer that shares your notes folder: an older one does not show a note with a comment over 4,000 characters. ([#181](https://github.com/adryserage/Markspot/issues/181))

### Fixed

- "Copy the summary for a PR" and the failed responses mask more secrets: a cookie, the password of `curl -u`, a password told in a sentence, in an XML tag or in a PHP dump, a card number, an IBAN, a variable such as `STRIPE_KEY`. The summary also hides the machine of `ssh root@server`, a home folder with a space and a path stuck to an option, and no longer hides `config.local` or `self.internal`. A secret of an unknown shape still gets through: read the text before you share it. ([#177](https://github.com/adryserage/Markspot/issues/177))

## 0.8.0 (2027-01-01)

After the update, run `markspot install`.

### Added

- A note can have a priority: "Blocker", "Normal" (the default) or "Polish", in the "New note" box or later with "Edit". Claude fixes the blockers first. ([#143](https://github.com/adryserage/Markspot/issues/143))
- "Group by" in the notes menu sorts the notes by page, priority or component, and "Send this group" sends only the open notes of a group. ([#143](https://github.com/adryserage/Markspot/issues/143))
- "Copy the summary for a PR" copies the resolved notes in Markdown, by component, without local addresses, absolute paths or known secrets. ([#143](https://github.com/adryserage/Markspot/issues/143))
- `markspot_list_annotations` gives the priority and the component of each note, and can keep one priority. ([#143](https://github.com/adryserage/Markspot/issues/143))
- "Create a GitHub issue", in an open note's card and in the menu, opens a new tab with the issue already filled in: your comment, the page address, the element, its component and its styles. You read it there and submit it yourself. The covered close-up goes to the clipboard, ready to paste. Linear works too: paste the address of a team. The choice is kept for each site. The text goes to GitHub or Linear as soon as the tab opens, and the form says so. No new permission, no token. ([#145](https://github.com/adryserage/Markspot/issues/145))
- Once the page is reloaded, Markspot checks each note that Claude or Codex resolved: the pin and the card say "Changed", "Nothing changed" or "Not found". The card lists the differences, next to "Reply", and "Check again" reads the element once more. No note is reopened on its own. ([#144](https://github.com/adryserage/Markspot/issues/144))
- "Compare on the page", in the card of a resolved note, puts the capture "Before" over the element at its real size, with a slider or an adjustable transparency. ([#142](https://github.com/adryserage/Markspot/issues/142))
- "Attach other screen sizes", in the "New note" box, off by default: the note says which declared styles of the element change at 375, 768 and 1440 px, or at the widths you choose in the options. Claude is asked to check each size before it resolves the note. The page is neither resized nor reloaded, and no screenshot is added: the style sheets are read. A size that could not be read, or not entirely, is reported. ([#140](https://github.com/adryserage/Markspot/issues/140))
- A note gives the element's accessibility: its role, its accessible name and where the name comes from, its states, the contrast of its text with the ratio WCAG AA asks for, and the closest elements around it that have a role. When the ratio is not certain (image, gradient, translucent background), the note says so instead of giving a number. ([#139](https://github.com/adryserage/Markspot/issues/139))

### Fixed

- Local files (`file://`) no longer share one "Send to" choice: each page keeps its own. Choose the session again once for these pages. ([#145](https://github.com/adryserage/Markspot/issues/145))
- A note no longer keeps the text of an editable area, nor what is chosen in a list made by the page, in the element's visible text. A half of a token cut between two elements is masked too. ([#139](https://github.com/adryserage/Markspot/issues/139))

## 0.6.1 (2027-01-01)

After the update, run `markspot install`.

### Added

- Codex CLI works with Markspot: `markspot install --agent codex`, or `--agent claude,codex` for both. Tell Codex "listen to my Markspot annotations", then choose "site (Codex)" in "Send to". Without `--agent`, nothing changes. ([#71](https://github.com/adryserage/Markspot/issues/71))
- The options have their own page: right-click the Markspot icon, then "Options". The language, the automatic wake-up and "Claude Desktop can send notes" moved there from the right-click menu, which keeps "Setup" and "Export notes". ([#113](https://github.com/adryserage/Markspot/issues/113))
- New option "Permanent listening": a session that listens stays available for as long as it is open, instead of stopping after an hour without notes. Off by default. ([#113](https://github.com/adryserage/Markspot/issues/113))
- A note can carry the page's console errors and failed requests since you turned Markspot on. The comment box counts and lists them, lets you remove each one, and attaches them by default on `localhost` only. Headers and bodies are never kept, and secrets in addresses are masked. ([#68](https://github.com/adryserage/Markspot/issues/68))
- New option "Listen from page load on localhost", off by default: it also catches what fails while the page loads, once you pressed Alt+C in the tab. ([#68](https://github.com/adryserage/Markspot/issues/68))
- The card of a note Claude resolved shows the element before and after the fix, with a slider, and the files changed with their diff. The capture "after" is taken when you open Markspot on the page once it is reloaded. ([#67](https://github.com/adryserage/Markspot/issues/67))
- "Undo this change", in that card, asks the session that made the fix to undo it. If a file changed since, nothing is undone and the card says why. ([#67](https://github.com/adryserage/Markspot/issues/67))
- Review: a Claude Code session with a browser tool can review a site and send its notes to another session, with the same rules as Claude Desktop. Its notes show "From Claude Code". The option, now under "Review", is called "Claude Desktop and Claude Code can send notes": if you had turned it on, it stays on. Read each note before you send it, above all on a site that is not yours. The feature guide has three prompts to copy. ([#70](https://github.com/adryserage/Markspot/issues/70))
- One prompt pasted in Claude Code installs Markspot, and one click in the browser is left. The README has it. ([#65](https://github.com/adryserage/Markspot/issues/65))
- A Claude Code plugin brings the MCP server, the skill and the `/markspot:install` command. ([#65](https://github.com/adryserage/Markspot/issues/65))
- `markspot install` opens the Chrome Web Store page of the extension and says when the extension connects. `--no-open` keeps the "to do" line. ([#65](https://github.com/adryserage/Markspot/issues/65))
- A note says where each style is written: the CSS declaration, its `var()` chain down to the final value, the selector or the Tailwind class, and the file when the page gives it. Claude changes the token instead of writing a fixed value. Style sheets from another origin cannot be read: the note then keeps the computed value alone. ([#69](https://github.com/adryserage/Markspot/issues/69), [#127](https://github.com/adryserage/Markspot/issues/127))
- Reply on the pin. In the card of a resolved note, "Reply" takes a new screenshot and "Send back to Claude" opens the note again with its whole thread, which Claude reads before fixing. The thread is in the card, the copies and the JSON export. ([#66](https://github.com/adryserage/Markspot/issues/66))
- A note or a reply that starts with `?` is a question: Claude is told to answer on the pin and to change no file. ([#66](https://github.com/adryserage/Markspot/issues/66))

### Changed

- Markspot has a [website](https://adryserage.github.io/Markspot/), in English and in French, with every guide. ([#137](https://github.com/adryserage/Markspot/issues/137))
- The README is shorter, starts with what Markspot does and shows its features in short animations. The details moved to guides in `docs/`, in English and in French: installation and troubleshooting, sending notes, another computer, privacy and security. ([#99](https://github.com/adryserage/Markspot/issues/99))
- English is the default language of the documentation, and each document has a French version next to it, named `.fr.md`: the privacy policy, the security policy, the contribution guide and the design notes now have both. ([#105](https://github.com/adryserage/Markspot/issues/105))
- The local program is a third of its former size, and the extension's code is almost half smaller. ([#115](https://github.com/adryserage/Markspot/issues/115), [#130](https://github.com/adryserage/Markspot/issues/130))

### Fixed

- Without the local program, the first Alt+C no longer waits 3 seconds, during which clicks went to the page. ([#103](https://github.com/adryserage/Markspot/issues/103))
- The setup page no longer reports the step "extension in the browser" as missing when the notes go to another computer through `markspot link`. ([#102](https://github.com/adryserage/Markspot/issues/102))
- The texts for Claude, the help of `markspot listen` and the block added to the shell startup files no longer mix French into English. Run `markspot install` after the update: `markspot doctor` reports the `claude` function as missing until then. ([#106](https://github.com/adryserage/Markspot/issues/106))
- One damaged note no longer hides all the others or stops the local program. ([#115](https://github.com/adryserage/Markspot/issues/115))
- A token or a password in an address inside another address is masked even when that address is badly written. ([#115](https://github.com/adryserage/Markspot/issues/115))
- The value of an address parameter named `pin` or `credential`, or placed after a `;`, is masked in the page address too, even when its name is encoded (`%63ode`) or when it holds an encoded `&`. ([#68](https://github.com/adryserage/Markspot/issues/68))
- A page with unusual text can no longer freeze Markspot for several seconds while it looks for secrets, and a note with large screenshots reaches the local program faster. ([#115](https://github.com/adryserage/Markspot/issues/115))
- `markspot install` registers the local program with a browser started for the first time while it waits for the extension. ([#119](https://github.com/adryserage/Markspot/issues/119))
- Run again after the extension was removed, `markspot install` shows the store address. ([#119](https://github.com/adryserage/Markspot/issues/119))
- `markspot doctor` no longer stops on a damaged `host-status.json`. ([#119](https://github.com/adryserage/Markspot/issues/119))

## 0.6.0 (2026-12-24)

After the update, run `markspot install`, restart your Claude Code sessions, and choose "Automatic wake-up" and "Claude Desktop can send notes" again: both went back to their default.

### Added

- The notes menu has two views, "This page" and "Whole site". "Whole site" lists every note of the same origin, grouped by page. A note left on a page whose address no longer exists can be sent, resolved, edited or deleted from any other page of the site. The menu now opens on a page without notes. ([#78](https://github.com/adryserage/Markspot/issues/78))
- "Copy for Claude" works without the local program. It copies a note, or every open note, as Markdown to paste in Claude Code or any other agent. The menu also copies them as JSON, and "Copy screenshot" copies the close-up. A copied note shows "Copied". When the local program is missing, "Send to Claude" is off and the menu says why. ([#63](https://github.com/adryserage/Markspot/issues/63))
- A setup page opens when you add the extension. It shows each step (local program, versions, notes folder, Claude Code, listening session, Alt+C shortcut), gives the command to copy for a missing one and updates by itself. Right-click the toolbar icon, then "Setup", to open it again. Node 20 is now enough to run Markspot. ([#64](https://github.com/adryserage/Markspot/issues/64))
- The extension is now called "Markspot: annotate web pages for your coding agent" in the Chrome Web Store. The browser still shows "Markspot". Once three of your notes are resolved by Claude, the note you open shows a "Rate Markspot" link, one time only. ([#62](https://github.com/adryserage/Markspot/issues/62))
- Claude Code can run on another computer without a shared folder. `markspot link` prints a link that works once, for 10 minutes. Paste it in the Setup page: your notes go there, through an SSH tunnel or your own HTTPS address. ([#50](https://github.com/adryserage/Markspot/issues/50))

### Fixed

- The help bar at the top of the page ("Note 1 saved. Click elsewhere to add another.") went under the notes menu buttons in a window under about 1600 px wide in English and 1800 px in French. It now moves to the left, then wraps, to stay clear of the buttons. ([#40](https://github.com/adryserage/Markspot/issues/40))

- On a page that catches typing for itself, like an open conversation in T3 Code, the text of a note went into the page instead of the note. While a new note or an edit is open, Markspot now tells the page that a dialog is open (`role="dialog"` and `aria-modal="true"`). ([#58](https://github.com/adryserage/Markspot/issues/58))

- Claude Code can restart itself right after it starts and drop the option that turns on the Markspot channel. The session still showed in "Send to", but the notes never reached it. Markspot now sees that the option is gone and no longer shows that session as listening. Tell it "listen to my annotations" to receive notes again. Windows does not have this check yet.

- The highlight stayed on the last element, or covered a whole container like `<main>`, when the pointer moved to an empty part of the page. It now disappears there, and when the pointer leaves the page or moves onto the notes menu or a pin. A click on an empty part no longer opens a note: drag to mark an area. ([#41](https://github.com/adryserage/Markspot/issues/41))

- `markspot install` follows `CLAUDE_CONFIG_DIR`: the skill goes to the same Claude Code profile as the MCP server, and the Setup page checks that profile. ([#89](https://github.com/adryserage/Markspot/issues/89))

### Security

- Each note is now signed as a whole, screenshots included, with the key that stays outside the notes folder. Before, anyone who could write to a shared notes folder could add a note in your name, or change the author, the address or a screenshot of a note you had sent. Claude is now told that the author of an unsigned note is unknown, and must ask you before acting. The page shows "From an unknown author (note not signed)". This also applies to notes written before this version. A session that waits with `markspot_wait_for_annotations` only gets new notes that you wrote. If you share the notes folder, update every computer and check that they have the same key (`markspot key`). ([#82](https://github.com/adryserage/Markspot/issues/82))
- "Automatic wake-up" and "Claude Desktop can send notes" are signed too, so a file changed in the folder cannot turn them on. After the update, both go back to their default ("Ask each time" and off): choose them again. ([#82](https://github.com/adryserage/Markspot/issues/82))
- The message that wakes a session no longer contains the comment of a Claude Desktop note, which can repeat text a website wrote to steer an AI. Claude reads it with `markspot_get_annotation`, next to its warning. ([#83](https://github.com/adryserage/Markspot/issues/83))
- With `--dangerously-skip-permissions`, `claude` no longer listens to Markspot without asking, even when "Automatic wake-up" is on "Always". "Send to" shows that such a session acts without asking, and it only takes the notes you wrote. ([#83](https://github.com/adryserage/Markspot/issues/83))
- Both screenshots now cover what looks sensitive with solid rectangles: filled password, one-time code and payment card fields, fields named like a secret, tokens and keys of a known shape, and frames from another site. Claude gets the list of the rectangles. ([#22](https://github.com/adryserage/Markspot/issues/22))
- Secrets of a known shape are masked in the page address, title, text and attributes of a note, and so are the tokens of one-time links (`/reset/…`). ([#22](https://github.com/adryserage/Markspot/issues/22))
- Two projects whose folders have the same name are now two choices in "Send to", told apart by their parent folder, and the send goes only to the one you picked. Before, they were one choice and the notes went to the session started first. ([#84](https://github.com/adryserage/Markspot/issues/84))
- An address filter (`markspot listen --url`, and `url` in the MCP tools, deletion included) now stops at the end of the site or folder name: `https://site.test` no longer accepts `https://site.test.other.example` or another port, and `/app` no longer accepts `/application`. ([#84](https://github.com/adryserage/Markspot/issues/84))
- The two launchers that the browser, the shell and Claude Code sessions run are no longer in the notes folder, which can be shared over the network. Anyone who could write to that share could change them. Run `markspot install` after the update to move them, then restart your Claude Code sessions. If you share the notes folder, do it on every computer. ([#81](https://github.com/adryserage/Markspot/issues/81))
- You now type a comment in a frame that belongs to the extension. The page cannot see any key, paste or text, not even with a capturing listener on `window`. On a page that forbids scripts in frames (`Content-Security-Policy: sandbox`), Markspot goes back to a plain field and warns that the page can see what you type. The field grows with the text. ([#39](https://github.com/adryserage/Markspot/issues/39))
- "Send to Claude" wrote the page address as is in the notes folder, including any token in it. Sensitive parameters are now masked there too, as they already were in the note. A user name and password in an address are removed.
- Attributes of the marked element whose name announces a secret (`data-csrf-token`, `data-api-key`) are masked in the note.
- The extension now checks that a page only reads and changes the notes of its own site, and only captures while its tab is visible.
- On Windows, `markspot install`, `uninstall` and `doctor` no longer look for system commands in the current folder.

## 0.5.0 (2026-11-18)

### Added

- Claude Desktop can review a site and send its notes to one of your Claude Code sessions. Turn on "Claude Desktop can send notes" in the right-click menu of the toolbar icon (off by default), then add the Markspot MCP server to Claude Desktop. Claude Desktop gets three tools: `markspot_list_sessions`, `markspot_create_annotation` and `markspot_send`. It asks which session gets the notes, shows the prepared notes as a numbered list, sends only the numbers you confirm, then reads the replies and checks the page again. The option is saved in the notes folder, in `features.json`.
- A note from Claude Desktop shows "From Claude Desktop" in its card and in the notes menu, and Claude Code reads it as a suggestion from Claude Desktop. Such a note can have no screenshot. Every computer that shares the notes folder needs Markspot 0.5.0 or later to read these notes.

### Fixed

- Right after Chrome woke the extension up, "Send to Claude" could answer "Not sent: no open note received by the local program" and the page could show fewer pins, because the extension had not reloaded its notes from the local program yet. It now waits for that reload, up to 3 seconds.
- `markspot install` kept the MCP server registered in Claude Code with an old path, for example after a move from a git clone to the npm package. Deleting the clone then broke Claude Code ("Couldn't reconnect to markspot"). `install` now compares the registered Node and `cli.js` with the current ones and registers the server again when they differ, and `markspot doctor` shows the step as missing.

## 0.4.0 (2026-11-17)

### Added

- An "Automatic wake-up" submenu in the right-click menu of the toolbar icon, with "Ask each time", "Always" and "Never". It sets whether `claude` asks "Should Markspot listen to this session?", starts with Markspot or starts without it. The choice is saved in the notes folder, so two computers that share that folder follow the same choice. The submenu shows only while the extension is connected to the local program. ([#29](https://github.com/adryserage/Markspot/pull/29))
- The extension is on the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). The "to do" line of `markspot install` links to it, and still gives the package's extension folder for betas. ([#31](https://github.com/adryserage/Markspot/pull/31))
- An animated demo at the top of both READMEs. ([#31](https://github.com/adryserage/Markspot/pull/31))
- For maintainers, scripts that make the Chrome Web Store screenshots and the demo video, in English and French. ([#30](https://github.com/adryserage/Markspot/pull/30))

### Changed

- The READMEs install the extension from the Chrome Web Store, which keeps it up to date, and explain how to replace a copy loaded with "Load unpacked". ([#31](https://github.com/adryserage/Markspot/pull/31))

### Fixed

- When Node comes from mise, the launchers used the exact Node version and stayed on it after mise updated Node. They now use the folder of Node's major version, which mise keeps up to date. After a new major version of Node, run `markspot install` again. ([#32](https://github.com/adryserage/Markspot/pull/32))

## 0.3.0 (2026-11-16)

### Changed

- The extension takes the id it has on the Chrome Web Store. The old extension can no longer talk to the local program, so reload it once: run `markspot install`, remove the old extension in `chrome://extensions`, then load `$(npm root -g)/markspot/extension` with "Load unpacked". Your notes stay in place. ([#27](https://github.com/adryserage/Markspot/pull/27))
- `markspot uninstall` also deletes the notes, the consumed dispatches and Markspot's folders. A notes folder chosen with `--data-dir` stays, since another computer may use it. Do not use `uninstall` to update. ([#26](https://github.com/adryserage/Markspot/pull/26))

### Added

- Icons in the toolbar and in `chrome://extensions`. ([#26](https://github.com/adryserage/Markspot/pull/26))
- A privacy policy, [PRIVACY.md](PRIVACY.md). ([#26](https://github.com/adryserage/Markspot/pull/26))
- A README section on updating a computer. ([#28](https://github.com/adryserage/Markspot/pull/28))

## 0.2.0 (2026-11-14)

### Changed

- The question that `claude` asks at startup now answers no by default: "Should Markspot listen to this session? [y/N] (no in 5 s)". Type `y` (or `o`) for Markspot to listen to the session. Enter, any other key or 5 seconds without an answer starts Claude without Markspot. ([#25](https://github.com/adryserage/Markspot/pull/25))

## 0.1.0 (2026-11-13)

First public release.

### Added

- Annotation mode in Chrome and Brave. Press Alt+C, click an element or drag over an area, write a comment and draw on the screenshot (arrow, rectangle, pen).
- Each note keeps the page address, the element (selector, visible text, attributes, computed styles) and two screenshots. On Vue, Svelte and React development builds, it also keeps the component and its source file. ([#15](https://github.com/adryserage/Markspot/pull/15))
- A notes menu on the page to go to a note, edit or delete it, mark it resolved or reopen it, export the notes to JSON and clear them. Quick buttons next to it do the same in one click. ([#6](https://github.com/adryserage/Markspot/pull/6), [#20](https://github.com/adryserage/Markspot/pull/20))
- The comment box and the note card move by their top bar. ([#5](https://github.com/adryserage/Markspot/pull/5))
- A local MCP server and a skill. Say "fix my annotations" and Claude reads, fixes and resolves the notes, and its reply shows on the page.
- "Send to Claude" sends the open notes to the session picked in "Send to". When a project listens on two computers, the list shows the computer name. ([#8](https://github.com/adryserage/Markspot/pull/8), [#9](https://github.com/adryserage/Markspot/pull/9), [#13](https://github.com/adryserage/Markspot/pull/13))
- Listen mode. "listen to my annotations" makes the session wait with `markspot listen`, which uses no tokens while it waits. ([#7](https://github.com/adryserage/Markspot/pull/7), [#18](https://github.com/adryserage/Markspot/pull/18))
- Automatic wake-up. A session started with `claude` after `markspot install`, or with `markspot claude`, wakes up on "Send to Claude" through Claude Code channels, a research preview. ([#10](https://github.com/adryserage/Markspot/pull/10), [#17](https://github.com/adryserage/Markspot/pull/17))
- Two computers can share one notes folder (`--data-dir`). Dispatches are signed with a key kept outside that folder (`markspot key`, `--key-file`). ([#7](https://github.com/adryserage/Markspot/pull/7), [#16](https://github.com/adryserage/Markspot/pull/16))
- English and French, chosen in the right-click menu of the toolbar icon. ([#21](https://github.com/adryserage/Markspot/pull/21))
- `markspot install`, `doctor` and `uninstall` for Chrome and Brave. Tested on Linux and Windows, not yet on macOS. ([#12](https://github.com/adryserage/Markspot/pull/12), [#17](https://github.com/adryserage/Markspot/pull/17))
- A feature guide in English and French. ([#11](https://github.com/adryserage/Markspot/pull/11), [#24](https://github.com/adryserage/Markspot/pull/24))
