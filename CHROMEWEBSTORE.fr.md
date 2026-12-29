# Fiche du Chrome Web Store

English: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)

Tout ce qu'il faut remplir dans le tableau de bord développeur du Chrome Web Store pour Markspot. Les textes à coller sont dans des blocs de code pour garder leurs retours à la ligne (la boutique n'affiche pas le Markdown).

Dernière mise à jour : 2026-12-27. Version publiée sur le Chrome Web Store : 0.6.0, https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie

## Paquet

1. `npm run build`, puis `npm run store` : écrit `store/markspot-<version>.zip`, dont le manifeste n'a pas de champ `key` (la boutique le refuse).
2. `npm run icons` refait les PNG de `extension/icons/` à partir des SVG de `extension/icons/src/`.
3. Captures, avec le programme local installé : `node build.mjs --out <dossier local>` puis `node scripts/store-screenshot.ts <dossier local>` (ajoute `en` ou `fr` pour une seule langue). Brave ne charge pas l'extension depuis un lecteur réseau : le dossier doit être sur un disque local.
4. Vidéos de démo : `node scripts/video/make.ts en`, puis `fr`, avec le programme local installé (environ 2 minutes chacune). Elles sortent dans `store/video/`. Avec `--zoom`, l'image se rapproche de l'action, pour un petit lecteur : `markspot-demo-<langue>-zoom.mp4`. Avec `--trial`, la scène de la réponse de Claude devient une carte provisoire. Avec `--review`, la deuxième vidéo, sur l'audit par une IA : `markspot-review-<langue>.mp4`, 39 s ; `ffprobe -v error -show_entries format=duration -of csv=p=0 store/video/markspot-review-en.mp4` doit répondre `39.000000`. La commande mesure le fichier et échoue hors de 30 à 45 s, et `npm test` mesure les fichiers présents.
5. Animations des README : `node build.mjs --out <dossier local>` puis `node scripts/video/features.ts <dossier local> en`, puis `fr`. Elles sortent dans `docs/clips/`. Celle de l'audit vient de sa vidéo : `ffmpeg -ss 11 -t 23 -i store/video/markspot-review-en.mp4 -vf "fps=5,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" docs/clips/review.gif` (`review.fr.gif` depuis la vidéo française).

## Publier une nouvelle version

L'[API v2 du Chrome Web Store](https://developer.chrome.com/docs/webstore/using-api) envoie une nouvelle version de l'élément existant :

1. `upload` envoie le zip de `npm run store`. Sa version doit être plus grande que celle de la boutique.
2. `fetchStatus`, quand `uploadState` vaut `IN_PROGRESS`, jusqu'à la fin de l'envoi.
3. `publish` soumet la version à l'examen.
4. `fetchStatus` suit l'examen. `cancelSubmission` retire une version en examen.

Par défaut (`DEFAULT_PUBLISH`), la version est publiée dès que Google l'approuve. Avec `STAGED_PUBLISH`, tu as 30 jours après l'approbation pour la publier, sinon elle redevient un brouillon.

À la main, dans le tableau de bord : la description détaillée, les captures, la vignette, les vidéos et l'onglet « Privacy practices ». Après un changement de visibilité, la première publication se fait aussi à la main. Le nom et la description courte viennent du paquet.

Examen de la 0.6.0 : envoyée et servie le 2026-12-24, donc moins d'un jour. Pour la prochaine version :

- Relire la fiche dans le tableau de bord avant l'envoi.
- Une fois en ligne, comparer la fiche publique à ce document en anglais (`?hl=en`) et en français (`?hl=fr`) : textes, captures, vidéo.
- Lancer `npm run e2e:store`.

## Identifiant de l'extension

L'identifiant est `okaabbekcogbhighojhlcbmdohahonie`, celui que la boutique a donné à l'élément. Le champ `key` de `extension/manifest.json` est la clé publique affichée dans l'onglet « Package » de l'élément (« View public key »). Ne la change pas : le programme local (`markspot host`) n'accepte que l'identifiant calculé depuis cette clé, et `npm run build` l'affiche à chaque build.

Mettre à jour un poste : `npm install -g markspot@<version>` puis `markspot install`. `install` réécrit chaque étape qui a changé, dont la déclaration du programme local. N'utilise pas `markspot uninstall` pour une mise à jour : il supprime aussi les notes.

## Fiche

Le nom et la description courte viennent du paquet (`extension/_locales/*/messages.json`) : la boutique les lit à l'envoi, il n'y a rien à taper. Le nom court dans le navigateur reste « Markspot » (`short_name`).

La description détaillée se colle dans le tableau de bord, une fois par langue : choisis la langue en haut de la fiche, puis colle le texte de cette langue et ses captures. Ne laisse pas la boutique traduire l'autre.

| | Anglais (langue par défaut) | Français |
| --- | --- | --- |
| Nom (75 caractères au plus) | `Markspot: annotate web pages for your coding agent` | `Markspot : annote les pages web pour ton agent de code` |
| Description courte (132 au plus) | `Mark a spot on a web page and leave a note: Claude Code reads it, fixes the code and answers on the page.` | `Marque un endroit d’une page web et laisse une note : Claude Code la lit, corrige le code et répond dans la page.` |

Le nom ne contient pas « Claude Code » : la page [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) l'interdit dans le nom d'un produit.

Description détaillée, en anglais :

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

Open source under the Apache 2.0 license. Source, documentation and issues: https://github.com/adryserage/Markspot
What's new in each version: https://github.com/adryserage/Markspot/releases

Markspot is an independent tool. It is not affiliated with, endorsed by or sponsored by Anthropic or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC. "Codex" is a product of OpenAI.
```

Description détaillée, en français :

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

Site et guides : https://adryserage.github.io/Markspot/fr/
Code ouvert sous licence Apache 2.0. Code source, documentation et signalement de bogues : https://github.com/adryserage/Markspot
Les nouveautés de chaque version : https://github.com/adryserage/Markspot/releases

Markspot est un outil indépendant. Il n'est ni affilié à Anthropic ou à OpenAI, ni approuvé ni parrainé par Anthropic ou OpenAI. « Claude » et « Claude Code » sont des marques d'Anthropic, PBC. « Codex » est un produit d'OpenAI.
```

Catégorie : `Developer Tools`.

Objet unique (« Single purpose ») :

```
Markspot lets the user mark an element on a web page and leave a note with screenshots, so that the user's own Claude Code session can read the note and fix the page's code.
```

## Images

| Image | Taille | Fichier | État |
| --- | --- | --- | --- |
| Icône de la boutique | 128×128 | `extension/icons/icon-128.png` | prête |
| Captures 1 à 5, en anglais : boîte de commentaire avec une flèche, surbrillance au survol, note réglée avec la réponse de Claude, menu des notes, audit par Claude Desktop avec la liste des notes à confirmer | 1280×800 | `store-assets/screenshot-1.png` à `screenshot-5.png` | prêtes |
| Captures 1 à 5, en français (fiche en français) | 1280×800 | `store-assets/fr/screenshot-1.png` à `screenshot-5.png` | prêtes |
| Vidéo de démo, en anglais (vidéo internationale) et en français (vidéo localisée) | 1920×1080, 44,5 s | `store/video/markspot-demo-en.mp4` et `markspot-demo-fr.mp4`, en ligne : anglaise https://www.youtube.com/watch?v=Qc0xEFUuMCg, française https://www.youtube.com/watch?v=bbS5UQcl3ec | en ligne |
| Vidéo de l'audit, en anglais et en français | 1920×1080, 39 s | `store/video/markspot-review-en.mp4` et `markspot-review-fr.mp4` | à mettre en ligne |
| Petite vignette promotionnelle, la même dans les deux langues | 440×280 | `store-assets/promo-tile.png`, refaite par `npm run icons` | prête |

## Justification des permissions

À coller dans l'onglet « Privacy practices », un champ par permission.

`activeTab` :

```
When the user clicks the Markspot icon or presses Alt+C, Markspot turns on annotation mode in that tab only, and captures a screenshot of the visible tab for the note the user is writing. Markspot never runs on a tab the user has not acted on.
```

`scripting` :

```
Injects the annotation interface (highlight, comment box, pins) into the tab the user activated, and reads the name of the page component under the marked element on sites in development, so the note tells Claude Code which source file to fix. From that activation until the page is left, a script in the page also keeps the last 50 console errors, uncaught exceptions, rejected promises and failed requests (method, address, status and duration, never what the page sends). It also holds the last 5 failed responses without reading their text: from their headers it reads only the type and the announced size, and keeps neither. The comment box lists the events; the user can remove any of them and decides whether they go into the note. If the user checks a second box, unchecked by default, the script reads those responses (plain text or JSON, 1 MB at most), and the box shows each one, with known secrets masked, for the user to keep or remove. When the user clicks "Record the steps", the interface also lists their clicks, the names of the fields they fill in, the Enter and Escape keys and the pages opened, 30 at most and never a typed or chosen value, and is injected again in the next page of the same site until the recording stops. The comment box lists the steps; the user can remove any of them. An option, off by default, registers the same script to run from page load on localhost pages, only in tabs the user already activated.
```

`storage` :

```
Keeps the user's notes and their screenshots until the local Markspot program has received them; keeps, in session storage, the steps the user is recording in a tab until the note is saved or annotation mode is closed; and keeps the user's choices: the interface language, the project that receives the notes of each site, which notes were copied, whether the review link was already shown, whether page errors are kept from page load on localhost, the screen widths a note can describe, and the address of the user's other computer when they connect one.
```

`unlimitedStorage` :

```
Each note holds two PNG screenshots. When the local program is not running, several notes wait in the browser, and their screenshots can go past the default 10 MB storage limit. Without this permission, notes would be lost.
```

`contextMenus` :

```
Adds items to the menu of the Markspot toolbar icon: "Export notes" and "Setup".
```

`nativeMessaging` :

```
Sends each note to the Markspot program installed on the user's computer (npm package "markspot"), which saves it in a local folder that the user's Claude Code session reads. The program also sends back Claude's replies so they show on the page. No data leaves the computer through this channel.
```

Code distant : non. Tout le code de l'extension est dans le paquet.

## Confidentialité

URL de la politique : `https://github.com/adryserage/Markspot/blob/main/PRIVACY.md`.

Formulaire de données. Le développeur ne reçoit aucune donnée. L'extension traite toutefois le contenu des pages annotées et le garde sur l'ordinateur ; cocher la catégorie évite un écart entre le formulaire et la politique :

- Website content : oui (texte et captures des éléments annotés, et réponses en échec que la personne choisit de joindre, gardés en local ou envoyés à l'autre ordinateur que la personne relie elle-même ; la réponse d'une note va à son ticket GitHub ou Linear quand la personne active la synchronisation).
- User activity : oui. La catégorie nomme les clics, et Markspot les enregistre quand la personne clique sur « Enregistrer les étapes » (clics, noms des champs remplis, Entrée, Échap, pages ouvertes, jamais ce qui est tapé). Elle nomme aussi la surveillance du réseau (requêtes échouées de la page annotée). Les deux sont gardés en local avec la note, une fois la liste montrée à la personne. À cocher à la main dans le tableau de bord à la prochaine publication : l'API de publication n'envoie pas ce formulaire.
- Toutes les autres catégories : non.

Certifications, toutes cochées : les données ne sont pas vendues ; elles ne servent à rien d'autre que la fonction de l'extension ; elles ne servent pas à évaluer la solvabilité.

## Développeur

- Éditeur et adresse de contact : à choisir au moment de créer le compte développeur. L'adresse est publique sur la fiche et reçoit les avis de Google.
- Assistance : `https://github.com/adryserage/Markspot/issues`
- Site : `https://adryserage.github.io/Markspot/`
- Visibilité : publique, toutes les régions.
