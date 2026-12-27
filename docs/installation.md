# Installing Markspot

Français : [installation.fr.md](installation.fr.md) · [Back to the README](../README.md)

## Requirements

- Node 20 or later.
- Claude Code or Codex.
- Chrome or Brave.

Markspot is tested on Linux and Windows. The install on macOS has not been tried on a real machine yet.

## Install

```sh
npm install -g markspot
markspot install
```

A browser only adds an extension after your click. `install` therefore ends by opening the page of Markspot on the Chrome Web Store, waits up to a minute for the extension, then prints "Extension connected". If the page does not open, or the minute runs out, it ends with a "to do" line instead:

1. Click "Add to Chrome" on the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). Brave installs it from the same page. If another browser opened, go to that address in Chrome or Brave.
2. Open a new terminal, so that your shell picks up the `claude` function that `install` added.
3. Open a web page and press Alt+C. The extension connects to the local program.
4. Run `markspot doctor` to check every step.

You can also start with the extension: its setup page opens when you add it, shows each missing step with the command to copy, and updates by itself. To open it again, right-click the Markspot icon, then "Setup".

If Alt+C does nothing, set the shortcut in `chrome://extensions/shortcuts`.

### With Claude Code

Claude Code can do all of this: paste the prompt from the [README](../README.md#install), or install the plugin.

```
/plugin marketplace add adryserage/Markspot
/plugin install markspot@markspot
```

Then run `/markspot:install`. The plugin brings the MCP server, the skill and that command. It still needs the local program, which `/markspot:install` installs, and it runs `markspot` from your `PATH`.

With the plugin on for your user, `markspot install` does not add a second copy: it registers the MCP server with the same command as the plugin, so that Claude Code starts only one, and removes its own link to the skill. After you add, turn off or remove the plugin, run `markspot install` again.

### With Codex

```sh
markspot install --agent codex          # Codex only
markspot install --agent claude,codex   # both
```

`--agent` gives the full list, like `--browser`. An agent that you leave out is removed: `--agent codex` after a plain `markspot install` takes away what Markspot had put in Claude Code. Without `--agent`, `install` keeps the last list, and the first install is for Claude Code.

For Codex, `install` does two things:

- it adds the server `markspot` at the end of Codex's `config.toml`, with `tool_timeout_sec = 660`, because Codex stops a tool after 60 seconds by default and the wait for notes lasts up to 10 minutes. The rest of the file does not change. If you already have a server named `markspot`, `install` stops and leaves it;
- it links `~/.agents/skills/markspot` to the package's skill, the same one as for Claude Code. If you already have something else under that name, `install` stops and leaves it.

`install` notes what it added in `agents.json`, next to the dispatch key and outside the notes folder. `doctor` checks these steps, and `uninstall` takes back these two changes only. If you added a setting of your own to the table of `markspot` in `config.toml`, the removal stops and leaves the file: move your setting away, then run it again. If a removal fails, `install`, `uninstall` and `doctor` say so until it is done, and the next `uninstall` tries only what is left.

With `CODEX_HOME` set in the terminal, the first `install` uses that folder. The next `install`, `doctor` and `uninstall` go back to it, even without the variable. To move to another folder, run `install` with the new `CODEX_HOME`: the server leaves the old one. If you change `XDG_DATA_HOME` or `XDG_CONFIG_HOME`, run `install` again. Start a new Codex session after the install.

There is no shell function, automatic wake-up or plugin for Codex. The way to listen is in [With Codex](sending-notes.md#with-codex).

## Install options

- `--agent claude`, `--agent codex` or `--agent claude,codex` (see [With Codex](#with-codex)).
- `--browser chrome`, `--browser brave`, `--browser chrome,brave` or `--browser all` (the default).
- `--chrome-profile <folder>` for a Chrome started with `--user-data-dir`.
- `--cdp http://127.0.0.1:9222` for a Chrome started with a debugging port. `install` loads the extension there, and `doctor` checks the round trip between the extension and the local program.
- `--data-dir <absolute path>` keeps the notes in another folder, for example a network share. By default, notes are JSON and PNG files in `~/.local/share/markspot` on Linux, `~/Library/Application Support/markspot` on macOS and `%LOCALAPPDATA%\markspot` on Windows.
- `--key-file <file>` uses the dispatch key of your other computer.
- `--no-shell` leaves your shell startup files alone. `--shell` adds the `claude` function again after an earlier `--no-shell`.
- `--no-open` does not open the store page and does not wait: the "to do" line shows instead. `install` does the same when the `CI` variable is set, and on a Linux without a screen. This option is not saved.

`install` saves the other options in `config.json`, and the next `install`, `doctor` or `uninstall` reuses them.

## What install does

`install` runs these steps in order. Steps 7 to 9 are those of Claude Code; [Codex](#with-codex) has its own:

1. Settings. It writes `config.json` with the options you passed.
2. Dispatch key. It creates the key that signs "Send to Claude" dispatches (see [Two machines, one notes folder](other-computers.md#two-machines-one-notes-folder)). An existing key is kept, unless you pass `--key-file`.
3. Host launcher. A small script starts the local program with the full path of Node, because a browser started from a menu does not always have your shell's `PATH`. When Node comes from mise, the path is the folder of its major version (`…/mise/installs/node/26/`), which mise keeps up to date. After a new major version of Node, run `install` again.
4. Markspot command. A second launcher, `markspot`, that Claude Code sessions use to run `markspot listen`.
5. Host manifest for each browser. On Linux and macOS it is a file in the browser's `NativeMessagingHosts` folder, and a browser that is not installed is skipped. A browser started for the first time while `install` waits for your click gets its file then. With `--no-open`, or if you start it after that, run `install` again. On Windows it is a registry key that Chrome and Brave share.
6. Extension. With `--cdp`, `install` loads the extension in that Chrome. Otherwise this step waits for your click, after all the others, and it counts as done once the extension has connected to the local program.
7. Shell. A `claude` function goes into your shell startup files (`~/.zshrc`, `~/.bashrc`, `~/.bash_profile` on macOS, and the PowerShell profiles on Windows), between a `# >>> markspot >>>` line and a `# <<< markspot <<<` line. Each Claude Code session you start with `claude` can then listen to Markspot (see [Automatic wake-up](sending-notes.md#automatic-wake-up-research-preview)). Fish and cmd.exe are not supported.
8. MCP server. It runs `claude mcp add --scope user markspot`. When the registered server points to another Node or another `cli.js` (an old clone, for example), it removes it and adds it again. With the [plugin](#with-claude-code), the server runs `markspot mcp`.
9. Skill. It links `~/.claude/skills/markspot` to the skill in the package, unless the plugin already brings it. With `CLAUDE_CONFIG_DIR` set in the terminal, the MCP server and the skill go to that Claude Code profile; run `install` from each profile that needs them. `uninstall` undoes one profile at a time: the one set in the terminal, or else the last one installed.
10. Cleanup. It removes the launchers that versions up to 0.5.0 kept in the notes folder.

You can run `install` again, and it skips the steps that are already done. `markspot doctor` checks each step, checks that the notes folder is writable and shows when the extension last connected. `markspot uninstall` undoes every step, then deletes the notes and Markspot's folders. A notes folder chosen with `--data-dir` stays, since another computer may use it, and a configuration folder that holds files Markspot did not create stays too.

## Updating

```sh
npm install -g markspot
markspot install
```

`install` redoes only the steps that changed. The Chrome Web Store updates the extension on its own. Do not run `markspot uninstall` to update, because it also deletes your notes.

If you loaded the extension with "Load unpacked" before it was on the Chrome Web Store, remove that copy in `chrome://extensions`, then add Markspot from the store. The notes the local program has received stay in place. A note that still shows "Pending" is only in the browser, and removing the extension deletes it: check that no note shows "Pending" before you remove the extension.

A beta (`npm install -g markspot@next`) can need a newer extension than the one on the store. The package includes it: in `chrome://extensions`, turn on developer mode, click "Load unpacked" and choose `$(npm root -g)/markspot/extension`.

### After an update to 0.6.0 or later

Coming from 0.5.0 or earlier, run `markspot install`, restart your Claude Code sessions, then choose "Automatic wake-up" and "Claude Desktop and Claude Code can send notes" again: both went back to their default. If you share the notes folder, update every computer.

## Uninstalling

```sh
markspot uninstall
```

This also deletes your notes, except in a folder chosen with `--data-dir`. To keep them, first copy the `local` folder of the notes folder somewhere else (`markspot doctor` shows the notes folder). "Export notes" does not replace this copy: it only holds the notes the local program has not received yet. Then remove the extension in `chrome://extensions` and run `npm uninstall -g markspot`. If you installed the plugin, remove it too: `/plugin uninstall markspot@markspot`.

## Troubleshooting

Start with the setup page (right-click the Markspot icon, then "Setup") and `markspot doctor`. Both show the install step that is missing. The setup page also checks the shortcut and the listening session.

| What you see | What to do |
| --- | --- |
| Alt+C does nothing | Set the shortcut in `chrome://extensions/shortcuts` (`brave://extensions/shortcuts` in Brave). Browser pages and the extension store cannot be annotated: the icon says so when you hover it. |
| You removed the extension and want it back | Add it again from the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). `install` does not open the page once the extension has connected; it prints the address. |
| A note stays "Pending" | The local program has not received it. Run `markspot install`. With a link to another computer, check that the tunnel is open and that `markspot link` still runs. |
| It stopped working after a Node update | Run `markspot install` again: the launchers keep the path of Node. |
| "Local program too old" on the setup page | The program is older than the extension. Update it with `npm install -g markspot@latest`, then run `markspot install`. |
| "Notes folder not writable" | Most often a network share that is not mounted, or a full disk. `markspot doctor` shows the folder. |
| "No session is listening" | Say "listen to my annotations" in a Claude Code session, then click "Refresh". |
| `claude` does not ask the Markspot question | Open a new terminal. Fish and cmd.exe are not supported: use `markspot claude`. If you installed with `--no-shell`, run `markspot install --shell`. The question is also skipped when a session already listens to this project, or when "Automatic wake-up" is on "Always" or "Never". |
| A session started with Markspot gets no notes | Check that `DO_NOT_TRACK` and `DISABLE_TELEMETRY` are not set ([details](sending-notes.md#automatic-wake-up-research-preview)), or say "listen to my annotations". |
| Claude Code does not know Markspot in one of your profiles | Run `markspot install` in a terminal where `CLAUDE_CONFIG_DIR` points to that profile. |
| Claude says the author of a note is unknown | The note is not signed with this computer's key: it was written before 0.6.0, comes from a computer with another key, or was added or changed in the notes folder by someone else. Read it before you let Claude act ([details](other-computers.md#two-machines-one-notes-folder)). |

Still stuck? Open an [issue](https://github.com/adryserage/Markspot/issues/new) with your system, your browser, the Markspot version and what `markspot doctor` prints. Remove anything private from it first.
