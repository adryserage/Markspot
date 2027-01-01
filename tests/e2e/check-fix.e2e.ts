// Test on the dedicated Chrome (CDP 127.0.0.1:9223): once the page is reloaded, each fix is checked, and the pin
// and the card say "changed", "nothing changed" or "not found". Needs the local program.
// Run: npm run build && npm run e2e check-fix

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { mock } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, openTab, startAnnotating } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
let fixed = false;
/** Set: the page loads until it is called, and only then has "carte". */
let endLoad: (() => void) | undefined;
let late = false;
const server = createServer((request, response) => {
  if (request.url === "/slow.png") {
    endLoad = () => void (response.writableEnded || response.writeHead(404).end());
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  // The note keeps half of the emoji: the check must not take it for a change.
  const long = `${"a".repeat(199)}😀`;
  const box = (id: string, style: string) => `<div id="${id}" title="${long}" style="width:300px;height:40px;margin:0 0 30px;${style}">Bloc ${id}</div>`;
  response.end(`<!doctype html><title>Vérification</title><body style="margin:40px">
    ${box("carte", fixed ? "color:rgb(255, 255, 255);background:rgb(29, 78, 216)" : "color:rgb(153, 170, 187);background:rgb(204, 221, 238)")}
    ${box("pareil", "")}
    ${fixed ? "" : box("parti", "")}
    ${box("double", "")}${fixed ? box("double", "") : ""}
    ${box("question", "")}
    ${late ? `<script>const late = document.querySelector("#carte"); late.id = ""; addEventListener("load", () => (late.id = "carte"));</script><img src="/slow.png">` : ""}`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
const session = new Client({ name: "check-fix", version: "1.0.0" });
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
const shown = async (name: string) => (await flat(dom)).some(cls(name));
const texts = async () => (await flat(dom)).map(textOf).filter(Boolean);
const attribute = (n: FlatNode, name: string) => n.attributes?.[n.attributes.indexOf(name) + 1] ?? "";
const pin = (seq: number) => (n: FlatNode, text: string) => cls("pin")(n) && text === String(seq);
const findPin = async (seq: number) => (await flat(dom)).find((n) => pin(seq)(n, textOf(n)))!;
/** The result shown by the pin, "" for none. */
const pinResult = async (seq: number) => classes(await findPin(seq)).find((c) => c.startsWith("check-")) ?? "";
const headResult = async () => {
  const tag = (await flat(dom)).find(cls("check-tag"));
  return tag ? textOf(tag) : "";
};
async function openCard(seq: number) {
  await click(page!, dom, pin(seq), `pin ${seq}`);
  await until(() => shown("card"));
  await page!.waitForTimeout(700);
}
const close = () => click(page!, dom, button("Fermer"), "Fermer");
/** The extension takes this long to list the keys of its storage, as on a busy computer. 0: no more. */
const slowStorage = (ms: number) => inExtension(CDP_URL, `{
  const local = chrome.storage.local;
  const list = (globalThis.listKeys ??= local.getKeys.bind(local));
  local.getKeys = async () => {
    const keys = await list();
    await new Promise((done) => setTimeout(done, ${ms}));
    return keys;
  };
}`);
const resolved = () => store.list({ urlPrefix: url, state: "resolved" });
async function annotate(id: string, comment: string) {
  const box = (await page!.locator(`#${id}`).boundingBox())!;
  await page!.mouse.click(box.x + box.width - 5, box.y + 5);
  await until(() => shown("composer"));
  await assertTyping(page!, "the field takes the typing");
  await page!.keyboard.type(comment);
  await page!.keyboard.press("Enter");
  const find = async () => (await store.list({ urlPrefix: url, state: "open" })).find((t) => t.annotation.comment === comment);
  await until(async () => !!(await find()));
  return (await find())!.annotation;
}

try {
  await session.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("dist/cli.js"), "mcp"], env: { ...(process.env as Record<string, string>), MARKSPOT_CHANNEL: "", MARKSPOT_BYPASS: "0" } }));
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  page = await openTab(cdp, context, url);
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");

  const notes = [];
  const changes = [{ path: "carte-parti.html", diff: "--- a/carte-parti.html\n+++ /dev/null\n@@ -1 +0,0 @@\n-a" }];
  for (const [id, comment] of [["carte", "En bleu"], ["pareil", "Plus grand"], ["parti", "Retire-le"], ["double", "Un seul"], ["question", "? pourquoi cette marge"]]) {
    notes.push(await annotate(id!, comment!));
  }
  const [card, same, gone, twice, question] = notes as [typeof notes[0], typeof notes[0], typeof notes[0], typeof notes[0], typeof notes[0]];
  for (const note of notes) {
    const result = await session.callTool({ name: "markspot_resolve_annotation", arguments: { id: note!.id, reply: "Fait.", ...(note === card ? { changes } : {}) } }, { timeout: 60_000 });
    assert.ok(!result.isError, JSON.stringify(result.content));
  }
  await until(async () => (await flat(dom)).filter((n) => cls("pin")(n) && classes(n).includes("resolved")).length === 5);

  // Before the reload, the page may still show the old code.
  for (const note of notes) assert.equal(await pinResult(note!.seq), "", "a result before the reload");
  await openCard(card!.seq);
  assert.equal(await shown("card-check"), false, "a check before the reload");
  assert.ok(!(await texts()).includes("Vérifier de nouveau"));
  assert.ok((await texts()).includes("Répondre"));
  await close();
  console.log("ok: nothing is checked before a reload");

  fixed = true;
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await pinResult(card!.seq)) !== "");
  assert.equal(await pinResult(card!.seq), "check-changed");
  assert.equal(await pinResult(same!.seq), "check-same");
  assert.equal(await pinResult(gone!.seq), "check-missing");
  assert.equal(await pinResult(twice!.seq), "check-missing");
  assert.equal(await pinResult(question!.seq), "");
  assert.equal(attribute(await findPin(same!.seq), "aria-label"), `Note ${same!.seq}, Réglée, Rien n'a changé : Plus grand`);

  await openCard(card!.seq);
  assert.equal(await headResult(), "Changé");
  const changed = await texts();
  for (const line of ["color", "rgb(153, 170, 187) → rgb(255, 255, 255)", "background-color", "rgb(204, 221, 238) → rgb(29, 78, 216)"]) {
    assert.ok(changed.includes(line), `${line} missing in ${changed.join("|")}`);
  }
  assert.equal(changed.filter((text) => text === "Répondre").length, 1);
  await close();

  await openCard(gone!.seq);
  assert.equal(await headResult(), "Introuvable");
  assert.ok((await texts()).some((text) => text.startsWith("Le sélecteur de la note ne trouve aucun élément")));
  await close();
  await openCard(twice!.seq);
  assert.equal(await headResult(), "Introuvable");
  await close();

  await openCard(question!.seq);
  assert.equal(await shown("card-check"), false, "a question is checked");
  assert.ok((await texts()).includes("Répondre") && !(await texts()).includes("Vérifier de nouveau"));
  await close();

  await openCard(same!.seq);
  assert.equal(await headResult(), "Rien n'a changé");
  assert.ok((await texts()).some((text) => text.startsWith("La page affiche les mêmes valeurs.") && text.endsWith("réponds à Claude.")));
  console.log("ok: changed, nothing changed and not found, on the pin and in the card");

  // The element changes while the card is open.
  await page.evaluate(() => (document.querySelector("#pareil")!.textContent = "Nouveau texte"));
  await click(page, dom, button("Vérifier de nouveau"), "Vérifier de nouveau");
  await until(async () => (await headResult()) === "Changé");
  assert.equal(await headResult(), "Changé");
  assert.ok((await texts()).includes("Bloc pareil → Nouveau texte"), (await texts()).join("|"));
  assert.equal(await pinResult(same!.seq), "check-changed");
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  console.log("ok: check again updates the card and the pin");

  await click(page, dom, button("Répondre"), "Répondre");
  await until(async () => (await texts()).includes("Renvoyer à Claude"));
  assert.ok((await texts()).includes("Renvoyer à Claude"), "the reply form");
  await click(page, dom, button("Annuler"), "Annuler");

  // Opened while the page loads: the card follows the check made at the end of the load, as the pin does.
  late = true;
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(() => shown("resolved"));
  await openCard(card!.seq);
  assert.equal(await page.evaluate(() => document.readyState), "interactive");
  assert.equal(await headResult(), "Introuvable");
  assert.equal(await pinResult(card!.seq), "check-missing");
  await until(async () => !!endLoad);
  endLoad!();
  await until(async () => (await pinResult(card!.seq)) === "check-changed");
  assert.equal(await pinResult(card!.seq), "check-changed");
  assert.equal(await headResult(), "Changé");
  assert.ok((await texts()).includes("rgb(153, 170, 187) → rgb(255, 255, 255)"), (await texts()).join("|"));
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  console.log("ok: a card opened during the load is updated at its end");

  // In another window, a font size that differs tells nothing: neither sign nor word, and the card keeps its buttons.
  late = false;
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await pinResult(same!.seq)) === "check-same");
  await openCard(same!.seq);
  assert.equal(await headResult(), "Rien n'a changé");
  await page.evaluate(() => (document.querySelector<HTMLElement>("#pareil")!.style.fontSize = "13px"));
  await click(page, dom, button("Vérifier de nouveau"), "Vérifier de nouveau");
  assert.equal(await headResult(), "Changé", "in the window of the note");
  await dom.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 0, mobile: false });
  await until(() => page!.evaluate(() => innerWidth === 1000));
  await click(page, dom, button("Vérifier de nouveau"), "Vérifier de nouveau");
  assert.equal(await headResult(), "", "in another window");
  assert.equal(await pinResult(same!.seq), "");
  assert.ok((await texts()).includes("Répondre") && !(await texts()).some((text) => text.includes("font-size")));
  await close();
  await dom.send("Emulation.clearDeviceMetricsOverride");
  console.log("ok: no result for a style that follows the window");

  // Undone while its card is open: the fix has no result left.
  await openCard(card!.seq);
  assert.equal(await headResult(), "Changé");
  const waiting = session.callTool({ name: "markspot_wait_for_annotations", arguments: { after_seq: 9999, timeout_seconds: 30 } }, { timeout: 60_000 });
  waiting.catch(() => undefined); // a failure below closes the session: its own message must show
  await until(async () => (await store.listeners(url)).length === 1);
  await click(page, dom, button("Annuler ce changement"), "Annuler ce changement");
  await waiting;
  const undo = (await store.list({ urlPrefix: url, state: "open" }))[0]!.annotation;
  assert.equal(undo.undoes?.id, card!.id);
  notes.push(undo);
  await until(async () => (await texts()).some((text) => text.startsWith("Annulation demandée")));
  assert.equal(await headResult(), "Changé", "only asked");
  const undone = await session.callTool({ name: "markspot_resolve_annotation", arguments: { id: undo.id, reply: "Annulé.", changes } }, { timeout: 60_000 });
  assert.ok(!undone.isError, JSON.stringify(undone.content));
  await until(async () => (await texts()).includes("Annulé."));
  assert.equal(await headResult(), "", "the card of a fix undone");
  assert.equal(await pinResult(card!.seq), "", "the pin of a fix undone");
  assert.ok((await texts()).includes("Répondre"));
  await close();
  console.log("ok: a fix undone is no longer checked");

  // A page of a single-page app: its note gets its sign without a reload, once the app has drawn it.
  await page.goto(`${url}suite`);
  await page.bringToFront();
  await startAnnotating(cdp, page);
  // Resolved while the extension is still putting the note away: it kept the note as open, for good (#199).
  await slowStorage(1500);
  const next = await annotate("pareil", "Page suivante");
  notes.push(next);
  await session.callTool({ name: "markspot_resolve_annotation", arguments: { id: next.id, reply: "Fait." } }, { timeout: 60_000 });
  await until(async () => (await resolved()).some((t) => t.annotation.id === next.id));
  await page.waitForTimeout(3000);
  await slowStorage(0);
  await page.goto(url);
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await pinResult(same!.seq)) === "check-same");
  await page.evaluate(() => {
    const box = document.querySelector("#pareil")!;
    history.pushState(null, "", "/suite");
    box.remove();
    setTimeout(() => {
      box.textContent = "Dessiné après";
      document.body.append(box);
    }, 700);
  });
  await until(async () => !!(await findPin(next.seq)));
  await until(async () => (await pinResult(next.seq)) === "check-changed");
  // What the page knows, for a failure too rare to be run again (#199).
  const known = `${classes(await findPin(next.seq)).join(" ")}, resolved ${(await resolved()).find((t) => t.annotation.id === next.id)?.resolution?.resolvedAt}, page loaded ${await page.evaluate(() => new Date(performance.timeOrigin).toISOString())}`;
  assert.equal(await pinResult(next.seq), "check-changed", `no sign after a navigation without a reload: ${known}`);
  assert.equal(await shown("card"), false, "a card was opened");
  console.log("ok: a page opened without a reload is checked once it is drawn");

  // Nothing is read while the pins are hidden: counted in the extension's own world, which the page does not see.
  const worlds: { id: number; name: string }[] = [];
  dom.on("Runtime.executionContextCreated", ({ context: { id, name, origin } }) => {
    if (origin === `chrome-extension://${EXTENSION_ID}`) worlds.push({ id, name });
  });
  await dom.send("Runtime.enable");
  assert.equal(worlds.length, 1, JSON.stringify(worlds));
  const inWorld = async (expression: string) => (await dom.send("Runtime.evaluate", { expression, contextId: worlds[0]!.id, returnByValue: true })).result.value as number;
  await inWorld(`globalThis.reads = 0; {
    const all = document.querySelectorAll;
    document.querySelectorAll = (selector) => (selector === "#pareil" && reads++, all.call(document, selector));
  }`);
  /** Opens another page of the app, not drawn yet, that keeps changing. */
  const leave = (path: string) => page!.evaluate((to) => {
    const box = document.querySelector("#pareil")!;
    Object.assign(globalThis, { box });
    box.remove();
    history.pushState(null, "", to);
    let n = 0;
    const timer = setInterval(() => (n++ < 60 ? (document.body.dataset.n = String(n)) : clearInterval(timer)), 50);
  }, path);
  const draw = (text: string) => page!.evaluate((shown) => {
    const { box } = globalThis as unknown as { box: HTMLElement };
    setTimeout(() => {
      box.textContent = shown;
      document.body.append(box);
    }, 700);
  }, text);
  const noReads = async (when: string) => {
    await inWorld("reads = 0");
    await page!.waitForTimeout(1200);
    assert.equal(await inWorld("reads"), 0, when);
  };

  if (!(await shown("menu-item"))) await click(page, dom, cls("menu-toggle"), "menu toggle");
  await leave("/");
  await until(async () => (await inWorld("reads")) > 0);
  assert.ok((await inWorld("reads")) > 0, "the page is not read after a navigation");
  await click(page, dom, button("Enregistrer les étapes"), "Enregistrer les étapes");
  await until(async () => (await texts()).includes("Arrêter"));
  await noReads("read during a recording");
  await page.evaluate(() => {
    history.pushState(null, "", "/suite");
    history.pushState(null, "", "/");
    let n = 0;
    const timer = setInterval(() => (n++ < 20 ? (document.body.dataset.n = `again ${n}`) : clearInterval(timer)), 50);
  });
  await noReads("read after a navigation during a recording");
  await click(page, dom, button("Arrêter"), "Arrêter");
  await draw("Dessiné après l'arrêt");
  await until(async () => (await pinResult(same!.seq)) === "check-changed");
  assert.equal(await pinResult(same!.seq), "check-changed", "no sign after a recording");

  // The page goes to the browser's memory, then comes back.
  await leave("/suite");
  await until(async () => (await pinResult(next.seq)) === "check-missing");
  await page.evaluate(() => void dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await noReads("read after the page left");
  await page.evaluate(() => void dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await draw("Bloc pareil");
  await until(async () => (await pinResult(next.seq)) === "check-same");
  assert.equal(await pinResult(next.seq), "check-same", "no sign once the page is back");
  console.log("ok: nothing is read while recording or once the page left, and the checks start again");

  // Resolved before the page is loaded, but its extension hears of it only after, as on a busy computer (#199).
  await page.goto(url);
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const heard = await annotate("pareil", "Apprise après");
  notes.push(heard);
  const fixedAt = Date.now();
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => !!(await findPin(heard.seq)));
  mock.timers.enable({ apis: ["Date"], now: fixedAt });
  try {
    await store.resolve(heard.id, "Fait.", { kind: "agent", id: "claude-code", name: "Claude Code" });
  } finally {
    mock.timers.reset();
  }
  await until(async () => (await pinResult(heard.seq)) === "check-same");
  assert.equal(await pinResult(heard.seq), "check-same", "no sign for a fix heard of after the load");
  console.log("ok: a fix heard of once the page is loaded is checked");

  // Fixed again while the extension is still cleaning up after the reply (#199).
  await openCard(heard.seq);
  await click(page, dom, button("Répondre"), "Répondre");
  await assertTyping(page, "the reply field takes the typing");
  await page.keyboard.type("Encore un peu");
  await slowStorage(1500);
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await store.list({ urlPrefix: url, state: "open" })).some((t) => t.annotation.id === heard.id));
  await store.resolve(heard.id, "Refait.", { kind: "agent", id: "claude-code", name: "Claude Code" });
  await page.waitForTimeout(3000);
  await slowStorage(0);
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await pinResult(heard.seq)) === "check-same");
  assert.equal(await pinResult(heard.seq), "check-same", `the fix made just after a reply is lost: ${classes(await findPin(heard.seq)).join(" ")}`);
  console.log("ok: a fix made while the extension puts a note or a reply away is kept");

  assert.deepEqual((await resolved()).map((t) => t.annotation.id).sort(), notes.map((n) => n!.id).sort(), "a note was reopened");
  console.log("check fix test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await session.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  endLoad?.();
  server.close();
}
