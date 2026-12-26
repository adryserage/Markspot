// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the card of a note Claude resolved. The diff is text, a
// long one is cut, the capture "after" comes once the page is reloaded, and a request to undo goes to the
// session that made the fix, whose refusal shows in the card. Needs the local program.
// Run: npm run build && node tests/e2e/resolved-card.e2e.ts

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { button, classes, click, flat, isVisible, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const [RED, GREEN] = ["rgb(230, 0, 0)", "rgb(0, 200, 0)"];
let color = RED;
// The page fades everything: the overlay must still be gone from the capture. The password must be covered in it.
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Carte</title><style>* { transition: all 1s }</style><body style="margin:40px">
    <div id="carte" style="width:${color === RED ? 420 : 300}px;height:120px;background:${color}"><input type="password" value="x" style="margin:40px;background:#f0f"></div>
    <p id="texte" style="margin-top:300px">Un texte sans changement</p>`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const root = await mkdtemp(join(tmpdir(), "markspot-card-"));
const cwd = join(root, `boutique-${process.pid}`);
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
const session = new Client({ name: "resolved-card", version: "1.0.0" });
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
const shown = async (name: string) => (await flat(dom)).some(cls(name));
const texts = async () => (await flat(dom)).map(textOf).filter(Boolean);
const attribute = (n: FlatNode, name: string) => n.attributes?.[n.attributes.indexOf(name) + 1] ?? "";
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await session.callTool({ name, arguments: args }, { timeout: 60_000 });
  assert.ok(!result.isError, JSON.stringify(result.content));
  return result;
};
const open = async () => (await store.list({ urlPrefix: url, state: "open" }));
async function annotate(selector: string, comment: string) {
  const box = (await page!.locator(selector).boundingBox())!;
  await page!.mouse.click(box.x + box.width - 5, box.y + 5);
  await until(() => shown("composer"));
  await page!.waitForTimeout(400);
  await page!.keyboard.type(comment);
  await page!.keyboard.press("Enter");
  await until(async () => (await open()).some((t) => t.annotation.comment === comment));
  return (await open()).find((t) => t.annotation.comment === comment)!.annotation;
}
const pin = (seq: number) => (n: FlatNode, text: string) => cls("pin")(n) && text === String(seq);
async function openCard(seq: number) {
  await click(page!, dom, pin(seq), `pin ${seq}`);
  await until(() => shown("card"));
  await page!.waitForTimeout(700);
}
const close = () => click(page!, dom, button("Fermer"), "Fermer");
const afterKeys = () => inExtension<string[]>(CDP_URL, `chrome.storage.local.getKeys().then((keys) => keys.filter((k) => k.startsWith("after:")))`);

try {
  const HOSTILE = `<img src=x onerror="document.title='pris'">`;
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src/Carte.html"), `${HOSTILE}\n`);
  await writeFile(join(cwd, "src/longue.css"), "x");
  await session.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("dist/cli.js"), "mcp"], cwd, env: { ...(process.env as Record<string, string>), MARKSPOT_CHANNEL: "", MARKSPOT_BYPASS: "0" } }));

  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const card = await annotate("#carte", "Mets la carte en vert");
  const plain = await annotate("#texte", "Texte trop petit");

  const added = Array.from({ length: 230 }, (_, i) => `+ligne ${i}`);
  await call("markspot_resolve_annotation", {
    id: card.id,
    reply: "Carte en vert.",
    changes: [
      { path: "src/Carte.html", diff: `--- /home/ada/Carte.html\n+++ /home/ada/Carte.html\n@@ -1 +1 @@\n-<b>avant</b>\n+${HOSTILE}` },
      { path: "src/longue.css", diff: ["--- /dev/null", "+++ b/src/longue.css", "@@ -0,0 +1,230 @@", ...added].join("\n") },
    ],
  });
  await call("markspot_resolve_annotation", { id: plain.id, reply: "Texte agrandi." });
  await until(async () => (await flat(dom)).filter((n) => cls("pin")(n) && classes(n).includes("resolved")).length === 2);

  // Before the reload, the page may still show the old code: no capture "after".
  await openCard(card.seq);
  assert.equal(await shown("compare"), false, "a capture was taken before the reload");
  assert.deepEqual(await afterKeys(), []);
  assert.ok(await shown("preview"), "the capture before is still there");
  const nodes = await flat(dom);
  const lines = nodes.map(textOf);
  assert.ok(lines.includes(`+${HOSTILE}\n`), "the diff shows its HTML as text");
  assert.equal(nodes.filter((n) => n.nodeName === "IMG").length, 0, "the diff created an element");
  assert.equal(await page.title(), "Carte", "the diff ran a script");
  assert.ok(lines.includes("src/Carte.html") && lines.includes("+1 −1") && lines.includes("+230 −0"), lines.join("|"));
  assert.ok(!lines.join().includes("/home/ada"), "the headers of the diff are gone");
  // 231 lines, header of the hunk included: the 200 first show.
  assert.ok(lines.includes("+ligne 198\n") && !lines.includes("+ligne 199\n"));
  assert.ok(lines.includes("31 lignes cachées"));
  assert.ok(lines.includes("Annuler ce changement"));
  await close();
  await openCard(plain.seq);
  assert.ok((await texts()).includes("Texte agrandi."), "a note without changes keeps its card");
  assert.equal((await shown("changes")) || (await texts()).includes("Annuler ce changement"), false);
  await close();
  console.log("ok: the diff is text, cut at 200 lines; a note without changes keeps its card");

  color = GREEN;
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await afterKeys()).length === 2);
  assert.equal((await afterKeys()).length, 2, "opening Markspot on the reloaded page takes the captures");
  const pixels = await inExtension<Record<string, number>>(CDP_URL, `(async () => {
    const key = (await chrome.storage.local.getKeys()).find((k) => k.startsWith("after:${card.id}"));
    const png = (await chrome.storage.local.get(key))[key];
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    const count = { width: image.width, green: 0, magenta: 0, dark: 0, other: 0 };
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      count[r < 20 && g > 180 && b < 20 ? "green" : r > 180 && g < 90 && b > 180 ? "magenta" : r < 40 && g < 40 && b < 60 ? "dark" : "other"]++;
    }
    return count;
  })()`);
  assert.equal(pixels.magenta, 0, "the password is covered");
  assert.ok(pixels.dark! > 500, "by a dark rectangle");
  assert.ok(pixels.green! > 20 * pixels.other!, `the new page, without the pin on it: ${JSON.stringify(pixels)}`);
  const ratio = await page.evaluate(() => devicePixelRatio);
  assert.ok(Math.abs(pixels.width! - 300 * ratio) <= 2, "the element at its new size");

  await openCard(card.seq);
  assert.ok(await shown("compare"), "no slider after the reload");
  const clip = async () => attribute((await flat(dom)).find(cls("compare-after"))!, "style");
  assert.match(await clip(), /50%/);
  const slider = (await flat(dom)).find(cls("compare-slider"))!;
  assert.equal(attribute(slider, "aria-label"), "Comparer avant et après la correction");
  await dom.send("DOM.focus", { nodeId: slider.nodeId });
  await page.keyboard.press("End");
  assert.match(await clip(), /100%/, "the slider shows the image before");
  await page.keyboard.press("Home");
  assert.match(await clip(), /\s0(?:%|px)?\)/, "then the image after");
  // The reply form takes the place of the comparison, the files and the undo, then gives it back.
  const visible = async () => {
    const nodes = await flat(dom);
    return Promise.all(["compare", "changes", "card-undo"].map((name) => isVisible(dom, nodes.find(cls(name))!)));
  };
  assert.deepEqual(await visible(), [true, true, true]);
  await click(page, dom, button("Répondre"), "Répondre");
  await until(async () => (await texts()).includes("Renvoyer à Claude"));
  assert.deepEqual(await visible(), [false, false, false], "only the reply form shows");
  await click(page, dom, button("Annuler"), "Annuler");
  assert.deepEqual(await visible(), [true, true, true]);
  console.log("ok: before and after, once the page is reloaded");

  // The request goes to the session that made the fix, which listens.
  const waiting = call("markspot_wait_for_annotations", { after_seq: 9999, timeout_seconds: 30 });
  await until(async () => (await store.listeners(url)).length === 1);
  await click(page, dom, button("Annuler ce changement"), "Annuler ce changement");
  await until(async () => (await texts()).some((text) => text.startsWith("1 note envoyée à boutique-")));
  const sent = (await waiting).structuredContent as { dispatch_id?: string; annotations: { id: string; comment: string }[] };
  assert.ok(sent.dispatch_id);
  const [undo] = await open();
  assert.equal(undo!.annotation.undoes?.id, card.id);
  assert.deepEqual(sent.annotations.map((a) => a.id), [undo!.annotation.id]);
  assert.equal(sent.annotations[0]!.comment, `Annule le changement fait pour la note ${card.seq}.`);
  assert.ok((await texts()).includes(`Annulation demandée dans la note ${undo!.annotation.seq} : en attente de Claude`));
  assert.ok(!(await texts()).includes("Annuler ce changement"), "one request at a time");
  assert.equal((await flat(dom)).filter(cls("pin")).length, 2, "the request has no pin of its own");

  // A changed text would not change what Claude is told: the request cannot be edited.
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  assert.ok(await shown("menu-item"));
  assert.ok(!(await texts()).includes("Modifier"), "the request can be edited");
  await click(page, dom, cls("menu-toggle"), "menu toggle");

  // The file changed since: Claude is told to refuse, and the card says why without being opened again.
  await writeFile(join(cwd, "src/Carte.html"), "modifié à la main");
  const read = JSON.stringify((await call("markspot_get_annotation", { id: undo!.annotation.id })).content);
  assert.match(read, /Refused by Markspot.*src\/Carte\.html.*was modified since the fix/);
  const why = "Rien n'est annulé : src/Carte.html a été modifié depuis.";
  await call("markspot_resolve_annotation", { id: undo!.annotation.id, reply: why });
  await until(async () => (await texts()).includes(why));
  const end = await texts();
  assert.ok(end.includes(why) && end.includes("Changement non annulé"), end.join("|"));
  assert.ok(end.includes("Annuler ce changement"), "the person can ask again");
  // The request itself takes no reply: with another text, Claude would still be told to undo the same fix.
  assert.ok(end.includes("Répondre"), "the fix does");
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  await click(page, dom, (n) => cls("menu-go")(n) && attribute(n, "aria-label").includes(String(undo!.annotation.seq)), "the request in the menu");
  await until(async () => (await texts()).includes(`Note ${undo!.annotation.seq}`));
  const request = await texts();
  assert.ok(request.includes(undo!.annotation.comment) && !(await shown("card-undo")), request.join("|"));
  assert.ok(!request.includes("Répondre"), "a request to undo can be answered");
  if (await shown("menu-item")) await click(page, dom, cls("menu-toggle"), "menu toggle");
  await openCard(card.seq);
  console.log("ok: the request to undo reaches the session, and its refusal shows in the card");

  // Reopened and fixed again from another window: the open card follows, it does not keep the first diff.
  const host = await openHostStore(await loadConfig());
  await host.reopen(card.id, (await host.get(card.id))!.resolution!.resolvedAt);
  // Seen on its own first: written together, the two changes would reach the card as one.
  await until(async () => !(await texts()).includes(`+${HOSTILE}\n`));
  assert.ok(!(await texts()).includes(`+${HOSTILE}\n`), "the reopened card keeps the diff");
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  await call("markspot_resolve_annotation", { id: card.id, reply: "Refait.", changes: [{ path: "src/longue.css", diff: "@@ -1 +1 @@\n-x\n+second essai" }] });
  await until(async () => (await texts()).includes("+second essai\n"));
  const again = await texts();
  assert.ok(again.includes("+second essai\n") && again.includes("Refait."), again.join("|"));
  assert.ok(!again.includes(`+${HOSTILE}\n`) && !again.includes(why), "nothing of the first fix is left");
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  console.log("ok: the card follows a note fixed again");

  // Deleted, a note leaves no capture behind.
  await store.clear({ state: "all", urlPrefix: url });
  await until(async () => (await afterKeys()).length === 0);
  assert.deepEqual(await afterKeys(), []);
  console.log("resolved card test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await session.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(root, { recursive: true, force: true });
}
