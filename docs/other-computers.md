# Using Markspot with another computer

Français : [other-computers.fr.md](other-computers.fr.md) · [Back to the README](../README.md)

Your browser and Claude Code can run on two computers. There are two ways:

- a link, the simplest: nothing to share, but it has to be made again when you restart the browser;
- a shared notes folder, which stays in place, for two computers on the same network.

## Claude Code on another computer

When Claude Code runs on another computer, a server you reach with SSH for example, a link brings your notes there without a shared folder. Markspot must be installed there too, with version 0.6.0 or later.

1. On the computer with Claude Code, run `markspot link`, or ask the session for a Markspot link. It prints an address like `http://127.0.0.1:8737/#…`.
2. On the computer with the browser, open the tunnel, and leave it open: `ssh -N -L 8737:127.0.0.1:8737 <user>@<server>`.
3. Right-click the Markspot icon, then "Setup". Paste the link under "Claude Code on another computer".

From then on, new notes, and the notes that were waiting in the browser, go to that computer. "Go back to this computer" undoes it. While the link is cut, notes wait in the browser: they never go back to this computer on their own.

- The link works once and for 10 minutes. The browser then gets a secret that stays in memory: after you quit the browser or stop `markspot link`, run the command again and paste the new link.
- `markspot link` takes the place of `markspot host`, the program that the browser starts. It listens on `127.0.0.1` only, so the network cannot reach it without your tunnel. It answers only the Markspot extension. It stops when the link is not used, and after 12 hours without a browser. A Claude Code session limits how long its background commands run: for a link that lasts all day, run `markspot link` in your own terminal.
- `--port <n>` changes the port. `--url https://notes.example.com` prints that address instead, when you put an HTTPS proxy of your own in front. Configure it to accept 64 MB requests (`client_max_body_size` in nginx), or notes with large screenshots stay "Pending". The extension refuses any address that is neither HTTPS nor this computer.

## Two machines, one notes folder

To annotate on one computer and let Claude Code fix the notes from another, both read the same notes folder over the network. Share only that folder, for example a Samba share `markspot-notes` whose path is `~/.local/share/markspot`. On the computer that does not hold the folder, install with `--data-dir` and an absolute path to the share, for example on Windows:

```sh
markspot install --data-dir \\server\markspot-notes
```

The launchers and the host manifest stay on each computer, outside the notes folder, next to the key. Up to version 0.5.0 the launchers were in the `bin` folder of the notes folder: anyone who could write to the share could change a program this computer runs. Run `markspot install` after the update to move them, then restart your Claude Code sessions. Only the notes, the dispatches, the listening sessions (project name, folder path, computer name) and the three options kept in the notes folder go through the share.

Both computers sign their "Send to Claude" dispatches with the same key. A session only accepts dispatches that are signed, less than 25 hours old and never seen before, so a file dropped or copied on the share cannot wake it up. A dispatch also holds the comment and the thread of each note as they were when you sent it: if a message is changed or removed before the session takes it, the note does not go out.

The key also signs each note, with its screenshots, and the options "Automatic wake-up" and "Claude Desktop and Claude Code can send notes". When a note is not signed, or was changed in the folder, Claude is told that its author is unknown and that it must ask you before acting. That is also the case of the notes written before version 0.6.0, and of the notes of a computer that has another key. An option that is not signed is ignored.

Each message of a note's thread is a file of its own, signed the same way, so both computers read the same thread. A computer with an older version still reads, resolves and reopens the note without touching the thread, but it does not see it: to read a thread and continue it, both need version 0.6.1 or later. An answer resolved by an older version joins the thread without a signature. A session that acts without asking then refuses the note. It also refuses a note with a thread sent from an older version, which does not say what the thread was.

`install` creates the key on the first computer. Copy it once to the second:

1. On the first computer, `markspot key` prints the key. Save it to a file, on a USB stick for example.
2. On the second, run `markspot install --key-file <that file>`, then delete the file.

The key is kept outside the notes folder: `~/.config/markspot/dispatch.key` on Linux, `~/Library/Application Support/markspot-key/dispatch.key` on macOS and `%LOCALAPPDATA%\markspot-key\dispatch.key` on Windows. Share only the notes folder, never your whole home folder. The key would go through the share too, and anyone who can write to it could forge a dispatch.
