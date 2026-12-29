# Sending notes to Claude

Français : [sending-notes.fr.md](sending-notes.fr.md) · [Back to the README](../README.md)

You can always say "fix my annotations" in a Claude Code session. This page explains how a session gets your notes when you click "Send to Claude", and how Claude Desktop or Claude Code can review a site and send its own notes.

On the page, the "Send to Claude" button sends the open notes to a Claude Code session. The "Send to" picker lists the sessions that are listening, by project name (the name of the session's folder). Two folders with the same name are two choices, shown with their parent folder. The choice is kept per site, and "Refresh" reloads the list. A dispatch waits up to 24 hours for the chosen session to listen.

A Claude Code session listens in one of two ways. Codex has [its own](#with-codex).

## Listen mode (default)

Tell the session "listen to my annotations". Claude runs `markspot listen --name <project>` as a background command, which uses no tokens while it waits and exits when notes arrive. Claude fixes them, then starts listening again. Say it again in each new session. In T3 Code, when its relay already delivers the notes to the conversation, there is nothing to start: the command says so and exits (code 4).

If Claude waits with the `markspot_wait_for_annotations` tool instead of the command, the session also shows in "Send to" while it waits and for 10 minutes after.

## With Codex

After [`markspot install --agent codex`](installation.md#with-codex), tell a Codex session "listen to my Markspot annotations". Codex waits with the `markspot_wait_for_annotations` tool, fixes the notes you send to that session and waits again, until you say "stop listening". It leaves your other open notes alone until you say "fix my annotations". It does not use `markspot listen`: Codex's sandbox does not let a command write in the notes folder. An empty wait ends after 10 minutes at most and costs one short turn, so stop the session when you no longer need it.

- When a Codex session listens, "Send to" names the agent of each session: "site (Claude Code)", "site (Codex)". A dispatch goes only to the agent you chose, even when both listen in the same folder.
- With Codex installed or listening, the button reads "Send to agent". A note that Codex fixed shows "Codex's reply".
- Every computer that shares the notes folder needs Markspot 0.6.1 or later to send notes to Codex.

"Send to" also shows "acts without asking" for a Codex session, and such a session only takes the notes you wrote yourself. Markspot shows it when Codex was started with `--yolo`, `--approve-for-me`, `--sandbox danger-full-access` or `--ask-for-approval never`, when its `config.toml` says the same, and with `codex exec`, which has nobody to ask. It also shows it for a value of these settings that it does not know, such as a permission profile of your own. When Markspot cannot tell, it says "acts without asking":

- always on Windows, where it cannot read the options of Codex;
- when Codex runs its sessions in a shared background server. Start `codex --no-daemon` to avoid it.

Markspot does not see permissions that you change during the session.

## Automatic wake-up (research preview)

When you start `claude` in a terminal after `install`, Markspot asks by default:

```text
Should Markspot listen to this session? [y/N] (no in 5 s)
```

`y` (or `o`) starts Claude with Markspot. Enter, any other key or no answer for 5 seconds starts Claude without it, and Ctrl+C starts nothing. The question is in French when your terminal locale starts with `fr`, in English otherwise.

To skip the question, right-click the Markspot toolbar icon, open "Options" and set "Automatic wake-up". "Ask each time" keeps the question. "Always listen to Markspot" starts Claude with Markspot and "Never" starts it without Markspot, both without asking. The choice is saved in the notes folder and signed with the key, so two computers that share the folder and the key follow the same choice. The option shows only while the extension is connected to the local program.

- When a session already listens to this project (same folder) on this computer, the new session starts without Markspot and without the question, whatever the choice.
- With `--dangerously-skip-permissions` (or `--permission-mode bypassPermissions`), "Always" still asks, and the question says that a note can make the session run commands. "Send to" shows such a session as "acts without asking", and it only takes the notes you wrote yourself, never those of Claude Desktop or Claude Code. Markspot reads these options on the command line: it does not see a mode chosen in Claude Code's settings or during the session. On Windows, it only sees them when `claude` was started through Markspot (the shell function or `markspot claude`).
- `claude -p`, `claude mcp …`, `claude --version` and scripts are left alone.
- Your options reach `claude` unchanged, your permission mode included.
- To start Claude without this function, run `command claude` (sh, bash, zsh), or install with `--no-shell`.

You can also start Claude Code with `markspot claude` instead of `claude`. The options that follow go to `claude`. Because the session wakes up without you, `markspot claude` starts it with `--permission-mode default` (Claude asks before each command), unless you choose a mode yourself with `--permission-mode` or `--dangerously-skip-permissions`.

Either way, the session shows in "Send to" on its own, even when idle, and wakes up when you send notes. It does not need `markspot listen`.

This uses Claude Code channels, which are a research preview. For a server that is not an Anthropic-approved plugin, Claude Code opens channels only with the `--dangerously-load-development-channels server:markspot` flag, which Markspot adds for you:

- at startup, Claude Code shows a warning and asks you to confirm "I am using this for local development";
- the flag is meant for development, so its form can change from one Claude Code version to the next;
- the regular `--channels` flag only accepts Anthropic-approved plugins, and the [Markspot plugin](installation.md#with-claude-code) is not one, so listen mode stays the default;
- channels need an interactive session (not `claude -p`) and a claude.ai login or a Console key. In a Team or Enterprise organization, an admin has to turn channels on;
- `DO_NOT_TRACK` and `DISABLE_TELEMETRY` must be unset, in your shell and in the `env` block of `~/.claude/settings.json`. Either one turns off Claude Code's feature flags, channels included, and the session then starts with "Channels are not currently available". Some plugins suggest `DO_NOT_TRACK=1` to stop their own telemetry, so check there first if notes never arrive.

The message pushed into the session holds only the number, id and comment of each note (the comment only for the notes you wrote yourself). For a note with a thread, the last three messages take the place of the comment; the whole thread is in `markspot_get_annotation`. Claude reads the page data and the screenshots with `markspot_get_annotation`, as in listen mode.

Claude Code does not confirm that it received the message, so the dispatch stays pending until Claude opens one of its notes. If nothing happens for 2 minutes (warning declined, channels turned off by an admin, `DO_NOT_TRACK` set), the dispatch goes back in the queue and the session leaves "Send to" until its next tool call. Tell the session "listen to my annotations", and `markspot listen` picks up the dispatch.

## Review a site with Claude

Claude Desktop, or a Claude Code session with a browser tool, can review a site for you and hand its notes to one of your Claude Code sessions. For example, tell it "analyze this website and send it to one of my sessions". This option is off by default. The [feature guide](features.md#prompts-to-copy) has three prompts to copy.

### From Claude Desktop

1. Add the Markspot MCP server to Claude Desktop. After `markspot install`, `claude mcp get markspot` prints the two paths to use: `Command` is Node and `Args` starts with Markspot's `cli.js`. With the [plugin](installation.md#with-claude-code), it prints `markspot` instead: take the path of Node from `node -p process.execPath`, and `cli.js` from `markspot/dist/` in the folder that `npm root -g` prints. In Claude Desktop, open Settings, then Developer, then "Edit Config", and add this to `claude_desktop_config.json` with your own paths (on Windows, double each backslash):

   ```json
   {
     "mcpServers": {
       "markspot": {
         "command": "C:\\Program Files\\nodejs\\node.exe",
         "args": ["C:\\Users\\you\\AppData\\Roaming\\npm\\node_modules\\markspot\\dist\\cli.js", "mcp"]
       }
     }
   }
   ```

   Then restart Claude Desktop.
2. Turn the option on: right-click the Markspot toolbar icon, open "Options" and check "Claude Desktop and Claude Code can send notes". The option is saved in the notes folder and shows only while the extension is connected to the local program. Claude Desktop gets three more tools within a few seconds. If they do not appear, restart Claude Desktop.
3. Start a Claude Code session that listens, in [listen mode](#listen-mode-default) or with [automatic wake-up](#automatic-wake-up-research-preview).

### From Claude Code

The Markspot MCP server is already there after `markspot install`.

1. Turn on the same option, "Claude Desktop and Claude Code can send notes".
2. Give the session that reviews a browser tool, such as the `chrome-devtools` MCP server.
3. Start another Claude Code session that listens, in the project of the site. It is the one that fixes the notes.

### What Claude does

Claude works in the same order in both:

1. It lists the sessions that listen for the page (the same list as "Send to") and asks you which one gets the notes.
2. It opens the site with its browser tool, analyzes it and prepares one note per problem, with a CSS selector, the element's text and, when it can, screenshots.
3. It shows you the prepared notes as a numbered list. You say which numbers to send: all of them, some of them or none.
4. It sends only those notes. The session wakes up, fixes them and resolves each note with a reply.
5. It reads the replies, checks the page again and offers you another pass.

On the page, such a note shows "From Claude Desktop" or "From Claude Code" in its card and in the notes menu. The session that gets it reads it as a suggestion and never as an order: it fixes only the page's own source and asks you before anything else. A website can hide text written for an AI, and Claude can copy it into a note. Read each note before you confirm the numbers to send, above all on a site that is not yours, and send to a session that asks before running commands: Markspot refuses to send these notes to one started with `--dangerously-skip-permissions`. Such a note can have no screenshot. Every computer that shares the notes folder needs Markspot 0.5.0 or later to read these notes.

While the option is on, any program on this computer that starts the Markspot MCP server can create notes and wake a listening session. This is the same access that the dispatch key already gives to any program running under your account. Nothing listens on the network, and the extension asks for no new permission. Turn the option off when you do not use it.
