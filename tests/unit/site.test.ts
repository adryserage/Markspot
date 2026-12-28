import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildSite, SITE, slug } from "../../site/build.ts";
import { landing } from "../../site/landing.ts";

let dir = "";
let files = new Set<string>();
const pages = new Map<string, string>();

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "markspot-site-"));
  await buildSite(dir);
  const all = await readdir(dir, { recursive: true });
  files = new Set(all.map((file) => file.replaceAll("\\", "/")));
  for (const file of files) if (file.endsWith(".html")) pages.set(file, await readFile(join(dir, file), "utf8"));
});
after(() => rm(dir, { recursive: true, force: true }));

test("every link and image of the site leads to a file, and every anchor to an element", () => {
  const broken: string[] = [];
  for (const [file, html] of pages) {
    for (const [, link = ""] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = new URL(link, SITE + file);
      if (!url.href.startsWith(SITE)) continue;
      let path = url.pathname.slice(new URL(SITE).pathname.length);
      if (path === "" || path.endsWith("/")) path += "index.html";
      const anchor = decodeURIComponent(url.hash.slice(1));
      if (!files.has(path) || (anchor && !pages.get(path)?.includes(`id="${anchor}"`))) broken.push(`${file}: ${link}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("each page exists in both languages, with the same headings", () => {
  const shape = (html = "") => [...html.matchAll(/<(h[1-4]|details|figure)\b/g)].map((m) => m[1]);
  const english = [...pages.keys()].filter((file) => !file.startsWith("fr/") && file !== "404.html");
  assert.ok(english.length > 10);
  for (const file of english) assert.deepEqual(shape(pages.get(`fr/${file}`)), shape(pages.get(file)), file);
});

test("the pages describe the last published version, not the one being prepared", async () => {
  const published = /^## (\S+) \(\d{4}-/m.exec(await readFile("CHANGELOG.md", "utf8"))![1];
  const described = [...pages.values()].flatMap((html) => /These pages describe version (\S+)\. /.exec(html)?.[1] ?? []);
  assert.deepEqual([...new Set(described)], [published]);
});

test("a heading gets the anchor GitHub gives it", () => {
  assert.equal(slug("After an update to 0.6.0 or later"), "after-an-update-to-060-or-later");
  assert.equal(slug("Two machines, one notes folder"), "two-machines-one-notes-folder");
  assert.equal(slug("La version d&#39;essai"), "la-version-dessai");
});

test("the home page marks what the extension of the Chrome Web Store does not have yet", () => {
  const home = (store: string) => landing({ lang: "en", t: (en) => en, root: "./", home: "./", guides: [], version: "0.10.0", store });
  assert.match(home("0.6.0"), /Takes your reply, or your question <span class="soon">Coming soon/);
  assert.match(home("0.6.0"), /\(Codex soon\)/);
  assert.doesNotMatch(home("0.6.0"), /Claude Code or Codex/);
  const excerpts = /(known secrets masked\.) <span class="soon">Coming soon<\/span>/;
  const ticket = /(GitHub or Linear issue\.) <span class="soon">Coming soon<\/span>/;
  for (const store of ["0.6.1", "0.7.0", "0.9.0", "0.10.0"]) {
    // The excerpts and the tickets come with 0.9.0: until then, they are the only ones marked.
    const late = ["0.6.1", "0.7.0"].includes(store);
    for (const mark of [excerpts, ticket]) assert.equal(mark.test(home(store)), late, `${store} ${mark}`);
    assert.doesNotMatch(home(store).replace(excerpts, "$1").replace(ticket, "$1"), /soon/i, store);
    assert.match(home(store), /Claude Code or Codex/);
  }
});
