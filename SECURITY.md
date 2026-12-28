# Security policy

Français : [SECURITY.fr.md](SECURITY.fr.md)

## Report a vulnerability

Use the [private report form](https://github.com/adryserage/Markspot/security/advisories/new). Only the maintainer sees it. Do not open a public issue for a vulnerability.

Say which version and system you use, what an attacker can do, and the steps to reproduce it. Leave out real notes, screenshots and keys.

## Supported versions

Only the latest version, on [npm](https://www.npmjs.com/package/markspot) and on the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie), gets security fixes.

## Trust model

- One person, one system account, one notes folder. Markspot has no user accounts and does not separate several people who use the same folder.
- Sharing the notes folder means sharing the notes, their screenshots and the sessions that listen (project name, folder path, computer name). Share it only between your own computers.
- The dispatch key wakes your Claude Code and Codex sessions and signs your notes. Anyone who has it can write in your name. It stays outside the notes folder, and any program that runs under your account can read it.
- Someone who can write to the notes folder without the key cannot wake a session or pass a note off as yours. They can still read or delete notes, bring back an older signed file, remove messages from a thread, and change the "resolved" state, which is not signed, or the current reply as Claude and the card show it. A message removed after you sent the note stops that dispatch. A reply they changed does not go to a GitHub or Linear issue, and they cannot link a note to another issue: each computer only follows the links you made on it. A reply only goes to the issue that the computer which wrote it followed for the note at that time, and a computer whose browser is open stops following a link once it sees it gone. A computer also remembers the replies it saw added to an issue, and those it saw leave a note that was reopened: put back, or with their traces wiped from the folder, they are not sent again. One case remains: if you unlink a note on one computer and someone puts the old link back before another computer that also follows it has seen the change, because it is off or between two of its reads, that one keeps following the issue, for the replies written on that computer. In the same way, a computer that follows the issue but did not see a note reopened can send its old reply if someone puts it back, and one that did not see a reply added can add it again if it was deleted from the issue and its traces were wiped from the folder.
- `markspot link` lets one browser act as you on the computer where it runs: read and write notes, and wake sessions. The link works once, for 10 minutes. Paste only a link you made yourself, because your notes and screenshots go to its address. On a computer shared with other accounts, another account could take the tunnel's port while the tunnel is closed.
- Web pages are not trusted. What a page contains reaches Claude as data, kept separate from your comment. This includes the start of a failed response, when you choose to attach it: the site or its server wrote that text, and it can try to steer an AI. Secrets in it are masked, but masking is only a safety net: read each excerpt before you save.
- A session started with `--dangerously-skip-permissions` acts without asking. Markspot shows it as such and sends it only the notes you wrote. It reads this option on the command line, with the limits given in [the guide](docs/sending-notes.md#automatic-wake-up-research-preview): a mode chosen in the settings or during the session is not seen.
