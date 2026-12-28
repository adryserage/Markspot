// The landing page. Each text is written once in each language, side by side: t(English, French).
// The three mistakes of the first screen are planted by page.ts: without JavaScript, the page is correct.

import { escape, type Context } from "./build.ts";

const REPO = "https://github.com/adryserage/Markspot";
const STORE = "https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie";

/** Who made Markspot, with a link to their site in the language of the page. */
export const author = ({ t }: Pick<Context, "t">) =>
  t('Created by <a href="https://adryanserage.ca/en/">Adryan Serage</a>', 'Créé par <a href="https://adryanserage.ca/">Adryan Serage</a>');

export function landing(c: Context): string {
  const { t, root, home, store } = c;
  const lang = t("", ".fr");
  /** Does the extension of the Chrome Web Store still lack what this version added? */
  const lacks = (version: string) => version.localeCompare(store, "en", { numeric: true }) > 0;
  /** Marks what the store's extension does not have yet. It disappears by itself when CHROMEWEBSTORE.md gives a later version. */
  const since = (version: string) => (lacks(version) ? ` <span class="soon">${t("Coming soon", "Bientôt")}</span>` : "");
  /** Codex needs the 0.6.1 extension: until then, the page promises Claude Code only. */
  const agent = lacks("0.6.1") ? "Claude Code" : t("Claude Code or Codex", "Claude Code ou Codex");
  const guide = (name: string, text: string) => `<a href="${home}docs/${name}">${text}</a>`;
  const clip = (name: string, alt: string, width = 1100, height = 688) =>
    `<figure class="clip"><img src="${root}assets/${name}${lang}.gif" width="${width}" height="${height}" loading="lazy" alt="${escape(alt)}"><button type="button" class="pause" hidden data-play="${t("Play", "Lire")}">${t("Pause", "Pause")}</button></figure>`;
  const copy = (id: string, text: string) =>
    `<div class="code"><pre id="${id}" tabindex="0"><code>${escape(text)}</code></pre><button type="button" class="copy" data-copy="${id}" data-done="${t("Copied", "Copié")}">${t("Copy", "Copier")}</button></div>`;
  const feature = (title: string, text: string, shown: string, open = false) =>
    `<details name="feature"${open ? " open" : ""}><summary><h3>${title}</h3><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg></summary><div class="feature"><div>${text}</div>${shown}</div></details>`;
  const line = (name: string, value: string, extra = "") => `<div><dt>${name}${extra}</dt><dd>${value}</dd></div>`;

  const carried = [
    line(t("Page", "Page"), "localhost/pricing"),
    line(t("Selector", "Sélecteur"), "#buy-starter"),
    line(t("Visible text", "Texte visible"), "Start Starter"),
    line(t("Attributes", "Attributs"), 'class="buy"'),
    line(t("Computed styles", "Styles calculés"), "width: 360px, …"),
    line(t("Where they are written", "Où ils sont écrits"), "border-radius: var(--radius-md)", since("0.6.1")),
    line(t("Component and source file", "Composant et fichier source"), "PlanCard.vue"),
    line(t("Window size", "Taille de la fenêtre"), "1440 × 900"),
    line(t("Close-up of the spot", "Gros plan de l’endroit"), "zone.png"),
    line(t("Whole screen, spot framed", "Écran entier, endroit encadré"), "context.png"),
    line(t("Your drawing on it", "Ton dessin par-dessus"), t("an arrow", "une flèche")),
    line(t("Failed requests, console errors", "Requêtes en échec, erreurs de console"), "GET /api/plans 500", since("0.6.1")),
  ];

  const mistakes = {
    typo: {
      name: "h1 > span",
      comment: t("There is a typo here.", "Il y a une faute de frappe ici."),
      log: ["index.html", t("- Click what is worng.", "- Clique sur ce qui colche."), t("+ Click what is wrong.", "+ Clique sur ce qui cloche.")],
      reply: t("Typo fixed in the heading.", "Faute corrigée dans le titre."),
    },
    tilt: {
      name: "a.docs-link",
      comment: t("This button is crooked.", "Ce bouton est de travers."),
      log: ["style.css", "- --tilt: -7deg;", "+ --tilt: 0deg;"],
      reply: t("The button gets its angle from --tilt. I set it back to 0.", "Le bouton tire son angle de --tilt. Je l’ai remis à 0."),
    },
    faint: {
      name: "p.free > span",
      comment: t("I can hardly read this line.", "Je lis à peine cette ligne."),
      log: ["style.css", "- color: var(--faint);", "+ color: var(--ink);"],
      reply: t("The text now uses the ink color, well above the 4.5:1 minimum.", "Le texte prend la couleur de l’encre, bien au-dessus du minimum de 4,5:1."),
    },
  };
  const texts = {
    mistakes,
    note: t("New note", "Nouvelle note"),
    send: t("Send to Claude", "Envoyer à Claude"),
    cancel: t("Cancel", "Annuler"),
    mark: t("Mark this mistake", "Marquer ce défaut"),
    resolved: t("Resolved", "Réglée"),
    reply: t("Claude’s reply", "Réponse de Claude"),
    steps: [t("Reads the note", "Lit la note"), t("Finds the source file", "Trouve le fichier source"), t("Checks it in the browser", "Vérifie dans le navigateur"), t("Answers on the pin", "Répond sur la pastille")],
    left: [t("mistakes left", "défauts restants"), t("mistake left", "défaut restant")],
    done: t("All fixed. Now try it on your own site.", "Tout est réglé. À toi, sur ton site."),
    fields: [t("Element", "Élément"), t("Selector", "Sélecteur"), t("Text", "Texte"), t("Font", "Police"), t("Color", "Couleur"), t("Contrast", "Contraste"), t("Size", "Taille")],
  };

  return `<main id="main">
<section class="stage" aria-labelledby="title">
<div class="field">
<h1 id="title">${t('Click what is <span data-mistake="typo" data-bad="worng">wrong</span>.', 'Clique sur ce qui <span data-mistake="typo" data-bad="colche">cloche</span>.')}</h1>
<p class="lede">${t(
    `Markspot is a browser extension. You mark a spot on a web page and write a note. ${agent} finds the source file, fixes it and answers on the page.`,
    `Markspot est une extension de navigateur. Tu marques un endroit d’une page et tu écris une note. ${agent} trouve le fichier source, le corrige et répond dans la page.`,
  )}</p>
<p class="actions"><a class="button" href="#install">${t("Install Markspot", "Installer Markspot")}</a><a class="button plain docs-link" data-mistake="tilt" href="${home}docs/installation/">${t("Read the guides", "Lire les guides")}</a></p>
<p class="free"><span data-mistake="faint">${t("Free and open source. No account, no telemetry.", "Libre et gratuit. Aucun compte, aucune télémétrie.")}</span></p>
</div>
<aside class="inspector" hidden aria-label="${t("Try Markspot on this page", "Essayer Markspot sur cette page")}">
<p class="invite">${t("This page shipped with three mistakes. Click a numbered pin.", "Cette page est sortie avec trois défauts. Clique sur une pastille numérotée.")}</p>
<dl class="carried"></dl>
<ol class="log" aria-live="polite"></ol>
<div class="count"><strong>3</strong><span></span><button type="button" class="fix">${t("Fix them for me", "Règle-les pour moi")}</button></div>
<p class="honest">${t("The mistakes are planted and the fixes are scripted: no AI runs on this page. The element data is read live.", "Les défauts sont voulus et les corrections sont écrites d’avance : aucune IA ne tourne ici. Les données de l’élément sont lues en direct.")}</p>
</aside>
<script type="application/json" id="texts">${JSON.stringify(texts).replace(/</g, "\\u003c")}</script>
</section>

<section class="does" aria-labelledby="does">
<h2 id="does">${t("Then Claude", "Ensuite, Claude")}</h2>
${clip("demo", t("A button is marked, a note is written, then Claude answers on the page", "Un bouton est marqué, une note est écrite, puis Claude répond dans la page"), 800, 450)}
<ol>
<li>${t("reads your note", "lit ta note")}</li>
<li>${t("finds the source file", "trouve le fichier source")}</li>
<li>${t("fixes that, and only that", "corrige ça, et rien d’autre")}</li>
<li>${t("checks it in the browser", "vérifie dans le navigateur")}</li>
<li>${t("answers on the page", "répond dans la page")}</li>
</ol>
</section>

<section class="carry" aria-labelledby="carry">
<div>
<h2 id="carry">${t("You write one line. Claude gets the rest.", "Tu écris une ligne. Claude reçoit le reste.")}</h2>
<p class="figure" aria-hidden="true">1<svg viewBox="0 0 48 24"><path d="M2 12h42M34 3l10 9-10 9"/></svg>${carried.length}</p>
<p>${t(
    `Describing a visual problem in a terminal takes longer than pointing at it. Your one line leaves with ${carried.length} other things, so Claude does not have to guess which button you mean.`,
    `Décrire un problème visuel dans un terminal prend plus de temps que le montrer. Ta ligne part avec ${carried.length} autres informations : Claude n’a pas à deviner de quel bouton tu parles.`,
  )}</p>
<p>${t(
    "The component and its file come from sites in development with Vue, Svelte or React. Everywhere else, Claude searches your code with the text and the selector.",
    "Le composant et son fichier viennent des sites en développement avec Vue, Svelte ou React. Ailleurs, Claude cherche dans ton code avec le texte et le sélecteur.",
  )}</p>
</div>
<div class="receipt">
<p class="said">${t("“This button runs past its card.”", "« Ce bouton dépasse de sa carte. »")}</p>
<dl>${carried.join("\n")}</dl>
<p>${t("Example note. Passwords, card fields and known tokens are covered before the images are kept.", "Exemple de note. Les mots de passe, les champs de carte et les jetons connus sont couverts avant que les images soient gardées.")}</p>
</div>
</section>

<section class="features" id="features" aria-labelledby="features-title">
<h2 id="features-title">${t("Everything it does", "Tout ce qu’il fait")}</h2>
${[
  feature(
    t("Gathers every note of the site", "Rassemble toutes les notes du site"),
    `<p>${t("One menu lists the notes of the page and of the whole site. Send them together, then follow the answers from there. A note left on a page that no longer exists stays within reach.", "Un menu liste les notes de la page et de tout le site. Envoie-les ensemble, puis suis les réponses au même endroit. Une note laissée sur une page qui n’existe plus reste accessible.")}</p><p>${guide(`features/#${t("the-notes-menu", "le-menu-des-notes")}`, t("The notes menu", "Le menu des notes"))}</p>`,
    clip("whole-site", t("Two notes from two pages of a site, sent together and resolved by Claude", "Deux notes de deux pages d’un site, envoyées ensemble et réglées par Claude")),
    true,
  ),
  feature(
    t("Sends notes without leaving the page", "Envoie les notes sans quitter la page"),
    `<p>${t("“Send to Claude” hands your notes to a session that is listening. Say “listen to my annotations” to any session: it uses no tokens while it waits. Or let Markspot ask when <code>claude</code> starts, and the session wakes up by itself (research preview).", "« Envoyer à Claude » remet tes notes à une session à l’écoute. Dis « écoute mes annotations » à une session : elle ne consomme aucun jeton pendant l’attente. Ou laisse Markspot demander au démarrage de <code>claude</code>, et la session se réveille seule (aperçu de recherche de Claude Code).")}</p><p>${guide("sending-notes/", t("How sending works", "Comment marche l’envoi"))}</p>`,
    `<pre class="mock" tabindex="0"><code>$ claude\n${t("Should Markspot listen to this session? [y/N]", "Markspot écoute cette session ? [o/N]")} <b>${t("y", "o")}</b></code></pre>`,
  ),
  feature(
    t("Takes your reply, or your question", "Reçoit ta réponse, ou ta question") + since("0.6.1"),
    `<p>${t("If the fix is not right, reply in the card: the note opens again with its whole thread and a new screenshot. Start a note with <code>?</code> and Claude is told to answer on the pin without changing a file.", "Si la correction n’est pas la bonne, réponds dans la fiche : la note se rouvre avec tout son fil et une nouvelle capture. Commence une note par <code>?</code> et Claude a pour consigne de répondre sur la pastille sans changer de fichier.")}</p>`,
    `<dl class="mock thread"><dt>${t("You", "Toi")}</dt><dd>${t("? Why does this block have a 37 px margin?", "? Pourquoi ce bloc a-t-il une marge de 37 px ?")}</dd><dt>Claude</dt><dd>${t("It is 32 px from .card and 5 px from the h2 that sticks out. No file changed.", "32 px viennent de .card et 5 px du h2 qui dépasse. Aucun fichier changé.")}</dd></dl>`,
  ),
  feature(
    t("Shows the fix, and undoes it", "Montre la correction, et l’annule") + since("0.6.1"),
    `<p>${t("The card compares the element before and after with a slider, and lists the changed files with their diff. “Undo this change” asks Claude to reverse it. If a file changed since, nothing is undone and the card says why.", "La fiche compare l’élément avant et après avec un curseur, et liste les fichiers changés avec leur diff. « Annuler ce changement » demande à Claude de revenir en arrière. Si un fichier a changé depuis, rien n’est annulé et la fiche dit pourquoi.")}</p>`,
    `<pre class="mock" tabindex="0"><code>src/PlanCard.vue  +1 −1\n<del>-  width: 360px;</del>\n<ins>+  width: 100%;</ins></code></pre>`,
  ),
  feature(
    t("Lets an AI review the site, and you choose", "Laisse une IA auditer le site, et tu choisis"),
    `<p>${t("Claude Desktop opens your site, prepares one note per problem and shows you a numbered list. You say which numbers go to your Claude Code session.", "Claude Desktop ouvre ton site, prépare une note par problème et te montre une liste numérotée. Tu dis quels numéros partent à ta session Claude Code.")}${lacks("0.6.1") ? "" : t(" A Claude Code session with a browser tool can review too.", " Une session Claude Code munie d’un outil de navigateur peut aussi auditer.")}</p><p>${t("Off by default. Read each note before you send it: a page can hide text written to steer an AI.", "Désactivé par défaut. Lis chaque note avant de l’envoyer : une page peut cacher un texte écrit pour influencer une IA.")}</p><p>${guide(`features/#${t("prompts-to-copy", "consignes-à-copier")}`, t("Three prompts to copy", "Trois consignes à copier"))}</p>`,
    clip("review", t("Claude Desktop prepares three notes, the person picks which ones to send", "Claude Desktop prépare trois notes, la personne choisit celles à envoyer"), 800, 450),
  ),
  feature(
    t("Copies a note for any agent", "Copie une note pour n’importe quel agent"),
    `<p>${t("The extension works alone. “Copy for Claude” copies a note as text, ready to paste in Claude Code, Codex or any other tool.", "L’extension marche seule. « Copier pour Claude » copie une note en texte, prête à coller dans Claude Code, Codex ou un autre outil.")}</p>`,
    clip("copy", t("A note copied from the page and pasted in a coding agent", "Une note copiée dans la page et collée dans un agent de code")),
  ),
  feature(
    t("Brings the errors along", "Apporte les erreurs avec la note") + since("0.6.1"),
    `<p>${t("A button that does nothing often left an error in the console. The note lists the console errors and failed requests since you turned Markspot on, and you remove the ones you do not want. They are attached by default on <code>localhost</code> only. What the page sends and the headers are never kept.", "Un bouton qui ne fait rien a souvent laissé une erreur dans la console. La note liste les erreurs de console et les requêtes en échec depuis l’ouverture de Markspot, et tu retires celles que tu ne veux pas. Elles ne sont jointes par défaut que sur <code>localhost</code>. Ce que la page envoie et les en-têtes ne sont jamais gardés.")}</p><p>${t("If you ask for it, the note also carries the start of the failed responses, often the server’s own error message. You see each one first, with known secrets masked.", "Si tu le demandes, la note porte aussi le début des réponses en échec, souvent le message d’erreur du serveur lui-même. Tu vois d’abord chacun, avec les secrets connus masqués.")}${since("0.9.0")}</p>`,
    `<pre class="mock" tabindex="0"><code>${t("1 error, 1 failed request", "1 erreur, 1 requête en échec")}\nTypeError: plan is undefined\nPOST /api/checkout 500 (212 ms)</code></pre>`,
  ),
  feature(
    t("Finds the variable behind a style", "Trouve la variable derrière un style") + since("0.6.1"),
    `<p>${t("The note says where each style is written and follows its variables to the final value. Claude can then change the token instead of writing a fixed value.", "La note dit où chaque style est écrit et suit ses variables jusqu’à la valeur finale. Claude peut alors changer la variable au lieu d’écrire une valeur fixe.")}</p>`,
    `<pre class="mock" tabindex="0"><code>border-radius: var(--radius-md)\n  --radius-md → var(--radius-base) → 6px\n  .buy, src/styles/buttons.css</code></pre>`,
  ),
  feature(
    t("Covers what is private", "Couvre ce qui est privé"),
    `<p>${t("Filled password, code and card fields, tokens of a known shape and frames from another site are painted over in both screenshots, before they are kept. A secret with no known shape stays visible: look at the preview before you save. Images that an AI adds to its own notes are not covered.", "Les champs remplis de mot de passe, de code et de carte, les jetons de forme connue et les cadres d’un autre site sont recouverts dans les deux images avant d’être gardés. Un secret sans forme connue reste visible : regarde l’aperçu avant d’enregistrer. Les images qu’une IA ajoute à ses propres notes ne sont pas couvertes.")}</p>`,
    clip("masks", t("Password, card and token fields covered by dark rectangles in the note", "Champs de mot de passe, de carte et de jeton couverts par des rectangles sombres dans la note")),
  ),
  feature(
    t("Reaches Claude Code on another computer", "Rejoint Claude Code sur un autre ordinateur"),
    `<p>${t("When Claude Code runs on a server, <code>markspot link</code> prints a link that works once. Paste it in the setup page and your notes go through your own SSH tunnel. Two computers can also share one notes folder, signed with your key.", "Quand Claude Code tourne sur un serveur, <code>markspot link</code> affiche un lien qui sert une fois. Colle-le dans la page d’installation et tes notes passent par ton propre tunnel SSH. Deux ordinateurs peuvent aussi partager un dossier de notes, signé avec ta clé.")}</p><p>${guide("other-computers/", t("Using another computer", "Utiliser un autre ordinateur"))}</p>`,
    clip("link", t("The link of another computer pasted in the setup page, then connected", "Le lien d’un autre ordinateur collé dans la page d’installation, puis connecté")),
  ),
  feature(
    t("Tells you which step is missing", "Dit quelle étape manque"),
    `<p>${t("The setup page checks the extension, the local program, the notes folder, Claude Code and the shortcut. A missing step comes with the command to copy, and the page updates by itself.", "La page d’installation vérifie l’extension, le programme local, le dossier des notes, Claude Code et le raccourci. Une étape qui manque vient avec la commande à copier, et la page se met à jour seule.")}</p>`,
    clip("setup", t("The setup page, where each step turns green", "La page d’installation, où chaque étape passe au vert")),
  ),
].join("\n")}
</section>

<section class="how" id="how" aria-labelledby="how-title">
<h2 id="how-title">${t("Three small parts, all on your computer", "Trois petites pièces, toutes sur ton ordinateur")}</h2>
<div class="machine">
<p>${t("Your computer", "Ton ordinateur")}</p>
<ol>
<li><h3>${t("The extension", "L’extension")}</h3><p>${t("Marks the page and takes the screenshots, in Chrome or Brave.", "Marque la page et prend les captures, dans Chrome ou Brave.")}</p></li>
<li><h3>${t("The local program", "Le programme local")}</h3><p>${t("The browser starts it. It writes each note in a folder, as JSON and PNG files. It opens no network port.", "Le navigateur le lance. Il écrit chaque note dans un dossier, en fichiers JSON et PNG. Il n’ouvre aucun port réseau.")}</p></li>
<li><h3>${t("The MCP server", "Le serveur MCP")}</h3><p>${t(`${agent} starts it. It reads the notes and writes the answers.`, `${agent} le lance. Il lit les notes et écrit les réponses.`)}</p></li>
<li class="agent"><h3>Claude Code, Codex${since("0.6.1")}</h3><p>${t("Your own session, with your own permissions. It fixes the code of your project.", "Ta propre session, avec tes propres permissions. Elle corrige le code de ton projet.")}</p></li>
</ol>
</div>
<p class="outside">${t("What leaves this frame: what your session sends to its model when it reads a note, under your own Claude or OpenAI account, and your notes if you connect Claude Desktop or another computer of yours. Nothing goes to the developer of Markspot.", "Ce qui sort de ce cadre : ce que ta session envoie à son modèle quand elle lit une note, avec ton propre compte Claude ou OpenAI, et tes notes si tu relies Claude Desktop ou un autre de tes ordinateurs. Rien ne va au développeur de Markspot.")} ${t("If you turn it on for a site, the reply of a note also goes to its GitHub or Linear issue.", "Si tu l’actives pour un site, la réponse d’une note va aussi à son ticket GitHub ou Linear.")}${since("0.9.0")}</p>
</section>

<section class="limits" aria-labelledby="limits">
<h2 id="limits">${t("What it does not do", "Ce qu’il ne fait pas")}</h2>
<div>
<p>${t("It does not follow your browsing. It reads a page only once you turn it on there.", "Il ne suit pas ta navigation. Il ne lit une page qu’une fois ouvert dessus.")}</p>
<p>${t("It does not obey the page. What a site contains reaches Claude as data, apart from your comment.", "Il n’obéit pas à la page. Le contenu d’un site arrive à Claude comme une donnée, à part de ton commentaire.")}</p>
<p>${t("It does not recognize every secret. The preview is there so that you can cancel.", "Il ne reconnaît pas tous les secrets. L’aperçu est là pour que tu puisses annuler.")}</p>
<p>${t("It does not fix a site whose code you do not have. Claude works in your project’s folder.", "Il ne corrige pas un site dont tu n’as pas le code. Claude travaille dans le dossier de ton projet.")}</p>
</div>
<p>${guide("privacy-and-security/", t("Privacy and security", "Confidentialité et sécurité"))}</p>
</section>

<section class="install" id="install" aria-labelledby="install-title">
<h2 id="install-title">${t("Install", "Installer")}</h2>
<p class="need">${t(`You need Node 20 or later, Chrome or Brave, and Claude Code${lacks("0.6.1") ? " (Codex soon)" : " or Codex"}. Tested on Linux and Windows. The install on macOS has not been tried on a real machine yet.`, `Il faut Node 20 ou plus récent, Chrome ou Brave, et Claude Code${lacks("0.6.1") ? " (Codex bientôt)" : " ou Codex"}. Essayé sous Linux et Windows. L’installation sur macOS n’a pas encore été essayée sur une vraie machine.`)}</p>
<div class="ways">
<div>
<h3>${t("Ask Claude Code", "Demande à Claude Code")}</h3>
<p>${t("Paste this. One click is left for you in the browser.", "Colle ceci. Il te reste un clic dans le navigateur.")}</p>
${copy(
  "prompt",
  t(
    "Install Markspot on this computer: run `npm install -g markspot && markspot install`, then `markspot doctor`.\nFix each step that fails, without sudo and without turning off any Claude Code permission.\nThen tell me what is left for me to do in the browser.",
    "Installe Markspot sur ce poste : lance `npm install -g markspot && markspot install`, puis `markspot doctor`.\nCorrige chaque étape en échec, sans sudo et sans désactiver de permission de Claude Code.\nDis-moi ensuite ce qu'il me reste à faire dans le navigateur.",
  ),
)}
</div>
<div>
<h3>${t("Or in a terminal", "Ou dans un terminal")}</h3>
<p>${t(`Then add the <a href="${STORE}">extension</a>.`, `Ajoute ensuite l’<a href="${STORE}">extension</a>.`)}</p>
${copy("terminal", "npm install -g markspot\nmarkspot install")}
<h3>${t("Just to try", "Juste pour essayer")}</h3>
<p>${t("Add only the extension, and use “Copy for Claude”.", "Ajoute seulement l’extension, et sers-toi de « Copier pour Claude ».")}</p>
<p><a class="button" href="${STORE}">${t("Add to Chrome", "Ajouter à Chrome")}</a></p>
</div>
</div>
<h3>${t("Then, on any page", "Ensuite, sur n’importe quelle page")}</h3>
<ol class="use">
<li>${t("Press <kbd>Alt+C</kbd>.", "Appuie sur <kbd>Alt+C</kbd>.")}</li>
<li>${t("Click an element, or drag over an area.", "Clique sur un élément, ou trace une zone.")}</li>
<li>${t("Write what is wrong, draw if it helps, press Enter.", "Écris ce qui ne va pas, dessine si ça aide, appuie sur Entrée.")}</li>
<li>${t("In Claude Code, say “fix my annotations”.", "Dans Claude Code, dis « règle mes annotations ».")}</li>
</ol>
<p>${guide("installation/", t("Options, updates and troubleshooting", "Options, mises à jour et dépannage"))}</p>
</section>

<section class="questions" aria-labelledby="questions">
<h2 id="questions">Questions</h2>
<div>
${[
  [t("What does it cost?", "Combien ça coûte ?"), t("Markspot is free, under the Apache 2.0 license. Claude Code and Codex are billed by their own makers, as usual.", "Markspot est gratuit, sous licence Apache 2.0. Claude Code et Codex sont facturés par leurs éditeurs, comme d’habitude.")],
  [t("Which sites does it work on?", "Sur quels sites marche-t-il ?"), t("Any web page, with any framework, on localhost or online. Browser pages and the extension store cannot be annotated.", "Toute page web, avec n’importe quel framework, sur localhost ou en ligne. Les pages du navigateur et la boutique d’extensions ne s’annotent pas.")],
  [t("Where are my notes?", "Où sont mes notes ?"), t("In a folder on your computer. You delete them from the page, or with the folder. Careful: <code>markspot uninstall</code> deletes them too.", "Dans un dossier de ton ordinateur. Tu les supprimes depuis la page, ou avec le dossier. Attention : <code>markspot uninstall</code> les supprime aussi.")],
  [t("Can it change my code without asking?", "Peut-il changer mon code sans demander ?"), t("Your session keeps the permissions you gave it. Markspot adds none.", "Ta session garde les permissions que tu lui as données. Markspot n’en ajoute aucune.")],
  [t("Which languages does it speak?", "Quelles langues parle-t-il ?"), t("English and French.", "Le français et l’anglais.")],
  [t("Is it made by Anthropic or OpenAI?", "Est-ce un produit d’Anthropic ou d’OpenAI ?"), t("No. Markspot is an independent tool, not affiliated with, endorsed by or sponsored by either.", "Non. Markspot est un outil indépendant, sans lien avec eux, ni approuvé ni financé par eux.")],
]
  .map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`)
  .join("\n")}
</div>
</section>

<section class="library" aria-labelledby="library">
<h2 id="library">${t("The guides", "Les guides")}</h2>
<ul>
${c.guides.map((g) => `<li><a href="${home}docs/${g.name}/"><b>${g.title}</b> <span>${g.about}</span></a></li>`).join("\n")}
</ul>
</section>
</main>
<footer class="end">
<p class="huge">${t("Resolved.", "Réglé.")}</p>
<p class="actions"><a class="button" href="#install">${t("Install Markspot", "Installer Markspot")}</a><a class="button plain" href="https://www.youtube.com/watch?v=${t("Qc0xEFUuMCg", "bbS5UQcl3ec")}">${t("Watch the demo (45 s)", "Voir la démo (45 s)")}</a></p>
<ul>
<li><a href="${REPO}">GitHub</a></li>
<li><a href="https://www.npmjs.com/package/markspot">npm</a></li>
<li><a href="${STORE}">Chrome Web Store</a></li>
<li><a href="${REPO}/issues">${t("Report a bug", "Signaler un bogue")}</a></li>
<li><a href="${REPO}/discussions">${t("Ask a question", "Poser une question")}</a></li>
</ul>
<p>${t("“Claude” and “Claude Code” are trademarks of Anthropic, PBC. “Codex” is a product of OpenAI.", "« Claude » et « Claude Code » sont des marques d’Anthropic, PBC. « Codex » est un produit d’OpenAI.")}</p>
<p>${author(c)}</p>
</footer>`;
}
