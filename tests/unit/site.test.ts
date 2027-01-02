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
  const [, store, described] = /Chrome Web Store is (\S+); the guides describe version (\S+)\.\n/.exec(await readFile(join(dir, "llms.txt"), "utf8"))!;
  assert.equal(described, published);
  // The pages say it only while the store serves another version.
  const notices = [...pages.values()].flatMap((html) => /These pages describe version (\S+)\. /.exec(html)?.[1] ?? []);
  assert.deepEqual([...new Set(notices)], store === published ? [] : [published]);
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

test("each page has its own title and description, of a length a search engine can show", () => {
  const seen = new Map<string, string>();
  for (const [file, html] of pages) {
    if (file === "404.html") continue;
    const title = /<title>(.*?)<\/title>/.exec(html)![1]!;
    const description = /<meta name="description" content="(.*?)">/.exec(html)![1]!;
    assert.match(title, /Markspot/, file);
    assert.ok(title.length <= 65, `${file}: title of ${title.length} characters`);
    assert.ok(description.length >= 70 && description.length <= 170, `${file}: description of ${description.length} characters`);
    for (const text of [title, description]) {
      const key = `${file.startsWith("fr/")} ${text}`;
      assert.equal(seen.get(key), undefined, `${file}: same text as another page`);
      seen.set(key, file);
    }
  }
});

test("the 404 page does not claim the address of the home page", () => {
  assert.doesNotMatch(pages.get("404.html")!, /rel="(canonical|alternate)"|og:url/);
  assert.match(pages.get("index.html")!, /rel="canonical"/);
});

test("the structured data of the home page is valid JSON and says what the page shows", () => {
  for (const file of ["index.html", "fr/index.html"]) {
    const html = pages.get(file)!;
    const data = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!);
    assert.equal(data["@type"], "SoftwareApplication");
    assert.ok(html.includes(`<link rel="canonical" href="${data.url}">`));
    assert.ok(html.includes(`<meta name="description" content="${data.description}">`));
    for (const link of data.sameAs) assert.ok(html.includes(`href="${link}"`), link);
  }
});

test("llms.txt leads to every guide, in both languages", async () => {
  const text = await readFile(join(dir, "llms.txt"), "utf8");
  const guides = [...text.matchAll(/raw\.githubusercontent\.com\/adryserage\/Markspot\/main\/(\S+?)\)/g)].map((m) => m[1]!);
  assert.equal(guides.length, [...pages.keys()].filter((file) => file.includes("docs/")).length);
  for (const file of guides) await readFile(file);
});
