---
description: Install Markspot on this computer, or repair its installation
disable-model-invocation: true
---

Install Markspot on this computer: run `npm install -g markspot && markspot install`, then `markspot doctor`.
Fix each step that fails, without sudo and without turning off any Claude Code permission.
Then tell me what is left for me to do in the browser.

- Give the install command 5 minutes: it opens the Markspot page of the Chrome Web Store, then waits up to a minute for me to click "Add to Chrome". Tell me about that click before you run it.
- In PowerShell, write `;` instead of `&&`.
- Markspot needs Node 20 or later.
- If npm may not write to its global folder, offer me a personal npm prefix or a Node version manager. Ask me before you change my `PATH`.
- If the extension is still missing at the end, give me the address that the "to do" line shows.
- At the end, remind me to open a new terminal, then to press Alt+C on a web page.
