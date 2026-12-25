# Privacy and security

Français : [privacy-and-security.fr.md](privacy-and-security.fr.md) · [Back to the README](../README.md)

What Markspot keeps, what it hides and what it does not protect.

- Markspot itself sends nothing outside your computer, unless you paste a link to [another computer of yours](other-computers.md#claude-code-on-another-computer). It has no telemetry and no server. Notes and screenshots reach the model only through your own Claude Code or Codex session, or Claude Desktop if you connected it, when it reads them. The full policy is in [PRIVACY.md](../PRIVACY.md).
- To report a vulnerability in private, and to read what Markspot protects and what it does not, see [SECURITY.md](../SECURITY.md).
- No process listens on the network. `markspot link`, which you start by hand, listens on `127.0.0.1` only. The browser lets only the Markspot extension, recognized by its fixed id, talk to the local program.
- Before a screenshot is kept, Markspot paints a solid rectangle over what looks sensitive, in both images: filled password, one-time code and payment card fields, fields whose name says `token` or `secret`, tokens and keys of a known shape written on the page, and frames from another site. Claude gets the list of these rectangles. This does not catch everything: a secret in plain text with no known shape, or drawn in an image, stays visible. Look at the preview in the comment box before you save, and cancel if needed. Screenshots that Claude Desktop or Claude Code adds to the notes it writes are not covered.
- Text typed in form fields is never stored in the note's data. Secrets are masked in the page address, one-time links included (`/reset/…`), and in the element's text and attributes.
- You type your comment in a frame of the extension, which the page cannot read. On a page that forbids scripts in frames, Markspot uses a plain field and warns that the page can see what you type.
- On a site in development (Vue, Svelte, React), the note keeps the component name and its source file path as the build tool reports it. That path can contain your user name. It stays in the notes folder and in exports.
- On macOS and Linux, files are created with mode 0600 and folders with 0700. On a network share, the share's permissions apply, and anyone who can write to it can drop a note. Such a note is not signed: Claude is told so and must ask you before acting on it. The reply and the "resolved" state of a note are not signed; the diffs of a fix are, and are ignored without a valid signature.
- With "Claude Desktop and Claude Code can send notes" on, any program on this computer that starts the Markspot MCP server can create notes and wake a listening session (see [Review a site with Claude](sending-notes.md#review-a-site-with-claude)). Read each note before you send it, above all on a site that is not yours.
- The dispatch key signs the notes, the options and the "Send to Claude" dispatches. Keep it secret, and keep it out of any shared folder (see [Two machines, one notes folder](other-computers.md#two-machines-one-notes-folder)).
