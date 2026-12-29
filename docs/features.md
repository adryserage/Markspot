# Markspot features

Français : [features.fr.md](features.fr.md) · [Back to the README](../README.md)

This guide describes each feature, first on the page, then in Claude Code. Installation is in [Installing Markspot](installation.md).

## Setup page

The setup page opens once, when you add the extension. To open it again, right-click the Markspot icon, then "Setup". It shows what is done and what is missing: the extension, the local program, matching versions, write access to the notes folder, the link with Claude Code, a session that listens and the Alt+C shortcut. A missing step comes with the command or the sentence to copy. The page updates by itself while you install, and makes no network request unless you connect another computer. Press Alt+C on it to test the shortcut.

## On the page

### Turning annotation mode on and off

Alt+C or a click on the Markspot icon turns annotation mode on in the tab. The same shortcut turns it off. If Alt+C does nothing, set it in `chrome://extensions/shortcuts` (or `brave://extensions/shortcuts`).

Esc does one thing at a time:

- while you edit a comment in the menu, it cancels the edit;
- while you write a note, it drops the note and goes back to picking an element;
- otherwise, it turns annotation mode off and hides the pins. Alt+C brings them back.

Browser pages (`chrome://`, the extension store) cannot be annotated: the icon says so when you hover it.

### Marking an element or an area

- A click marks an element. On hover, the element is framed with its name.
- A drag draws an area, of any size.

Markspot keeps the page address, the element (selector, visible text, useful attributes, computed styles with the CSS declaration behind them, accessibility, and on a site in development with Vue, Svelte or React, the component and its source file), the screen size and two screenshots: a close-up of the area and the whole screen with the area framed. Text typed in a form field is not kept in the note, but the screenshots show the ordinary fields as they are on screen (a name, an email). In both screenshots, solid dark rectangles cover filled password, code and card fields, known tokens and keys, and frames from another site (see [Privacy and security](privacy-and-security.md)).

The accessibility part gives the element's role, its accessible name and where the name comes from (`aria-label`, `<label>`, text, `alt`), whether it is disabled, expanded or checked, and the closest ancestors and direct children that have a role. It also gives the contrast of the text with its background, both colors, and the ratio WCAG AA asks for (4.5:1, or 3:1 for large text). When an image, a gradient, a translucent background or a filter makes the ratio uncertain, the note says "not calculated" and why. For example, for a button in a menu:

```
role: button (implicit), name: none
contrast: 2.35:1 (#9aabbc on #ffffff), AA asks for 4.5:1, fails
inside: navigation "Main" > list > listitem
```

For each style, the note also gives the declaration as written (`border-radius: var(--radius-md)`), its chain of variables down to the final value (`--radius-md → var(--radius-base) → 6px`), the selector of the rule that wins, or its class with Tailwind, and the file when the style sheet names it. Claude can then change the token instead of writing `10px` in the code. Style sheets from another origin (a CDN) cannot be read: the styles they set keep their computed value alone. On a page with such a sheet, a declaration is given only when it matches what the page shows. The computed value also stands alone for the styles set under `@container` or `@scope`. This is a lead that Claude checks, and it adds 5 KB at most to a note.

### Writing the note

The "New note" box opens on the screenshot of the area. Write what is wrong. Enter or "Save note" saves it, Shift+Enter adds a line. "Cancel" drops the note.

The page cannot see what you type: the field belongs to the extension. If the page blocks that field, Markspot shows a plain one with a warning.

### Choosing a priority

Under the comment, "Priority" says what to fix first: "Blocker", "Normal" (the default) or "Polish". Claude starts with the blockers and ends with the polish. Change it later with "Edit", in the menu or in the note's card, as long as the note is not resolved.

A local program that is older than the extension does not know priorities: the note is saved without one, and the menu tells you to update Markspot. On two computers that share a notes folder, an older program reads a note with a priority, but drops the priority if it changes the comment.

### Attaching console errors and failed requests

Once annotation mode has been on in a page, Markspot keeps the last 50 console errors, uncaught exceptions, rejected promises and failed requests (no response, or a 4xx or 5xx status) of that page. It goes on after Esc, until you leave or reload the page: press Alt+C, press Esc, try the button that does nothing, then press Alt+C again and write the note.

The "New note" box shows the count, for example "2 errors, 1 failed request". Click it to unfold the list, and "Remove" to take a line out. "Attach to the note" is checked by default on `localhost` and unchecked elsewhere. What happened before you turned Markspot on is not in the list, and the box says so.

"Also attach the failed responses" is a separate choice, unchecked each time the box opens, on `localhost` too. It shows when the list has a request with a 4xx or 5xx status. Check it, and Markspot reads the responses of the last 5 such requests and shows each one whole under its request: often the server's own error message. "Remove excerpt" takes one out and leaves its request in the note. Unchecked, no response text is read. Secrets are masked first, but Markspot cannot recognize them all: read the excerpts before you save.

Some responses have no excerpt:

- any type other than plain text and JSON. HTML pages are left out: they are mostly markup, and their hidden fields can hold tokens;
- a response over 1 MB, because masking its secrets would hold the browser up for too long, or one that has not ended;
- a response to `fetch` more than 5 minutes old, or sooner when the browser does not tell Markspot that it ended;
- those of `fetch` when the site had replaced it, or a browser function needed to read a response, before you turned Markspot on;
- all of them when the site had replaced `Object.freeze` or `Object.defineProperty`, for example, before you turned Markspot on: Markspot uses these functions so that the page cannot start the reading itself;
- an `XMLHttpRequest` whose `responseType` is neither empty nor `text`.

A request keeps its method, address, status and duration, and its response if you ask for it. What the page sends and the headers are never kept. An object written to the console keeps only its type, and an error its name, message and first stack lines. Requests that the page cancels, warnings, frames, and images or scripts that do not load are not listed. When the site had replaced `fetch` before you turned Markspot on (a monitoring tool, a mock), a `no-cors` request to another site, or a request sent with `redirect: "manual"`, that gets no response is not listed either, because the browser does not tell it apart from a reply that the page may not read. On such a site, requests to the same address started in the same instant show the method `UNKNOWN`, and a request started before you turned Markspot on is not listed. Stack lines are those of the code the browser received: without a source map, they can differ from your source file.

### Attaching other screen sizes

A note describes the element at the size of your window. Check "Attach other screen sizes" in the "New note" box, and it also says what changes on the element at 375, 768 and 1440 px. The box is unchecked for each new note, and the widths can be changed in [the options](#choosing-the-screen-sizes). Claude receives this, for a note taken at 1440 px:

```
375 px: display "flex" → "none"
768 px: font-size "18px" → "16px" · width "340px" → "100%"
1440 px: no change found
```

Markspot reads the style sheets of the page: it does not resize or reload the page, and it takes no screenshot at these sizes. The values are those written in the CSS, with their variables replaced. "not set" means that no rule sets the style at that size. The skill asks Claude to open the page at each size before it resolves the note.

A size that could not be read says so, for example when the element left the page before you saved. "incomplete" means that something is missing: a style sheet from another origin (a CDN), a rule under `@container` or `@scope`, a component with its own styles (shadow DOM), a style sheet still loading or not found, a text direction that changes with the size, a variable whose value the browser refuses, or a list cut because it was too long. In all, the sizes add 5 KB at most to a note.

Some changes are not seen, and the note cannot tell: a layout made by JavaScript, a parent hidden at that size, a value in `em` or `%` whose base changes, and a page that serves other HTML to phones.

### Recording the steps of a bug

When a bug takes several actions, open the notes menu and click "Record the steps". The panels go away and a bar counts the steps. Reproduce the bug, click "Stop", then mark what is wrong as usual. Alt+C stops the recording too, for example when a dialog of the page covers the bar.

Markspot keeps clicks, fields filled in, choices in a list, Enter, Escape, forms sent and pages opened, 30 steps at most. It does not keep what you type or choose: the note says "fills “City” (value not kept)". When a request fails after a step, the step says which one.

The recording goes on when a page of the same site replaces this one. If the tab goes to another site, it stops and the Markspot icon says so. Press Alt+C there or back on your site: your steps are kept for the next note.

The "New note" box lists the steps. "Remove" takes one out, of the note and of the test. Claude and "Copy for Claude" get the list and a Playwright test that replays it, with `TODO` where you typed something and a last line to complete with what should happen. Markspot does not install Playwright: the test is for a project that uses it.

Frames, the inside of web components, hovering, dragging and scrolling are not recorded. A failed request of a page you left during the recording is not linked to its step. After the 30th step, a request that fails more than a second later is not linked.

An older local program takes the note but drops its steps: Markspot says so. Update markspot, then record the steps again.

### Drawing on the screenshot

You draw on the box's screenshot with the mouse. The tools:

- "Pen", "Arrow" and "Rectangle";
- two colors, "Red" and "Yellow";
- "Undo stroke" removes the last stroke.

The drawing is merged into the close-up that Claude receives.

### Moving the panels

The comment box and a note's card move by their top bar. A double-click on the bar puts them back in place. With the keyboard, once the bar has focus, the arrow keys move them by 10 pixels (40 with Shift).

### Pins and the note card

Each note has a numbered pin on the page, placed on the marked element. A click on the pin opens its card: the comment, the state and Claude's reply once it has resolved the note. "Close" closes it.

A note has one of these states:

- "Pending": the local program has not received it yet (trial version, or local program not started yet). It leaves on its own at the next connection;
- "Copied": you copied it to paste it somewhere else. An edit puts it back to its earlier state;
- "Open": to be fixed;
- "Resolved": the card shows "Claude's reply" with the reply, or "Resolved by you".

"Mark resolved" and "Reopen", in the card as in the menu, change the state by hand. In the card, "Edit" changes the comment and the priority of a note that is not resolved yet (Esc cancels), and "Delete" removes the note after a second click on "Confirm delete". Esc, "Edit" or 5 seconds without a click cancel the confirmation.

When Claude resolved the note, its card can also show:

- "Before" and "After": the capture of the note next to one of the same element after the fix, with a slider. Reload the page, then open Markspot on it: the capture is taken then, or when you open the card if the element was out of the window. It stays in this browser;
- "Compare on the page": puts the capture "Before" over the element as it is now, in its place and at its real size. "Slider" cuts the capture, "Transparency" fades it, and the arrow keys, Home and End move the setting. The capture follows the element when you scroll. Esc or "Close" brings the card back. The capture includes what you drew on it and the dark rectangles that hide sensitive parts. If the bar warns that the window width or the zoom has changed since the note, the page may be laid out differently and the capture may not line up. The button is off when the element is gone or hidden, or when the size of the window is not known, as in a note prepared by an agent;
- "Files changed": each file with its added and removed lines. Click a file to see its diff, cut after 200 lines;
- "Undo this change": sends a new note to the session's project that made the fix. Markspot compares the files first. If none changed since, Claude applies the reverse of the diffs; otherwise it changes nothing and the card says why. Another fix in the same file counts as a change, and so does a link or a folder in place of the file. The text of this request cannot be edited: delete the note to give up.

An older note, or a session that does not give its changes, shows only the reply.

### Checking a fix

Reload the page after a fix, then open Markspot on it: each note that Claude or Codex resolved is checked, and checked again when you open its card. The pin takes a sign and the card a word:

- "Changed" (≠): the element is there, and its styles, its text or its attributes differ from the note. The card lists each one, before and after, as the browser gives it (`rgb(…)` for a color);
- "Nothing changed" (=): the element shows the same values. This is not a failure: the fix may be about a hover, a script or another element;
- "Not found" (?): the note's selector finds no element, or several.

"Reply", next to the result, sends the note back. "Check again" reads the element once more, for a page that was not ready. No note is reopened on its own, and nothing about the check is stored or sent.

What the check does not tell:

- it compares with the note as you wrote it, even after several replies, and says that something changed, not that it is the right change;
- when the window or the zoom is not what it was, only the text, the attributes and the look of the element count: font family and weight, colors, border, shadow and opacity. Width and height are ignored. If any other style differs, such as the font size or the padding, there is no sign and no word: the window alone may explain it. At another zoom, neither does the width of a border count. Put the window back to its size, then "Check again". A color changed by an `@media` rule on the width still shows as "Changed";
- it does not check a question (`?`), a note you resolved by hand, a request to undo, a fix that was undone, a note prepared by Claude Desktop or Claude Code (it holds no style to compare with), nor a note with an unreadable message in its thread.

### Replying to Claude

In the card of a resolved note, "Reply" takes a new screenshot of the element, with the same masks as the first one, and shows it above a field. Write what is still wrong, then press Enter or "Send back to Claude" ("Send back to agent" when Codex is installed or listens): the note is open again with its whole thread (your comment, Claude's answers, your replies), and it goes to the session chosen in "Send to". If no session listens, the reply is kept and the menu says so: send the note later with "Send to Claude". "Cancel", Esc or closing the card drops the reply and its screenshot. When the element is not on screen, the reply goes without a screenshot and the card says so. A request to undo a change takes no reply: ask again from the card of the fix.

### Following a GitHub or Linear issue

In the card of a note, "Link a ticket" takes the address of an issue that already exists: `https://github.com/owner/repo/issues/42` or `https://linear.app/…/issue/ABC-123`. The note keeps this link. "Unlink" removes it, and the ticket does not change.

Nothing leaves your computer until you check "Sync this site's notes with their tickets". The choice is made for each site, on each computer. If your computers share a notes folder, a link made on one shows on the others, which follow it only after you click "Link here too". From then on:

- when a linked note is resolved, the reply is added to the ticket as a comment, once, under your account. Known secrets are masked, and the text is in a code block, so a mention or a link in it does nothing;
- the card shows whether the ticket is open or closed, and its last three comments. The ticket is read when you open the card, at most once a minute;
- Markspot never closes a ticket, and a closed ticket does not resolve the note. Both are yours to do;
- Claude gets neither the link nor the comments of the ticket. They are not messages from you.

A note resolved before you linked it, or before you turned the sync on, stays as it is: its reply is not sent. The same goes for a note resolved on a computer where you did not link it, for example when Claude works on another computer of a shared notes folder. If the network or the access fails, the note works as usual and the card says what is wrong. The reply goes the next time you open the card, or when the browser starts the local program again. If a try was cut off and you have changed account since, the card asks you to sign in with the first account again, so that the reply is not added twice.

For GitHub, Markspot uses [GitHub CLI](https://cli.github.com): install it and run `gh auth login`. For Linear, create a personal API key in Linear, then run `markspot linear login` in a terminal and paste it. The key goes to the keychain of your system (on Linux, this needs `secret-tool`). With `markspot link`, all this happens on the linked computer. GitHub Enterprise is not supported.

### Asking a question

A note, or a reply, that starts with `?` is a question: "? why does this block have a 37 px margin?". Claude is told to answer on the pin and to change no file. This is an instruction given to Claude, not a lock on your files.

### The notes menu

If the local program is not installed on this computer, the menu starts with "Install Markspot on this computer" and a button that opens the [setup page](#setup-page). Your notes stay in the browser until then, "Send to Claude" is off and "Copy for Claude" works.

The button at the top right of the page ("1 note", "3 notes") counts the notes of the page and opens the menu. The menu has two views, "This page" and "Whole site". It opens on "Whole site" when the page has no note and the site has some.

In "This page":

- a click on a note goes to its pin;
- "Edit" changes the comment and the priority, "Save" keeps them;
- "Mark resolved" or "Reopen" changes its state;
- "Delete" removes this note alone, after "Yes, delete" ("No" or Esc cancels);
- "Send to" picks the Claude Code session that receives the notes, and "Refresh" reloads the list (see below);
- "Send to Claude" sends the open notes to that session;
- "Copy", on a note, and "Copy all open notes" copy for another agent (see [Copy for Claude](#copy-for-claude));
- "Create a GitHub issue", on an open note, opens a ticket already filled in (see [below](#create-a-github-issue-or-a-linear-ticket));
- "Clear resolved notes" removes the resolved notes of the page;
- "Clear all on this page" removes every note of the page, after "Yes, clear" ("No, keep them" cancels).

"Whole site" lists every note of the same origin (open, pending and resolved), grouped by page with its title and address. It is the place to find a note left on a page whose address no longer exists, like a draft. From there:

- "Send", on a note of another page, sends that note alone;
- "Send 3 notes from the whole site" sends every open note of the site;
- "Mark resolved", "Edit" and "Delete" work as in "This page";
- the title of another page opens it in a new tab.

"Group by", in both views, sorts the notes by page, by priority or by component. The component is the source file that the page gives in development, or else the name of the component: with React 19, it is often only the name. Notes without one are under "Others". "Send this group" sends the open notes of the group, and no other. The choice lasts until you leave or reload the page.

Only the notes of the open page have pins. Notes of another site never show. A local file (`file://`) only shows its own notes.

### Design review

"Design review", at the top of the notes menu, looks in the whole page for values written by hand where a CSS variable already exists. It checks colors (text, background, borders), `font-size`, `padding`, `margin`, `gap` and `border-radius`, and compares them with the final values of the variables of `:root`:

- `=` and a solid outline: the value equals a variable, which should replace it;
- `≈` and a dashed outline: the value is close to a variable, probably by mistake. Close means 1 px at most and an eighth of the variable at most (15 px for 16 px, but not 3 px for 4 px), or 4 out of 255 at most on each channel of a color.

The list groups the same value of a CSS rule on one line, with its number of elements:

```
.cta     12 elements   color: #1d4ed8 = var(--brand-600)
.card     4 elements   padding: 15px ≈ var(--space-4) (16px)
```

A click on a line goes to its first element and opens the "New note" box, already filled. Change the text if you want, then save it: until then, there is no note. Click "Design review" again, or press Esc, to leave the mode. The result is a picture of the page at that moment: turn the mode off and on to read the page again. Nothing changes in the page, and nothing runs while the mode is off.

A value that goes through `var()` is never listed, even next to a fixed one (`padding: 15px var(--space-4)`). The name of a variable says what it is for: `--space-4` is not proposed for a `font-size`. A variable whose name says nothing is proposed only when it is equal. A variable that has another value on the element than in `:root` is not proposed there. The review ignores:

- `0`, `auto`, `inherit`, `currentColor`, `transparent`, percentages, and lengths in `em`, `vw` or `vh`;
- values that a running animation replaces;
- hidden elements, pseudo-elements (`::before`), frames and the shadow DOM of the page;
- rules under `@container` or `@scope`;
- style sheets from another origin, which cannot be read. The menu says how many there are. A variable declared only there is not known.

On a page without a color or size variable in `:root`, the menu says so and outlines nothing.

### Quick buttons

Next to the menu, buttons do the same in one click, for the open page only:

- "Send to Claude", or "Copy for Claude" when the local program is not installed;
- "Resolve all" marks every open note resolved. "Undo" reopens them for 8 seconds;
- "Export" opens the export;
- "Clear resolved";
- "Clear all", with the same confirmation as in the menu.

### Sending notes to Claude

"Send to Claude" hands the page's open notes to a Claude Code session.

The "Send to" picker lists the sessions that are listening, by project name (the session's folder). When a Codex session listens too, each choice names its agent, for example "site (Codex)", and the button reads "Send to agent" (see [With Codex](sending-notes.md#with-codex)). The choice is kept per site. With a single session, the dispatch leaves without a choice; with several and no choice yet, the page asks you to pick one. A chosen project that no longer listens stays in the list with "(not listening)": the dispatch waits for it up to 24 hours.

"Refresh" reloads the list and says how many sessions are listening. When the list says "No session is listening", start one as described in [In Claude Code](#in-claude-code).

When the same project listens on two computers (the same folder on Linux and on Windows), the list shows both with the computer name, for example "site (LAPTOP)", and the dispatch only goes to the chosen computer.

### Copy for Claude

"Copy for Claude" puts notes in the clipboard, ready to paste in Claude Code, Codex or any other tool. It works without the local program: this is what the extension offers right after you add it. The button is in the "New note" box (it also saves the note), in a note's card and in the notes menu, where "Copy all open notes" makes one numbered block.

- The text is Markdown: your comment, the page address, the selector, the visible text, the attributes, the styles and where they are written, the accessibility, the marked area, the screen size, the component with its source file when the page gives them, and the attached errors and requests. Secrets in the address are masked, and what is typed in a form field is never copied.
- When a note has a thread, its messages follow your comment, in order.
- "JSON", in the menu, copies the same notes in the export format, without the screenshots.
- A copy or an export holds the whole thread, even a very long one. If the local program cannot give the oldest messages, the copy says how many are missing.
- "Copy screenshot", in the box and in the card, copies the close-up with your drawing. The browser only allows it on an `https` page or on `localhost`.

A copied note shows "Copied". The mark stays in this browser.

### Copying a summary for a pull request

When the view has resolved notes, "Copy the summary for a PR" puts them in the clipboard in Markdown: a title per component, a line per note with its priority, your comment and Claude's answer, then the files changed.

```markdown
## Visual fixes (3 notes)

### PricingCard.tsx
- [blocker] Text hard to read: color set to var(--ink-900). Contrast 9.1:1.
- [polish] Margin too large: 37 px → var(--space-4).

### Header.tsx
- Menu cut off on mobile: overflow fixed.

Files: src/components/PricingCard.tsx, src/components/Header.tsx
```

Open notes, questions, requests to undo and undone fixes are left out. A note resolved by hand has only its comment, and a comment is cut after 90 characters. Local addresses, absolute paths and known secrets are replaced: read the text before you publish it, because a path with spaces that is not between quotes can be hidden only in part, and a secret of an unknown shape gets through.

### Create a GitHub issue or a Linear ticket

"Create a GitHub issue", in the card of an open note and on its row in the notes menu, turns the note into a ticket for someone else. It works without the local program, and without a token.

1. Write the repository as `owner/name`, or paste its address. For Linear, paste the address of a team, such as `https://linear.app/acme/team/ENG/active`. The choice is kept for the site (for a local file, for that file only), and the button then says "Create a Linear ticket" for a team.
2. Click "Open". Markspot copies the close-up, then opens a new tab with the title and the text already filled in. From the field, Enter goes to that button.
3. Paste the screenshot in the ticket, read it again and submit it yourself.

The text goes to GitHub or Linear as soon as the tab opens, before you submit. In a public repository, anyone can read the ticket afterwards.

- The ticket holds your comment, the page address, the selector, the component with its source file, the styles and where they are written. Known secrets are masked, and your personal folder in a path becomes `~/`.
- Page errors, the element's text and attributes, the page title and the thread are left out.
- An address has a maximum length. A note that is too long loses first where its styles are written, then the styles, then the end of the comment, and the ticket says it was shortened.
- If the comment changed elsewhere since you opened the note, nothing opens: Markspot shows the new one, to read first.
- Only the close-up taken with the note is copied, not the one of a later reply. For a note written by an agent, or not signed, none is copied, and none with a local program older than the extension: Markspot cannot confirm that it covered it. The browser only copies an image on an `https` page or on `localhost`; otherwise the message says that the screenshot was not copied.
- GitHub Enterprise is not supported.

### Exporting notes

Right-click the Markspot icon, then "Export notes", or use the "Export" button. An extension page gathers the notes the local program has not received yet, each with its two screenshots and its state, in a JSON file (format `markspot-export`), then downloads it. The notes that have a thread are in the file too, whatever their site, with every message but without their screenshots, which stay in the notes folder. The other notes already received are only in that folder. If the download is cancelled, the page keeps a link to try again.

### Changing the language

The interface is in English by default, and also in French. Right-click the Markspot icon, then "Options": under "Language", "Auto (browser language)" uses French when the browser is in French and English otherwise, and "English" and "Français" set the language. The choice is kept in the browser. Pages where annotation mode is on switch at once: the bar, the notes menu and the open card. A new note being written and an edit in progress keep their text. A note resolved by hand gets "Resolved by hand." or « Réglée à la main. », depending on the language at that moment.

The question that `markspot launch` asks follows the terminal language (`LC_ALL`, `LC_MESSAGES`, then `LANG`), or the system language if none is set: French when it starts with `fr`, English otherwise.

### The options page

Right-click the Markspot icon, then "Options". The language, "Listen from page load on localhost" and the screen sizes are kept in the browser. The other three options, described below, are kept in the notes folder and signed, so every computer that uses that folder with the same key follows them. They show only while the extension is connected to the local program, so the trial version does not have them.

### Listening from page load

"Listen from page load on localhost" also keeps the errors and failed requests that happen while a page loads, on `localhost`, `*.localhost`, `127.0.0.1` and `[::1]`. It is off by default. The browser only allows it in a tab where you already pressed Alt+C: it then works at each reload, until the tab goes to another site. The box says "Listed since the page loaded." when it is the case.

### Choosing the screen sizes

"Screen sizes" holds the widths that "Attach other screen sizes" uses: 375, 768 and 1440 px at first. Type one to five whole numbers from 200 to 4000, separated by commas, semicolons or spaces. A width typed twice is kept once, and the field then shows the list as it was saved. If one of the numbers is not valid, or without any number, nothing is saved, and the page says so.

### Permanent listening

With "Permanent listening", a session that runs `markspot listen` stays available for as long as it is open, and wakes up when notes are sent. The option is off by default: the session then stops listening after an hour without notes. A change applies to the sessions that already listen. `--timeout` always wins over the option. It needs the local program 0.6.1 or later on the computer that listens. On Windows, a session that is killed can leave its command listening: end it in the Task Manager.

### Choosing the automatic wake-up

"Automatic wake-up" in the options page sets what `claude` does when it starts a session. "Ask each time" asks "Should Markspot listen to this session?" (the default). "Always listen to Markspot" starts Claude with Markspot, and "Never" starts it without Markspot, both without asking. "Always" still asks when Claude starts with `--dangerously-skip-permissions`.

### Review: letting Claude send notes

Check "Claude Desktop and Claude Code can send notes" under "Review" in the options page to let Claude Desktop, or a Claude Code session with a browser tool, prepare notes on a page and send them to a Claude Code session (see [Review a site with Claude](#review-a-site-with-claude)). The option is off by default. Such a note shows "From Claude Desktop" or "From Claude Code" in its card and under its comment in the notes menu. Read each note before you send it, above all on a site that is not yours.

### The trial version

`node build.mjs --trial <folder>` builds an extension that works without the local program or Claude Code. Notes stay in the browser, and the export lets you hand them to Claude. The "Send to Claude" button is not there. When the full version replaces the trial in the same folder (`node build.mjs --out <folder>`, then "Reload" in `chrome://extensions`), the trial's notes go to the local program. Do not remove the trial extension: its notes would go with it.

## In Claude Code

### Fixing notes

Say "fix my annotations". The `markspot` skill takes the blockers first, then the normal notes, then the polish, and reads the notes of a same component together. For each open note:

1. it reads the note, its element and its two screenshots;
2. it finds the source file in the repository;
3. it fixes what the comment, or your last reply, asks for, and only that;
4. it checks the result in the browser (the `chrome-devtools` MCP server);
5. it resolves the note with a short reply, which you read in the card.

A note it cannot fix stays open, with the reason.

### Receiving dispatches

A session receives "Send to Claude" dispatches in two ways, described in [Sending notes to Claude](sending-notes.md):

- listen mode: say "listen to my annotations". Claude runs `markspot listen` as a background command, which uses no tokens while it waits;
- automatic wake-up: after `markspot install`, start `claude` as usual and answer `y` (no answer within 5 s means no) to "Should Markspot listen to this session?", or run `markspot claude`. To skip the question, see [Choosing the automatic wake-up](#choosing-the-automatic-wake-up). The session shows in "Send to" on its own and wakes up at each dispatch (Claude Code channels, research preview). A dispatch that Claude does not open within 2 minutes goes back in the queue.

### MCP tools

The `markspot` MCP server gives Claude five tools, and three more when "Claude Desktop and Claude Code can send notes" is checked (see [Review a site with Claude](#review-a-site-with-claude)):

- `markspot_list_annotations`: the notes, with their number, state, priority, the site's origin, the component and the comment. It can keep one priority only. The comment of a note you did not write (Claude Desktop or Claude Code, or a note without a valid signature) is only in `markspot_get_annotation`, with a warning;
- `markspot_get_annotation`: one full note, with its author, its whole thread, the page, the element, the attached errors and failed requests, with the excerpts of responses you left, the recorded steps with their Playwright test, and its screenshots, those of your last reply if there is one (a note from Claude Desktop or Claude Code can have none);
- `markspot_resolve_annotation`: resolves a note with a reply, which joins the thread, and, when files changed, their diffs (`changes`). In each round the first reply wins, even when two sessions reply at the same time;
- `markspot_clear_annotations`: deletes resolved notes, open notes or all of them;
- `markspot_wait_for_annotations`: waits for a new note written by you, for a client that cannot run a background command. Codex listens with it.

The list gives the component's name, one word that comes from the page, for Claude to check. The other page data (address, title, text, attributes) arrives in a separate block, and the attached errors and requests in another: Claude treats it as data written by the site and follows no instruction found in it.

## Review a site with Claude

With "Claude Desktop and Claude Code can send notes" checked, you can ask Claude Desktop, or a Claude Code session with a browser tool, to review a site and send its notes to a Claude Code session that listens. The setup is in [Sending notes to Claude](sending-notes.md#review-a-site-with-claude).

The one that reviews gets three tools:

- `markspot_list_sessions`: the sessions that listen for a page, the same list as "Send to", with the ones that act without asking: those refuse the notes of Claude Desktop and Claude Code. Claude asks you which one gets the notes;
- `markspot_create_annotation`: one note on an element, with a CSS selector, the element's text, a comment and, when it has them, PNG screenshots. Creating a note sends nothing;
- `markspot_send`: sends the open notes you chose, all from one page, to the session you chose, with the same signed dispatch as "Send to Claude".

Claude shows you the prepared notes as a numbered list and sends only the numbers you confirm. Read each note before you confirm the numbers to send, above all on a site that is not yours: a page can hide text written to steer an AI. After the session resolves them, Claude reads the replies, checks the page again and offers another pass.

The tools show up within a few seconds after you check the option and disappear when you uncheck it. If Claude does not update its list, restart it. A call made while the option is off is refused.

### Prompts to copy

Replace the address and the name of the session ("site"). Read each note before you send it, above all on a site that is not yours.

Accessibility:

```text
Review https://staging.example.com for accessibility: contrast, alternative texts, form labels,
heading order, keyboard focus. Prepare one Markspot note per problem, with the measured value
and the change you suggest. Show me the numbered list, then send the ones I pick to my session "site".
```

Mobile:

```text
Review https://staging.example.com on mobile, at 390 px wide: content that overflows, text too small,
buttons too close or under 44 px, menus that hide the page. Prepare one Markspot note per problem.
Show me the numbered list, then send the ones I pick to my session "site".
```

Texts:

```text
Review the texts of https://staging.example.com: typos, unclear buttons, missing information, words that
change from one page to another. Prepare one Markspot note per problem, with the text you suggest.
Show me the numbered list, then send the ones I pick to my session "site".
```

## Commands

After `npm install -g markspot`, the `markspot` command is on your `PATH`. `install` also writes a launcher: `~/.config/markspot/bin/markspot` on Linux, `~/Library/Application Support/markspot-key/bin/markspot` on macOS and `%LOCALAPPDATA%\markspot-key\bin\markspot.bat` on Windows. From a clone of the repository, `node dist/cli.js` does the same.

- `markspot install`: installs the local program for Chrome and Brave, the `claude` shell function, the MCP server in Claude Code, the skill and the key that signs dispatches. Options: `--agent` for [Codex](installation.md#with-codex), `--browser`, `--chrome-profile`, `--cdp`, `--data-dir`, `--key-file` to reuse the key of the other computer, `--no-shell` and `--shell` (see the [install options](installation.md#install-options)). Run it again after each update: it redoes only the steps that changed;
- `markspot key`: prints this computer's dispatch key, to copy once to the other one. Keep it secret;
- `markspot doctor`: checks each install step, write access to the notes folder and, with `--cdp`, the round trip between the extension and the local program;
- `markspot uninstall`: undoes each step, then deletes the notes and Markspot's folders (a notes folder chosen with `--data-dir` stays);
- `markspot listen [--name <project>] [--url <prefix>] [--timeout <seconds>]`: waits for a dispatch. Exit code 0 when notes arrive, 2 after the timeout (one hour by default, no limit with [Permanent listening](#permanent-listening)), 4 when T3 Code already delivers the notes to this session;
- `markspot link [--port <n>] [--url <https address>]`: takes the notes of a browser on another computer. Prints the link to paste in the Setup page;
- `markspot linear login` and `markspot linear logout`: keep your Linear API key in the keychain of your system, or remove it (see [Following a GitHub or Linear issue](#following-a-github-or-linear-issue));
- `markspot launch [claude options]`: what the `claude` function added by `install` runs (the question, then claude with or without Markspot);
- `markspot claude [claude options]`: starts Claude Code with the Markspot channel, in the "ask before each command" permission mode unless you choose another one;
- `markspot mcp` and `markspot host`: started by Claude Code or Codex and by the browser, never by hand.

## Two computers

The Setup page has a "Claude Code on another computer" part: paste the link printed by `markspot link` there, and your notes go to that computer. The steps are in [Using Markspot with another computer](other-computers.md#claude-code-on-another-computer).

With a shared folder instead: to annotate on Windows and let Claude Code fix the notes from Linux (or the other way round), both computers use the same notes folder on a network share: install with `--data-dir <path of the share>` on the computer that does not hold the folder. The details are in [Two machines, one notes folder](other-computers.md#two-machines-one-notes-folder).
