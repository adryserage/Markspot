// Builds the website in site/dist: the landing page and the guides, in English and in French.
//   node site/build.ts [dir]
// Every link between pages is relative, so the site works at any address.
// .github/workflows/site.yml publishes it on GitHub Pages.

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { build } from "esbuild";
import { Marked } from "marked";
import { author, landing, STORE } from "./landing.ts";

export const SITE = "https://adryserage.github.io/Markspot/";
const REPO = "https://github.com/adryserage/Markspot";
const PITCH = "A free, open source extension for Chrome and Brave. Annotate a spot on a web page: Claude Code finds the source file, fixes it and answers on the page.";
const LANGS = ["en", "fr"] as const;
export type Lang = (typeof LANGS)[number];

/**
 * The guides, in the order of the menu. The name is the address: docs/<name>/.
 * For each language: the name in the menu, the line under it on the home page, then the title and the description for search engines.
 */
const GUIDES = [
  {
    name: "installation",
    file: "docs/installation",
    en: ["Installation", "Install, update, uninstall, and what to do when a step fails.", "Install Markspot with Claude Code", "Install Markspot from one Claude Code prompt, the plugin or a terminal. How to update it, uninstall it, and what to do when a step fails."],
    fr: ["Installation", "Installer, mettre à jour, désinstaller, et que faire quand une étape échoue.", "Installer Markspot avec Claude Code", "Installe Markspot avec une consigne à Claude Code, le plugin ou un terminal. Comment le mettre à jour, le désinstaller, et que faire quand une étape échoue."],
  },
  {
    name: "features",
    file: "docs/features",
    en: ["Features", "Every button on the page, every option and every command.", "Features: annotate a web page for Claude Code", "Everything Markspot does: annotate an element or an area, draw on the screenshot, send the notes to Claude Code, follow the answers, with every option and command."],
    fr: ["Fonctions", "Chaque bouton de la page, chaque option et chaque commande.", "Fonctions : annoter une page web pour Claude Code", "Tout ce que fait Markspot : annoter un élément ou une zone, dessiner sur la capture, envoyer les notes à Claude Code et suivre les réponses, option par option."],
  },
  {
    name: "sending-notes",
    file: "docs/sending-notes",
    en: ["Sending notes", "How a session receives your notes, and how an AI can review a site.", "Send page notes to a Claude Code session", "How a Claude Code session receives the notes you leave on a web page, and how Claude Desktop can review a site and send its own notes."],
    fr: ["Envoyer les notes", "Comment une session reçoit tes notes, et comment une IA audite un site.", "Envoyer les notes d’une page à Claude Code", "Comment une session Claude Code reçoit les notes laissées sur une page web, et comment Claude Desktop audite un site et envoie ses propres notes."],
  },
  {
    name: "other-computers",
    file: "docs/other-computers",
    en: ["Another computer", "When the browser and Claude Code are not on the same computer.", "Annotate pages with Claude Code on another computer", "Your browser is on one computer and Claude Code on another, such as a server? Connect them with a link through SSH, or with a shared notes folder."],
    fr: ["Un autre ordinateur", "Quand le navigateur et Claude Code ne sont pas sur le même ordinateur.", "Annoter avec Claude Code sur un autre ordinateur", "Ton navigateur est sur un ordinateur et Claude Code sur un autre, par exemple un serveur ? Relie-les par un lien à travers SSH, ou par un dossier de notes partagé."],
  },
  {
    name: "privacy-and-security",
    file: "docs/privacy-and-security",
    en: ["Privacy and security", "What is kept, what is covered, and what is not protected.", "Privacy and security", "What Markspot keeps on your computer, what it covers in the screenshots of your notes, and what it does not protect."],
    fr: ["Confidentialité et sécurité", "Ce qui est gardé, ce qui est couvert et ce qui n’est pas protégé.", "Confidentialité et sécurité", "Ce que Markspot garde sur ton ordinateur, ce qu’il couvre dans les captures de tes notes et ce qu’il ne protège pas."],
  },
  {
    name: "privacy-policy",
    file: "PRIVACY",
    en: ["Privacy policy", "The full policy of the extension and of the npm package.", "Privacy policy", "The full privacy policy of the Markspot browser extension and of the markspot npm package."],
    fr: ["Politique de confidentialité", "La politique complète de l’extension et du paquet npm.", "Politique de confidentialité", "La politique de confidentialité complète de l’extension de navigateur Markspot et du paquet npm markspot."],
  },
  {
    name: "security-policy",
    file: "SECURITY",
    en: ["Security policy", "How to report a vulnerability, and the trust model.", "Security policy", "How to report a vulnerability in Markspot in private, and the trust model of the extension and its local program."],
    fr: ["Politique de sécurité", "Signaler une faille, et le modèle de confiance.", "Politique de sécurité", "Comment signaler en privé une faille de Markspot, et le modèle de confiance de l’extension et de son programme local."],
  },
  {
    name: "design-notes",
    file: "docs/conception",
    en: ["Design notes", "Why Markspot is built this way.", "Design notes", "Why Markspot is built this way: native messaging, signed notes, the MCP server, and what has changed since the first design."],
    fr: ["Notes de conception", "Pourquoi Markspot est construit ainsi.", "Notes de conception", "Pourquoi Markspot est construit ainsi : native messaging, notes signées, serveur MCP, et ce qui a changé depuis la première conception."],
  },
  {
    name: "contributing",
    file: "CONTRIBUTING",
    en: ["Contributing", "Report a bug, propose an idea, build from a clone.", "Contributing", "How to report a bug in Markspot, propose an idea, or build the extension and the local program from a clone."],
    fr: ["Contribuer", "Signaler un bogue, proposer une idée, construire depuis un clone.", "Contribuer", "Comment signaler un bogue de Markspot, proposer une idée, ou construire l’extension et le programme local depuis un clone."],
  },
  {
    name: "changelog",
    file: "CHANGELOG",
    en: ["Changelog", "What changed in each version.", "Changelog", "What changed in each version of the Markspot browser extension and of its npm package."],
    fr: ["Journal des changements", "Ce qui a changé dans chaque version.", "Journal des changements", "Ce qui a changé dans chaque version de l’extension de navigateur Markspot et de son paquet npm."],
  },
] as const;

export interface Context {
  lang: Lang;
  /** Picks the text of the page's language. */
  t: (en: string, fr: string) => string;
  /** Relative path from the page to the root of the site. */
  root: string;
  /** Relative path from the page to the home page of its language. */
  home: string;
  guides: { name: string; title: string; about: string }[];
  /** The version these pages describe, and the one the Chrome Web Store serves: it can stay behind. */
  version: string;
  store: string;
}

export const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The anchor GitHub gives to a heading, so that the links of the documents keep working. */
export const slug = (text: string) => text.toLowerCase().replace(/<[^>]*>|&[a-z#\d]+;/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

const fileOf = (file: string, lang: Lang) => `${file}${lang === "fr" ? ".fr" : ""}.md`;

/** Where a link of a document goes on the site, or on GitHub when the site does not have the file. */
function target(href: string, from: string, root: string): string {
  if (/^([a-z]+:|#)/i.test(href)) return href;
  const [path = "", hash] = href.split("#");
  const file = posix.join(posix.dirname(from), path);
  const anchor = hash ? `#${hash}` : "";
  const readme = /^README(\.fr)?\.md$/.exec(file);
  if (readme) return `${root}${readme[1] ? "fr/" : ""}${hash === "install" || hash === "installer" ? "#install" : anchor}`;
  for (const lang of LANGS) {
    const guide = GUIDES.find((g) => fileOf(g.file, lang) === file);
    if (guide) return `${root}${lang === "fr" ? "fr/" : ""}docs/${guide.name}/${anchor}`;
  }
  return `${REPO}/blob/main/${file}${anchor}`;
}

function render(markdown: string, from: string, root: string) {
  const toc: { id: string; html: string; depth: number }[] = [];
  const seen = new Map<string, number>();
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const base = slug(html);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        if (depth === 2 || depth === 3) toc.push({ id, html, depth });
        return depth === 1 ? `<h1>${html}</h1>\n` : `<h${depth} id="${id}"><a href="#${id}">${html}</a></h${depth}>\n`;
      },
      link({ href, tokens }) {
        return `<a href="${escape(target(href, from, root))}">${this.parser.parseInline(tokens)}</a>`;
      },
      // A wide table scrolls inside its own box, which the keyboard can reach.
      table(token) {
        const row = (cells: typeof token.header, tag: string) => `<tr>${cells.map((c) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`).join("")}</tr>`;
        return `<div class="table" tabindex="0"><table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((r) => row(r, "td")).join("")}</tbody></table></div>\n`;
      },
    },
  });
  // The second paragraph links to the other language and to the README: the page has its own menu for that.
  const html = marked.parse(markdown.replace(/^(Français|English)\s?:.*\n/m, ""), { async: false });
  return { html, toc };
}

const icon = `<svg viewBox="0 0 128 128" aria-hidden="true"><rect x="16" y="16" width="96" height="96" rx="22" fill="#151821"/><rect x="47" y="52" width="50" height="40" rx="4" fill="none" stroke="#fff" stroke-width="5" stroke-dasharray="9 7"/><circle cx="47" cy="52" r="16" fill="#f2ff3a" stroke="#151821" stroke-width="5"/></svg>`;

/** What the home page says, for search engines: a free extension, its author, its other addresses. */
const about = (c: Context, description: string) =>
  JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Markspot",
    description,
    url: `${SITE}${c.lang === "fr" ? "fr/" : ""}`,
    image: `${SITE}assets/og.png`,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux, Windows",
    browserRequirements: "Chrome, Brave",
    offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    author: { "@type": "Person", name: "Adryan Serage", url: "https://adryanserage.ca/" },
    sameAs: [REPO, STORE, "https://www.npmjs.com/package/markspot"],
  }).replace(/</g, "\\u003c");

/** Without a path, the page has no address of its own: the 404 page. */
function page(c: Context, path: string | undefined, kind: "home" | "guide", title: string, description: string, body: string): string {
  const { t, root, home } = c;
  const address = (lang: Lang) => `${SITE}${lang === "fr" ? "fr/" : ""}${path ?? ""}`;
  const other = c.lang === "fr" ? "en" : "fr";
  // French puts a space inside its quotes and before "?": a line never breaks there.
  if (c.lang === "fr") body = body.replace(/« /g, "«\u00a0").replace(/ ([»?])/g, "\u00a0$1");
  return `<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
<meta name="theme-color" content="#f2ff3a">
${/* Search Console checks this tag again and again: keep it. */ kind === "home" ? `<meta name="google-site-verification" content="Hnlv6AIc2TUtuFYbp9LjUqxGbgZAIQDmTcTB-JIkxtY">\n` : ""}${path === undefined ? "" : `<link rel="canonical" href="${address(c.lang)}">
${LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${address(l)}">`).join("\n")}
<link rel="alternate" hreflang="x-default" href="${address("en")}">
<meta property="og:url" content="${address(c.lang)}">
`}<meta property="og:type" content="website">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:site_name" content="Markspot">
<meta property="og:locale" content="${t("en_US", "fr_CA")}">
<meta property="og:image" content="${SITE}assets/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${t("A typo in a large heading, marked with a numbered pin", "Une faute de frappe dans un grand titre, marquée d’une pastille numérotée")}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${root}assets/icon.svg" type="image/svg+xml">
<link rel="preload" href="${root}assets/atkinson-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${root}assets/atkinson-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}assets/style.css">
<script src="${root}assets/page.js" defer></script>${kind === "home" ? `\n<script type="application/ld+json">${about(c, description)}</script>` : ""}
</head>
<body class="${kind}">
<a class="skip" href="#main">${t("Skip to content", "Aller au contenu")}</a>
<header class="bar">
<a class="logo" href="${home}">${icon}Markspot</a>
<nav aria-label="${t("Main", "Principal")}">
<a href="${home}#features">${t("Features", "Fonctions")}</a>
<a href="${home}#how">${t("How it works", "Fonctionnement")}</a>
<a href="${home}docs/installation/"${kind === "guide" ? ' aria-current="true"' : ""}>Docs</a>
<a href="${REPO}">GitHub</a>
</nav>
<a class="lang" href="${root}${other === "fr" ? "fr/" : ""}${path ?? ""}" lang="${other}" hreflang="${other}" aria-label="${other === "fr" ? "Français" : "English"}">${other.toUpperCase()}</a>
<a class="get" href="${home}#install">${t("Install", "Installer")}</a>
</header>
${body}
</body>
</html>
`;
}

/** On a small screen, the open list would push the text a whole screen down. It folds before the first paint, so that nothing moves. */
const FOLD = `<script>if (matchMedia("(max-width: 860px)").matches) document.currentScript.previousElementSibling.open = false</script>`;

function guidePage(c: Context, name: string, html: string, toc: ReturnType<typeof render>["toc"], file: string): string {
  const { t, home } = c;
  const notice = c.version !== c.store
    ? `<p class="notice">${t(
        `These pages describe version ${c.version}. The extension in the Chrome Web Store is version ${c.store}: some of what you read here is not in it yet. The <a href="${home}docs/changelog/">changelog</a> says what ${c.version} adds.`,
        `Ces pages décrivent la version ${c.version}. L’extension du Chrome Web Store est la ${c.store} : elle n’a pas encore tout ce que tu lis ici. Le <a href="${home}docs/changelog/">journal des changements</a> dit ce que la ${c.version} ajoute.`,
      )}</p>`
    : "";
  const inPage = toc.map((h) => `<li class="d${h.depth}"><a href="#${h.id}">${h.html}</a></li>`).join("");
  return `<div class="docs">
<nav class="guides" aria-label="Documentation"><details open><summary>Documentation</summary><ul>
${c.guides.map((g) => `<li><a href="${home}docs/${g.name}/"${g.name === name ? ' aria-current="page"' : ""}>${g.title}</a></li>`).join("\n")}
</ul></details>${FOLD}</nav>
<main id="main">
${notice}
<article>
${html}
</article>
<p class="edit"><a href="${REPO}/blob/main/${file}">${t("See this page on GitHub", "Voir cette page sur GitHub")}</a> · ${author(c)}</p>
</main>
${toc.length > 1 ? `<nav class="toc" aria-label="${t("On this page", "Dans cette page")}"><p>${t("On this page", "Dans cette page")}</p><ul>${inPage}</ul></nav>` : ""}
</div>`;
}

export async function buildSite(out: string): Promise<void> {
  const read = async (file: string, version: RegExp) => {
    const found = version.exec(await readFile(file, "utf8"))?.[1];
    if (!found) throw new Error(`no version in ${file}`);
    return found;
  };
  const version = await read("CHANGELOG.md", /^## (\d\S*) \(\d/m); // dated: published
  const store = await read("CHROMEWEBSTORE.md", /Version published on the Chrome Web Store: (\d+\.\d+\.\d+)/);
  const addresses: string[] = [];
  const write = async (path: string, text: string) => {
    const file = join(out, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };

  for (const lang of LANGS) {
    const t = (en: string, fr: string) => (lang === "fr" ? fr : en);
    const guides = GUIDES.map((g) => ({ name: g.name, title: g[lang][0], about: g[lang][1] }));
    const prefix = lang === "fr" ? "fr/" : "";
    const add = async (path: string, make: (c: Context) => string) => {
      const up = (p: string) => "../".repeat(p.split("/").length - 1) || "./";
      await write(`${prefix}${path}index.html`, make({ lang, t, root: up(prefix + path), home: up(path), guides, version, store }));
      addresses.push(`${SITE}${prefix}${path}`);
    };
    await add("", (c) =>
      page(
        c,
        "",
        "home",
        t("Markspot: click what is wrong on a page, Claude Code fixes it", "Markspot : clique sur ce qui cloche, Claude Code le corrige"),
        t(
          PITCH,
          "Une extension libre et gratuite pour Chrome et Brave. Annote un endroit d’une page : Claude Code trouve le fichier source, le corrige et répond dans la page.",
        ),
        landing(c),
      ),
    );
    for (const g of GUIDES) {
      const file = fileOf(g.file, lang);
      const markdown = await readFile(file, "utf8");
      await add(`docs/${g.name}/`, (c) => {
        const { html, toc } = render(markdown, file, c.root);
        return page(c, `docs/${g.name}/`, "guide", `${g[lang][2]}${g[lang][2].includes("Markspot") ? "" : " · Markspot"}`, g[lang][3], guidePage(c, g.name, html, toc, file));
      });
    }
  }

  const assets = join(out, "assets");
  await mkdir(assets, { recursive: true });
  await build({ entryPoints: ["site/page.ts", "site/style.css"], outdir: assets, bundle: true, minify: true, target: "es2022", external: ["*.woff2"], logLevel: "error" });
  const fonts = "node_modules/@fontsource";
  await Promise.all([
    copyFile(`${fonts}/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2`, join(assets, "atkinson-400.woff2")),
    copyFile(`${fonts}/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2`, join(assets, "atkinson-700.woff2")),
    copyFile(`${fonts}/atkinson-hyperlegible-mono/files/atkinson-hyperlegible-mono-latin-400-normal.woff2`, join(assets, "atkinson-mono.woff2")),
    // The SIL OFL license requires its text to come with every copy of the fonts.
    copyFile(`${fonts}/atkinson-hyperlegible/LICENSE`, join(assets, "OFL.txt")),
    copyFile("site/og.png", join(assets, "og.png")),
    writeFile(join(assets, "icon.svg"), icon.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')),
    ...["demo", "clips/whole-site", "clips/review", "clips/copy", "clips/masks", "clips/link", "clips/setup"].flatMap((clip) =>
      ["", ".fr"].map((l) => copyFile(`docs/${clip}${l}.gif`, join(assets, `${posix.basename(clip)}${l}.gif`))),
    ),
  ]);
  await write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${addresses.map((a) => `<url><loc>${a}</loc></url>`).join("")}</urlset>\n`);
  // The guides as Markdown, for the AI tools that read llms.txt.
  const raw = "https://raw.githubusercontent.com/adryserage/Markspot/main";
  await write(
    "llms.txt",
    `# Markspot\n\n> ${PITCH}\n\nMarkspot is not affiliated with Anthropic or OpenAI. The version published on the Chrome Web Store is ${store}; the guides describe version ${version}.\n\n${LANGS.map(
      (lang) => `## ${lang === "fr" ? "Guides en français" : "Guides"}\n\n${GUIDES.map((g) => `- [${g[lang][0]}](${raw}/${fileOf(g.file, lang)}): ${g[lang][3]}`).join("\n")}`,
    ).join("\n\n")}\n\n## Links\n\n- [Website](${SITE})\n- [Source code](${REPO})\n- [Chrome Web Store](${STORE})\n`,
  );
  const missing: Context = { lang: "en", t: (en) => en, root: SITE, home: SITE, guides: [], version, store };
  await write("404.html", page(missing, undefined, "guide", "Page not found · Markspot", "This page does not exist.", `<main id="main" class="lost"><h1>Nothing to mark here.</h1><p>This page does not exist. <a href="${SITE}">Go to the home page</a>, or <a href="${SITE}docs/installation/">read the guides</a>.</p></main>`));
}

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? "site/dist");
  await buildSite(out);
  console.log(`built the website in ${out}`);
}
