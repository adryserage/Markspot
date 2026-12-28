// Test in its own Chrome: a note linked to a GitHub issue, with a fake gh that keeps the issue in a file.
// Off, gh never starts. On, the answer is added once, and the card shows the issue closed, commented or silent.
// Run: npm run build && npm run e2e ticket

import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { CLAUDE_CODE } from "../../src/core/model.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP!;
const BIN = process.env.MARKSPOT_FAKE_BIN;
assert.ok(BIN, "run it with npm run e2e ticket: a real gh would write on a real issue");
const STATE = join(BIN, "issue.json");
interface Issue { closed: boolean; offline: boolean; calls: number; comments: { id: string; body: string; createdAt: string; viewerDidAuthor: boolean; author: { login: string } }[] }
const FAKE_GH = `#!${process.execPath}
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(STATE)}, "utf8"));
state.calls++;
const { query, variables } = JSON.parse(fs.readFileSync(0, "utf8"));
const say = (data) => process.stdout.write("HTTP/2.0 200 OK\\nContent-Type: application/json\\r\\n\\r\\n" + JSON.stringify({ data }));
if (state.offline) {
  process.stderr.write("error connecting to api.github.com");
  process.exitCode = 1;
} else if (query.startsWith("mutation")) {
  state.comments.push({ id: "c" + state.calls, body: variables.body, createdAt: new Date().toISOString(), viewerDidAuthor: true, author: { login: "ada", id: "U_ada" } });
  say({ addComment: { subject: { id: "I" } } });
} else say({ viewer: { id: "U_ada" }, repository: { issue: { id: "I", closed: state.closed, comments: { pageInfo: { hasPreviousPage: false, startCursor: null }, nodes: state.comments } } } });
fs.writeFileSync(${JSON.stringify(STATE)} + ".tmp", JSON.stringify(state));
fs.renameSync(${JSON.stringify(STATE)} + ".tmp", ${JSON.stringify(STATE)});
`;
const issue = async () => JSON.parse(await readFile(STATE, "utf8")) as Issue;
async function change(next: Partial<Issue>): Promise<void> {
  await writeFile(`${STATE}.new`, JSON.stringify({ ...(await issue()), ...next }));
  await rename(`${STATE}.new`, STATE);
}

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Ticket</title><body style="margin:40px"><p id="un">Premier texte</p><p id="deux" style="margin-top:300px">Second texte</p>`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
const shown = async (name: string) => (await flat(dom)).some(cls(name));
const texts = async () => (await flat(dom)).map(textOf).filter(Boolean);
async function sees(text: string) {
  await until(async () => (await texts()).includes(text));
  const all = await texts();
  assert.ok(all.includes(text), `${text} not in ${all.join(" | ")}`);
}
const open = () => store.list({ urlPrefix: url, state: "open" });
async function annotate(selector: string, comment: string) {
  const box = (await page!.locator(selector).boundingBox())!;
  await page!.mouse.click(box.x + 20, box.y + 5);
  await assertTyping(page!, "the note can be typed");
  await page!.keyboard.type(comment);
  await page!.keyboard.press("Enter");
  await until(async () => (await open()).some((t) => t.annotation.comment === comment));
  return (await open()).find((t) => t.annotation.comment === comment)!.annotation;
}
async function openCard(seq: number) {
  if (await shown("card")) await click(page!, dom, button("Fermer"), "Fermer");
  const pin = (n: FlatNode, text: string) => cls("pin")(n) && text === String(seq);
  await until(async () => (await flat(dom)).some((n) => pin(n, textOf(n))));
  await click(page!, dom, pin, `pin ${seq}`);
  await until(() => shown("card"));
}
const sync = (n: FlatNode) => n.nodeName === "INPUT" && (n.attributes ?? []).includes("checkbox");
async function link(address: string) {
  await sees("Lier un ticket");
  await click(page!, dom, button("Lier un ticket"), "Lier un ticket");
  await assertTyping(page!, "the address can be typed");
  await page!.keyboard.type(address);
  await page!.keyboard.press("Enter");
}

try {
  await mkdir(BIN, { recursive: true });
  await writeFile(STATE, JSON.stringify({ closed: false, offline: false, calls: 0, comments: [] } satisfies Issue));
  await writeFile(join(BIN, "gh"), FAKE_GH, { mode: 0o755 });
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const first = await annotate("#un", "Mets ce texte en noir");
  const second = await annotate("#deux", "Trop petit");

  await openCard(first.seq);
  await link("https://github.com/ada/site/pull/42");
  await until(async () => (await texts()).some((text) => text.includes("colle l'adresse d'un ticket")));
  assert.ok((await texts()).some((text) => text.includes("colle l'adresse d'un ticket")), "another address is refused, and the card says what to paste");
  await page.keyboard.press("Escape");
  await link("https://github.com/ada/site/issues/42");
  await sees("ada/site#42");
  await openCard(second.seq);
  await link("https://github.com/ada/site/issues/42#issuecomment-3");
  await sees("ada/site#42");
  await store.resolve(second.id, "Texte agrandi.", CLAUDE_CODE);
  await until(async () => (await texts()).includes("Texte agrandi."));
  await sees("ada/site#42");
  await page.waitForTimeout(6000); // longer than the regular reading of the folder
  assert.equal((await issue()).calls, 0, "off, gh never starts");
  console.log("ok: linked, and nothing leaves while the sync is off");

  await openCard(first.seq);
  await sees("Synchroniser les notes de ce site avec leurs tickets");
  await click(page, dom, sync, "sync");
  await sees(" (ouvert)");
  assert.ok((await texts()).some((text) => text.includes("dépôt public")), "the person is told who can read");
  await store.resolve(first.id, "Couleur passée à var(--ink-900). @bob", CLAUDE_CODE);
  await sees("Réponse ajoutée au ticket.");
  await openCard(second.seq);
  await sees("Réglée avant la synchronisation, ou sur un ordinateur où la note n'est pas liée : la réponse reste ici.");
  const { comments } = await issue();
  assert.equal(comments.length, 1, "one comment, and not the one of the note resolved before");
  assert.match(comments[0]!.body, /^```text\nClaude Code: Couleur passée à var\(--ink-900\)\. @bob\n```\n\n<!-- markspot:[0-9a-f]{32} -->$/);
  console.log("ok: the answer is added once");

  const HOSTILE = `<img src=x onerror="document.title='pris'">`;
  await change({ closed: true, comments: [...comments, { id: "b1", body: "Validé, merci.", createdAt: new Date().toISOString(), viewerDidAuthor: false, author: { login: "bob" } }, { id: "b2", body: HOSTILE, createdAt: new Date().toISOString(), viewerDidAuthor: false, author: { login: "bob" } }] });
  await openCard(first.seq);
  // A ticket is read once a minute, or when it is linked. Linked again, it does not get the answer again.
  await sees("ada/site#42");
  await click(page, dom, button("Délier"), "Délier");
  await link("https://github.com/ada/site/issues/42");
  await sees(" (fermé)");
  await sees("bob : Validé, merci.");
  await sees(`bob : ${HOSTILE}`);
  assert.equal((await flat(dom)).filter((n) => n.nodeName === "IMG").length, 0, "a comment is text");
  assert.equal(await page.title(), "Ticket");
  await sees("Réponse ajoutée au ticket.");
  assert.equal((await issue()).comments.length, 3, "still one comment from Markspot");
  const note = (await store.get(first.id))!;
  assert.ok(note.resolution && !JSON.stringify(note).includes("Validé"), "the note has not changed");
  console.log("ok: the card shows the ticket closed and commented");

  await change({ offline: true });
  await click(page, dom, button("Rouvrir"), "Rouvrir");
  await until(async () => (await open()).some((t) => t.annotation.id === first.id));
  await store.resolve(first.id, "Encore plus noir.", CLAUDE_CODE);
  await openCard(first.seq);
  await sees("Encore plus noir.");
  await sees("La réponse n'est pas encore sur le ticket.");
  await sees("GitHub ne répond pas. Ta note marche comme d'habitude.");
  assert.equal((await issue()).comments.length, 3);
  assert.deepEqual(requests.filter((address) => /github|linear/.test(address)), [], "the page and the extension ask GitHub nothing");
  await click(page, dom, button("Délier"), "Délier");
  await sees("Lier un ticket");
  console.log("ticket test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
}
