# Chrome Web Store listing

Français : [CHROMEWEBSTORE.fr.md](CHROMEWEBSTORE.fr.md)

Everything to fill in for Markspot in the Chrome Web Store developer dashboard. The texts to paste are in code blocks to keep their line breaks (the store does not render Markdown).

Last updated: 2026-12-27. Version published on the Chrome Web Store: 0.6.0, https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie

## Package

1. `npm run build`, then `npm run store`: writes `store/markspot-<version>.zip`, whose manifest has no `key` field (the store refuses it).
2. `npm run icons` makes the PNGs in `extension/icons/` again from the SVGs in `extension/icons/src/`.
3. Screenshots, with the local program installed: `node build.mjs --out <local folder>` then `node scripts/store-screenshot.ts <local folder>` (add `en` or `fr` for one language only). Brave does not load the extension from a network drive: the folder must be on a local disk.
4. Demo videos: `node scripts/video/make.ts en`, then `fr`, with the local program installed (about 2 minutes each). They come out in `store/video/`. With `--zoom`, the image moves closer to the action, for a small player: `markspot-demo-<language>-zoom.mp4`. With `--trial`, the scene of Claude's reply becomes a temporary card. With `--review`, the second video, about the review by an AI: `markspot-review-<language>.mp4`, 39 s; `ffprobe -v error -show_entries format=duration -of csv=p=0 store/video/markspot-review-en.mp4` must answer `39.000000`. The command measures the file and fails outside 30 to 45 s, and `npm test` measures the files that are there.
5. README animations: `node build.mjs --out <local folder>` then `node scripts/video/features.ts <local folder> en`, then `fr`. They come out in `docs/clips/`. The one of the review comes from its video: `ffmpeg -ss 11 -t 23 -i store/video/markspot-review-en.mp4 -vf "fps=5,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" docs/clips/review.gif` (`review.fr.gif` from the French video).

## Publishing a new version

The [Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api) sends a new version of the existing item:

1. `upload` sends the zip of `npm run store`. Its version must be higher than the one in the store.
2. `fetchStatus`, when `uploadState` is `IN_PROGRESS`, until the upload is done.
3. `publish` submits the version for review.
4. `fetchStatus` follows the review. `cancelSubmission` withdraws a version under review.

By default (`DEFAULT_PUBLISH`), the version is published as soon as Google approves it. With `STAGED_PUBLISH`, you have 30 days after the approval to publish it, otherwise it goes back to a draft.

By hand, in the dashboard: the detailed description, the screenshots, the promotional tile, the videos and the "Privacy practices" tab. After a change of visibility, the first publication is made by hand too. The name and the short description come from the package.

Review of 0.6.0: submitted and served on 2026-12-24, so less than a day. For the next version:

- Read the listing again in the dashboard before submitting.
- Once it is live, compare the public listing with this document in English (`?hl=en`) and in French (`?hl=fr`): texts, screenshots, video.
- Run `npm run e2e:store`.

## Extension ID

The ID is `okaabbekcogbhighojhlcbmdohahonie`, the one the store gave to the item. The `key` field of `extension/manifest.json` is the public key shown in the "Package" tab of the item ("View public key"). Do not change it: the local program (`markspot host`) only accepts the ID computed from this key, and `npm run build` prints it at each build.

To update a computer: `npm install -g markspot@<version>` then `markspot install`. `install` rewrites each step that changed, including the declaration of the local program. Do not use `markspot uninstall` for an update: it also deletes the notes.

## Listing

The name and the short description come from the package (`extension/_locales/*/messages.json`): the store reads them at upload, there is nothing to type. The short name in the browser stays "Markspot" (`short_name`).

The detailed description is pasted in the dashboard, once per language: choose the language at the top of the listing, then paste the text for that language and its screenshots. Do not let the store translate the other one.

| | English (default language) | French |
| --- | --- | --- |
| Name (75 characters at most) | `Markspot: annotate web pages for your coding agent` | `Markspot : annote les pages web pour ton agent de code` |
| Short description (132 at most) | `Mark a spot on a web page and leave a note: Claude Code reads it, fixes the code and answers on the page.` | `Marque un endroit d’une page web et laisse une note : Claude Code la lit, corrige le code et répond dans la page.` |

The name does not contain "Claude Code": the [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) page forbids it in a product name.

Detailed description, in English:

```
Click what is wrong on a page, write a note, and Claude Code fixes the code and answers on the page.

HOW IT WORKS
1. Press Alt+C and click the element that needs work, or drag over an area.
2. Write what you want changed. You can draw an arrow, a rectangle or a free line on the screenshot.
3. In Claude Code or Codex, say "fix my annotations". Claude reads each note, finds the source file, fixes it and resolves the note.
4. The pin on the page turns to "Resolved" and shows Claude's reply.

The "Send to Claude" button sends your open notes to a Claude Code session that is listening. The menu lists the notes of the page and of the whole site.

LET CLAUDE REVIEW THE SITE FOR YOU
Ask Claude Desktop, or a Claude Code session with a browser tool, to review a page. It prepares one note per problem, marked "From Claude Desktop" or "From Claude Code", and shows you a numbered list. You say which numbers to send, and the Claude Code session you chose fixes them.
Read each note before you send it, above all on a site that is not yours: a page can hide text written to steer an AI.
To turn it on, open Markspot's options and check "Claude Desktop and Claude Code can send notes" under "Review". It is off by default and needs the local program.

WHAT CLAUDE RECEIVES
- Your comment and your drawing.
- The page address and the element: selector, visible text, useful attributes, computed styles, and the CSS declaration, variables and file behind them when the page lets the extension read them, and accessibility (role, accessible name, states, text contrast, and the role and name of a few elements around it).
- If you ask for it, the CSS values of the element that change at other screen widths (375, 768 and 1440 px, or yours).
- The component, and its source file when the page gives it, on a site in development with Vue, Svelte or React.
- With a note made in the extension, two screenshots: a close-up and the whole screen with the area framed. Password, code and card fields are covered first, and so are known tokens and frames from another site.
- With a note from a review, the screenshots Claude took, if any. Screenshots that Claude Desktop or Claude Code adds to its own notes are not covered.
- If you attach them, the page's console errors and failed requests since you turned Markspot on, without what the page sent or any header.
- If you also check it, the last failed responses (1 MB each at most, plain text or JSON), shown to you first. Known secrets are masked, but read them before you save.
- If you record them, the steps that lead to the bug, and a Playwright test that replays them. You start and stop the recording. What you type or choose is never kept, and you can remove any step before you save.

PRIVACY
Your notes stay on your computer. Markspot has no account, no server and no telemetry, and the extension makes no network requests unless you connect it to another computer of yours. GitHub or Linear receives the text of a note only when you open a ticket with it. If you link a note to a GitHub or Linear issue and turn the sync on for a site, off by default, the local program adds the reply to that issue under your own account. Notes reach the model only when your own Claude Code or Codex session reads them, or Claude Desktop if you connect it.

SETUP
Nothing to install to try it: "Copy for Claude" copies your note as text. Paste it in Claude Code or any other agent.
To send notes to Claude Code or Codex and get the reply on the page, Markspot needs its free local program, installed from npm:
npm install -g markspot
markspot install
With Codex CLI, run: markspot install --agent codex
It requires Node.js 20 or later, and Claude Code or Codex. A setup page opens with the extension and checks each step.

Website and guides: https://adryserage.github.io/Markspot/
Open source under the Apache 2.0 license. Source, documentation and issues: https://github.com/adryserage/Markspot
What's new in each version: https://github.com/adryserage/Markspot/releases

Markspot is an independent tool. It is not affiliated with, endorsed by or sponsored by Anthropic or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC. "Codex" is a product of OpenAI.
```

Detailed description, in French:

```
Clique sur ce qui ne va pas dans une page, écris une note, et Claude Code corrige le code et répond dans la page.

COMMENT ÇA MARCHE
1. Appuie sur Alt+C et clique sur l'élément à corriger, ou trace une zone.
2. Écris ce que tu veux changer. Tu peux dessiner une flèche, un rectangle ou un trait libre sur la capture.
3. Dans Claude Code ou Codex, dis « règle mes annotations ». Claude lit chaque note, trouve le fichier source, le corrige et règle la note.
4. La pastille dans la page passe à « Réglée » et montre la réponse de Claude.

Le bouton « Envoyer à Claude » envoie tes notes ouvertes à une session Claude Code qui écoute. Le menu montre les notes de la page et celles de tout le site.

LAISSE CLAUDE AUDITER LE SITE POUR TOI
Demande à Claude Desktop, ou à une session Claude Code munie d'un outil de navigateur, d'auditer une page. Il prépare une note par problème, marquée « De Claude Desktop » ou « De Claude Code », et te montre une liste numérotée. Tu dis quels numéros envoyer, et la session Claude Code que tu as choisie les règle.
Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien : une page peut cacher du texte écrit pour influencer une IA.
Pour l'activer, ouvre les options de Markspot et coche « Claude Desktop et Claude Code peuvent envoyer des notes » sous « Audit ». L'option est décochée par défaut et demande le programme local.

CE QUE CLAUDE REÇOIT
- Ton commentaire et ton dessin.
- L'adresse de la page et l'élément : sélecteur, texte visible, attributs utiles, styles calculés, et la déclaration CSS, les variables et le fichier d'où ils viennent quand la page laisse l'extension les lire, et accessibilité (rôle, nom accessible, états, contraste du texte, et le rôle et le nom de quelques éléments autour).
- Si tu le demandes, les valeurs CSS de l'élément qui changent à d'autres largeurs d'écran (375, 768 et 1440 px, ou les tiennes).
- Le composant, et son fichier source quand la page le donne, sur un site en développement avec Vue, Svelte ou React.
- Avec une note faite dans l'extension, deux captures : un gros plan et l'écran entier avec la zone encadrée. Les champs de mot de passe, de code et de carte sont couverts avant, comme les jetons connus et les cadres d'un autre site.
- Avec une note d'audit, les captures que Claude a prises, s'il y en a. Les captures que Claude Desktop ou Claude Code joint à ses propres notes ne sont pas couvertes.
- Si tu les joins, les erreurs de console et les requêtes échouées de la page depuis l'activation de Markspot, sans ce que la page a envoyé ni aucun en-tête.
- Si tu le coches aussi, les dernières réponses en échec (1 Mo chacune au plus, texte brut ou JSON), que tu vois d'abord. Les secrets connus sont masqués, mais lis-les avant d'enregistrer.
- Si tu les enregistres, les étapes qui mènent au bug, et un test Playwright qui les rejoue. Tu lances et arrêtes l'enregistrement. Ce que tu tapes ou choisis n'est jamais gardé, et tu peux retirer chaque étape avant d'enregistrer la note.

CONFIDENTIALITÉ
Tes notes restent sur ton ordinateur. Markspot n'a ni compte, ni serveur, ni télémétrie, et l'extension ne fait aucune requête réseau, sauf si tu la relies à un autre de tes ordinateurs. GitHub ou Linear ne reçoit le texte d'une note que lorsque tu ouvres un ticket avec elle. Si tu lies une note à un ticket GitHub ou Linear et que tu actives la synchronisation pour un site, éteinte par défaut, le programme local ajoute la réponse à ce ticket avec ton propre compte. Les notes n'arrivent au modèle que lorsque ta propre session Claude Code ou Codex les lit, ou Claude Desktop si tu le relies.

INSTALLATION
Rien à installer pour l'essayer : « Copier pour Claude » copie ta note en texte. Colle-la dans Claude Code ou un autre agent.
Pour envoyer les notes à Claude Code ou à Codex et recevoir la réponse dans la page, Markspot a besoin de son programme local gratuit, installé depuis npm :
npm install -g markspot
markspot install
Avec Codex CLI, lance : markspot install --agent codex
Il faut Node.js 20 ou plus récent, et Claude Code ou Codex. Une page d'installation s'ouvre avec l'extension et vérifie chaque étape.

Code ouvert sous licence Apache 2.0. Code source, documentation et signalement de bogues : https://github.com/adryserage/Markspot
Les nouveautés de chaque version : https://github.com/adryserage/Markspot/releases

Markspot est un outil indépendant. Il n'est ni affilié à Anthropic ou à OpenAI, ni approuvé ni parrainé par Anthropic ou OpenAI. « Claude » et « Claude Code » sont des marques d'Anthropic, PBC. « Codex » est un produit d'OpenAI.
```

Category: `Developer Tools`.

Single purpose:

```
Markspot lets the user mark an element on a web page and leave a note with screenshots, so that the user's own Claude Code session can read the note and fix the page's code.
```

## Images

| Image | Size | File | Status |
| --- | --- | --- | --- |
| Store icon | 128×128 | `extension/icons/icon-128.png` | ready |
| Screenshots 1 to 5, in English: comment box with an arrow, highlight on hover, resolved note with Claude's reply, notes menu, review by Claude Desktop with the list of notes to confirm | 1280×800 | `store-assets/screenshot-1.png` to `screenshot-5.png` | ready |
| Screenshots 1 to 5, in French (French listing) | 1280×800 | `store-assets/fr/screenshot-1.png` to `screenshot-5.png` | ready |
| Demo video, in English (international video) and in French (localized video) | 1920×1080, 44.5 s | `store/video/markspot-demo-en.mp4` and `markspot-demo-fr.mp4`, online: English https://www.youtube.com/watch?v=Qc0xEFUuMCg, French https://www.youtube.com/watch?v=bbS5UQcl3ec | online |
| Review video, in English and in French | 1920×1080, 39 s | `store/video/markspot-review-en.mp4` and `markspot-review-fr.mp4` | to put online |
| Small promotional tile, the same in both languages | 440×280 | `store-assets/promo-tile.png`, made again by `npm run icons` | ready |

## Permission justifications

To paste in the "Privacy practices" tab, one field per permission.

`activeTab`:

```
When the user clicks the Markspot icon or presses Alt+C, Markspot turns on annotation mode in that tab only, and captures a screenshot of the visible tab for the note the user is writing. Markspot never runs on a tab the user has not acted on.
```

`scripting`:

```
Injects the annotation interface (highlight, comment box, pins) into the tab the user activated, and reads the name of the page component under the marked element on sites in development, so the note tells Claude Code which source file to fix. From that activation until the page is left, a script in the page also keeps the last 50 console errors, uncaught exceptions, rejected promises and failed requests (method, address, status and duration, never what the page sends). It also holds the last 5 failed responses without reading their text: from their headers it reads only the type and the announced size, and keeps neither. The comment box lists the events; the user can remove any of them and decides whether they go into the note. If the user checks a second box, unchecked by default, the script reads those responses (plain text or JSON, 1 MB at most), and the box shows each one, with known secrets masked, for the user to keep or remove. When the user clicks "Record the steps", the interface also lists their clicks, the names of the fields they fill in, the Enter and Escape keys and the pages opened, 30 at most and never a typed or chosen value, and is injected again in the next page of the same site until the recording stops. The comment box lists the steps; the user can remove any of them. An option, off by default, registers the same script to run from page load on localhost pages, only in tabs the user already activated.
```

`storage`:

```
Keeps the user's notes and their screenshots until the local Markspot program has received them; keeps, in session storage, the steps the user is recording in a tab until the note is saved or annotation mode is closed; and keeps the user's choices: the interface language, the project that receives the notes of each site, which notes were copied, whether the review link was already shown, whether page errors are kept from page load on localhost, the screen widths a note can describe, and the address of the user's other computer when they connect one.
```

`unlimitedStorage`:

```
Each note holds two PNG screenshots. When the local program is not running, several notes wait in the browser, and their screenshots can go past the default 10 MB storage limit. Without this permission, notes would be lost.
```

`contextMenus`:

```
Adds items to the menu of the Markspot toolbar icon: "Export notes" and "Setup".
```

`nativeMessaging`:

```
Sends each note to the Markspot program installed on the user's computer (npm package "markspot"), which saves it in a local folder that the user's Claude Code session reads. The program also sends back Claude's replies so they show on the page. No data leaves the computer through this channel.
```

Remote code: no. All the extension's code is in the package.

## Privacy

Policy URL: `https://github.com/adryserage/Markspot/blob/main/PRIVACY.md`.

Data form. The developer receives no data. The extension does process the content of annotated pages, though, and keeps it on the computer; checking the category avoids a gap between the form and the policy:

- Website content: yes (text and screenshots of the annotated elements, and the failed responses that the person chooses to attach, kept locally or sent to the other computer that the person connects themselves; the reply of a note goes to its GitHub or Linear issue when the person turns the sync on).
- User activity: yes. The category names clicks, and Markspot records them when the person clicks "Record the steps" (clicks, names of the fields filled in, Enter, Escape, pages opened, never what is typed). It also names network monitoring (failed requests of the annotated page). Both are kept locally with the note, after the person has seen the list. To check by hand in the dashboard at the next release: the publishing API does not send this form.
- All other categories: no.

Certifications, all checked: the data is not sold; it is used for nothing other than the extension's function; it is not used to assess creditworthiness.

## Developer

- Publisher and contact address: to choose when creating the developer account. The address is public on the listing and receives Google's notices.
- Support: `https://github.com/adryserage/Markspot/issues`
- Website: `https://adryserage.github.io/Markspot/`
- Visibility: public, all regions.
