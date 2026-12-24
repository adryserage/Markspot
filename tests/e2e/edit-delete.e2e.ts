// Test on the dedicated Chrome (CDP 127.0.0.1:9223): edit a note from its card, delete it
// from the card, and delete another one from the notes menu. The overlay is in a closed
// shadow root: CDP goes through it (pierce) and we click at coordinates, like a person.
// The test page takes letters and pasting for itself, like T3 Code (#58): everything must
// still reach the note. Its capture listeners on window see nothing of the typing
// (#39), except on a page that blocks the iframe: the plain field comes back, with a warning.
// Run: npm run build && node tests/e2e/edit-delete.e2e.ts

import assert from "node:assert/strict";
import { chromium, type CDPSession, type Frame, type Page } from "playwright-core";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Like T3 Code: outside a modal box, a letter or a paste goes into the page's message. */
function stealTyping() {
  const message = document.createElement("textarea");
  message.id = "message";
  document.body.append(message);
  const leave = (e: Event) => e.target === message || document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
  addEventListener("keydown", (e) => {
    if (!leave(e) && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) message.focus();
  }, true);
  addEventListener("paste", (e) => {
    if (leave(e)) return;
    e.preventDefault();
    message.value += e.clipboardData?.getData("text/plain") ?? "";
  }, true);
}
/** Everything the page can see of the typing: capture listeners on window, registered first so that they run first. */
function spyTyping() {
  const seen: string[] = [];
  (globalThis as unknown as { seen: string[] }).seen = seen;
  for (const type of ["keydown", "keypress", "keyup", "beforeinput", "input", "compositionstart", "paste", "copy", "cut", "message"]) {
    addEventListener(type, (e) => seen.push(`${type}:${(e as KeyboardEvent).key ?? ""}`), true);
  }
}
const seenByPage = (page: Page) => page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen.splice(0));
/** Opens a test page in a new window and turns the mode on. */
async function openPage(address: string): Promise<Page> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(address));
  await cdp.send("Target.createTarget", { url: address, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await page.evaluate(spyTyping);
  await page.evaluate(stealTyping);
  await startAnnotating(cdp, page);
  return page;
}
const saved = async (text: string) => (await agent.list({ urlPrefix: url })).some((t) => t.annotation.comment === text);
/** The host element's two attributes are there when a field is open, and only then. */
async function assertModal(page: Page, open: boolean, when: string) {
  const expected = open ? "dialog,true" : ",";
  const seen = () => page.evaluate(() => {
    const host = document.querySelector("markspot-overlay")!;
    return [host.getAttribute("role"), host.getAttribute("aria-modal")].join();
  });
  await until(async () => (await seen()) === expected);
  assert.equal(await seen(), expected, when);
}
async function openNote(page: Page, selector: string) {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(800);
  await assertModal(page, true, "new note open");
}
/** Replaces the field's text by pasting (cut from the field itself, so with no other source). */
async function retypeByPaste(page: Page, text: string) {
  await page.keyboard.press("Control+A");
  await page.keyboard.type(text);
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Control+X");
  await page.keyboard.press("Control+V");
}

const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const agent = await openAgentStore(await loadConfig());
let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;
try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  page = await openPage(url);

  // Two notes: the button and the title.
  for (const [selector, text] of [["#acheter", "Première note à modifier"], ["h1", "Deuxième note à supprimer du menu"]] as const) {
    await openNote(page, selector);
    await retypeByPaste(page, text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
    await assertModal(page, false, "new note saved");
    assert.deepEqual(await seenByPage(page), [], "the page sees nothing of a new note");
  }
  const notes = await agent.list({ urlPrefix: url });
  const first = notes.find((t) => t.annotation.comment === "Première note à modifier")!;
  const second = notes.find((t) => t.annotation.comment === "Deuxième note à supprimer du menu")!;
  assert.ok(first && second, "both notes saved");
  const pageCdp = await context.newCDPSession(page);
  await pageCdp.send("DOM.enable");

  // New note abandoned: Escape, then Cancel.
  await openNote(page, "#acheter");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await assertModal(page, false, "new note left with Escape");
  // A second click in the same place, without moving the pointer.
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(800);
  await assertModal(page, true, "new note open again without moving the pointer");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await openNote(page, "#acheter");
  await click(page, pageCdp, button("Annuler"), "Annuler in the new note");
  await assertModal(page, false, "new note cancelled");

  // Card: Edit, Escape cancels; Edit, Save.
  const pin = (seq: number) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && classes(n).includes("pin") && text === String(seq);
  await click(page, pageCdp, pin(first.annotation.seq), "pin of the first note");
  await click(page, pageCdp, button("Modifier"), "Modifier in the card");
  await assertModal(page, true, "edit open in the card");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await assertModal(page, false, "edit left with Escape in the card");
  assert.ok((await flat(pageCdp)).some((n) => textOf(n) === "Fermer"), "Escape cancels the edit and keeps the card");
  await click(page, pageCdp, button("Modifier"), "Modifier in the card");
  await retypeByPaste(page, "Commentaire modifié depuis la fiche");
  assert.deepEqual(await seenByPage(page), [], "the page sees nothing of an edit");
  await click(page, pageCdp, button("Enregistrer"), "Enregistrer");
  await until(async () => (await agent.get(first.annotation.id))?.annotation.comment === "Commentaire modifié depuis la fiche");
  assert.equal((await agent.get(first.annotation.id))?.annotation.comment, "Commentaire modifié depuis la fiche", "the edit reaches the notes folder");
  await assertModal(page, false, "edit saved in the card");
  console.log("ok: comment edited from the card");

  // Card: Delete, then confirm.
  await click(page, pageCdp, button("Supprimer"), "Supprimer in the card");
  await click(page, pageCdp, button("Confirmer la suppression"), "confirm");
  await sleep(800);
  assert.equal(await agent.get(first.annotation.id), null, "the note is removed from the notes folder");
  console.log("ok: note deleted from the card");

  // Menu: Edit (folding the menu also closes the field), then Delete on the row, then Yes.
  await click(page, pageCdp, (n) => n.nodeName === "BUTTON" && classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, pageCdp, button("Modifier"), "Modifier in the menu");
  await assertModal(page, true, "edit open in the menu");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await assertModal(page, false, "edit left with Escape in the menu");
  await click(page, pageCdp, button("Modifier"), "Modifier in the menu");
  await click(page, pageCdp, (n) => n.nodeName === "BUTTON" && classes(n).includes("menu-toggle"), "menu toggle");
  await assertModal(page, false, "menu folded during an edit");
  await click(page, pageCdp, (n) => n.nodeName === "BUTTON" && classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, pageCdp, button("Modifier"), "Modifier in the menu");
  await retypeByPaste(page, "Commentaire modifié depuis le menu");
  await click(page, pageCdp, button("Enregistrer"), "Enregistrer in the menu");
  await until(async () => (await agent.get(second.annotation.id))?.annotation.comment === "Commentaire modifié depuis le menu");
  assert.equal((await agent.get(second.annotation.id))?.annotation.comment, "Commentaire modifié depuis le menu", "the menu edit reaches the notes folder");
  await assertModal(page, false, "edit saved in the menu");
  assert.equal(await page.locator("#message").inputValue(), "", "nothing typed in Markspot reached the page");
  console.log("ok: comment edited from the menu, nothing typed in the page");

  await click(page, pageCdp, button("Supprimer"), "Supprimer in the menu");
  await click(page, pageCdp, button("Oui, supprimer"), "Oui, supprimer");
  await sleep(800);
  assert.equal(await agent.get(second.annotation.id), null, "the second note is removed");
  console.log("ok: note deleted from the menu");

  // The iframe loaded by the page itself, with no token or a fake one: nothing shows.
  for (const hash of ["", "#0123456789abcdef0123456789abcdef"]) {
    await page.evaluate((src) => {
      const frame = document.createElement("iframe");
      frame.src = src;
      document.body.append(frame);
    }, `chrome-extension://${EXTENSION_ID}/dist/compose-frame.html${hash}`);
    await page.waitForTimeout(500);
    const frame: Frame = page.frames().at(-1)!;
    assert.ok(frame.url().includes("compose-frame.html"), "the page can load the frame");
    assert.equal(await frame.locator("#field").isHidden(), true, "without the token the frame shows nothing");
  }
  // The field grows with the text, and the iframe with it.
  await openNote(page, "h1");
  const compose: Frame = page.frames().at(-1)!;
  const height = async () => (await (await compose.frameElement()).boundingBox())!.height;
  const before = await height();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+Enter");
  await until(async () => (await height()) > before + 40);
  assert.ok((await height()) > before + 40, "the frame grows with the text");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // The iframe stopped while typing (here, the overlay moved): the text stays, with the warning.
  const warning = async (cdp: CDPSession) => (await flat(cdp)).some((n) => (textOf(n)).startsWith("Le champ protégé de Markspot ne marche pas"));
  await openNote(page, "h1");
  await page.keyboard.type("Texte gardé");
  await page.waitForTimeout(200);
  assert.equal(await warning(pageCdp), false, "no warning while the frame works");
  await page.evaluate(() => document.body.append(document.querySelector("markspot-overlay")!));
  await until(() => warning(pageCdp));
  assert.equal(await warning(pageCdp), true, "the plain field says it is exposed");
  await click(page, pageCdp, button("Enregistrer la note"), "Enregistrer la note");
  await until(() => saved("Texte gardé"));
  assert.ok(await saved("Texte gardé"), "the text typed before the frame stopped is kept");
  await page.close();
  console.log("ok: frame useless without its token, text kept when it stops");

  // frame-src does not apply to extension iframes: the typing stays hidden.
  page = await openPage(`${url}csp-frame-src`);
  await openNote(page, "#acheter");
  await page.keyboard.type("Note sous frame-src");
  await page.keyboard.press("Enter");
  await until(() => saved("Note sous frame-src"));
  assert.ok(await saved("Note sous frame-src"), "note saved under frame-src 'none'");
  assert.deepEqual(await seenByPage(page), [], "the page sees nothing under frame-src 'none'");
  await page.close();

  // sandbox forbids the iframe's scripts: plain field, warning, and the note goes out.
  page = await openPage(`${url}csp-sandbox`);
  const sandboxed = await context.newCDPSession(page);
  await sandboxed.send("DOM.enable");
  await openNote(page, "#acheter");
  await until(() => warning(sandboxed));
  assert.equal(await warning(sandboxed), true, "the warning shows on a page that blocks the frame");
  await page.waitForTimeout(200);
  await page.keyboard.type("Note sous sandbox");
  await page.keyboard.press("Enter");
  await until(() => saved("Note sous sandbox"));
  assert.ok(await saved("Note sous sandbox"), "note saved with the plain field");
  console.log("ok: hidden from the page under frame-src, plain field with a warning under sandbox");
  console.log("edit and delete test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
}
