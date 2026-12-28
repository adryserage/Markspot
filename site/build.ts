// Builds the website in site/dist: the landing page and the guides, in English and in French.
//   node site/build.ts [dir]
// Every link between pages is relative, so the site works at any address.
// .github/workflows/site.yml publishes it on GitHub Pages.

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { build } from "esbuild";
import { Marked } from "marked";
import { author, landing } from "./landing.ts";

export const SITE = "https://adryserage.github.io/Markspot/";
const REPO = "https://github.com/adryserage/Markspot";
const LANGS = ["en", "fr"] as const;
export type Lang = (typeof LANGS)[number];

/** The guides, in the order of the menu. The name is the address: docs/<name>/. */
const GUIDES = [
  { name: "installation", file: "docs/installation", en: ["Installation", "Install, update, uninstall, and what to do when a step fails."], fr: ["Installation", "Installer, mettre à jour, désinstaller, et que faire quand une étape échoue."] },
  { name: "features", file: "docs/features", en: ["Features", "Every button on the page, every option and every command."], fr: ["Fonctions", "Chaque bouton de la page, chaque option et chaque commande."] },
  { name: "sending-notes", file: "docs/sending-notes", en: ["Sending notes", "How a session receives your notes, and how an AI can review a site."], fr: ["Envoyer les notes", "Comment une session reçoit tes notes, et comment une IA audite un site."] },
  { name: "other-computers", file: "docs/other-computers", en: ["Another computer", "When the browser and Claude Code are not on the same computer."], fr: ["Un autre ordinateur", "Quand le navigateur et Claude Code ne sont pas sur le même ordinateur."] },
  { name: "privacy-and-security", file: "docs/privacy-and-security", en: ["Privacy and security", "What is kept, what is covered, and what is not protected."], fr: ["Confidentialité et sécurité", "Ce qui est gardé, ce qui est couvert et ce qui n’est pas protégé."] },
  { name: "privacy-policy", file: "PRIVACY", en: ["Privacy policy", "The full policy of the extension and of the npm package."], fr: ["Politique de confidentialité", "La politique complète de l’extension et du paquet npm."] },
  { name: "security-policy", file: "SECURITY", en: ["Security policy", "How to report a vulnerability, and the trust model."], fr: ["Politique de sécurité", "Signaler une faille, et le modèle de confiance."] },
  { name: "design-notes", file: "docs/conception", en: ["Design notes", "Why Markspot is built this way."], fr: ["Notes de conception", "Pourquoi Markspot est construit ainsi."] },
  { name: "contributing", file: "CONTRIBUTING", en: ["Contributing", "Report a bug, propose an idea, build from a clone."], fr: ["Contribuer", "Signaler un bogue, proposer une idée, construire depuis un clone."] },
  { name: "changelog", file: "CHANGELOG", en: ["Changelog", "What changed in each version."], fr: ["Journal des changements", "Ce qui a changé dans chaque version."] },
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

function page(c: Context, path: string, kind: "home" | "guide", title: string, about: string, body: string): string {
  const { t, root, home } = c;
  const address = (lang: Lang) => `${SITE}${lang === "fr" ? "fr/" : ""}${path}`;
  const other = c.lang === "fr" ? "en" : "fr";
  // French puts a space inside its quotes and before "?": a line never breaks there.
  if (c.lang === "fr") body = body.replace(/« /g, "«\u00a0").replace(/ ([»?])/g, "\u00a0$1");
  return `<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(about)}">
<meta name="theme-color" content="#f2ff3a">
<link rel="canonical" href="${address(c.lang)}">
${LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${address(l)}">`).join("\n")}
<link rel="alternate" hreflang="x-default" href="${address("en")}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(about)}">
<meta property="og:url" content="${address(c.lang)}">
<meta property="og:image" content="${SITE}assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${root}assets/icon.svg" type="image/svg+xml">
<link rel="preload" href="${root}assets/atkinson-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}assets/style.css">
<script src="${root}assets/page.js" defer></script>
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
<a class="lang" href="${root}${other === "fr" ? "fr/" : ""}${path}" lang="${other}" hreflang="${other}" aria-label="${other === "fr" ? "Français" : "English"}">${other.toUpperCase()}</a>
<a class="get" href="${home}#install">${t("Install", "Installer")}</a>
</header>
${body}
</body>
</html>
`;
}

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
</ul></details></nav>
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
          "A free, open source browser extension. Mark a spot on a web page and leave a note: Claude Code finds the source file, fixes it and answers on the page.",
          "Une extension de navigateur libre et gratuite. Marque un endroit d’une page et laisse une note : Claude Code trouve le fichier source, le corrige et répond dans la page.",
        ),
        landing(c),
      ),
    );
    for (const g of GUIDES) {
      const file = fileOf(g.file, lang);
      const markdown = await readFile(file, "utf8");
      await add(`docs/${g.name}/`, (c) => {
        const { html, toc } = render(markdown, file, c.root);
        return page(c, `docs/${g.name}/`, "guide", `${g[lang][0]} · Markspot`, g[lang][1], guidePage(c, g.name, html, toc, file));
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
  const missing: Context = { lang: "en", t: (en) => en, root: SITE, home: SITE, guides: [], version, store };
  await write("404.html", page(missing, "", "guide", "Page not found · Markspot", "This page does not exist.", `<main id="main" class="lost"><h1>Nothing to mark here.</h1><p>This page does not exist. <a href="${SITE}">Go to the home page</a>, or <a href="${SITE}docs/installation/">read the guides</a>.</p></main>`));
}

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? "site/dist");
  await buildSite(out);
  console.log(`built the website in ${out}`);
}
