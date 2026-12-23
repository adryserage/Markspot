// Essai sur le Chrome dédié (CDP 127.0.0.1:9223) : modifier une note depuis sa fiche, la supprimer
// depuis la fiche, et en supprimer une autre depuis le menu des notes. L'overlay est dans une
// racine shadow fermée : CDP la traverse (pierce) et on clique aux coordonnées, comme une personne.
// La page d'essai prend les lettres et le collage pour elle, comme T3 Code (#58) : tout doit
// quand même arriver dans la note.
// Lancer : npm run build && node tests/e2e/edit-delete.e2e.ts

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { useFrench } from "./french.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Attend au plus 10 s que check soit vrai ; l'assertion qui suit dit ce qui manque. */
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++) await sleep(100);
}

type FlatNode = { nodeId: number; parentId?: number; nodeName: string; nodeType?: number; nodeValue?: string; attributes?: string[] };
let texts = new Map<number, string>();
async function flat(cdp: CDPSession): Promise<FlatNode[]> {
  const nodes = ((await cdp.send("DOM.getFlattenedDocument", { depth: -1, pierce: true })) as { nodes: FlatNode[] }).nodes;
  texts = new Map();
  for (const n of nodes) if (n.nodeType === 3 && n.parentId !== undefined) texts.set(n.parentId, (texts.get(n.parentId) ?? "") + (n.nodeValue ?? ""));
  return nodes;
}
const classes = (n: FlatNode) => {
  const a = n.attributes ?? [];
  const i = a.indexOf("class");
  return i >= 0 && i % 2 === 0 ? (a[i + 1] ?? "").split(/\s+/) : [];
};
async function click(page: Page, cdp: CDPSession, pick: (n: FlatNode, text: string) => boolean, what: string) {
  for (const n of await flat(cdp)) {
    if (!pick(n, texts.get(n.nodeId) ?? "")) continue;
    try {
      const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: n.nodeId })) as { model: { content: number[] } };
      const [x1, y1, x2, , , y3] = model.content as [number, number, number, number, number, number];
      if (x2 <= x1) continue;
      await page.mouse.click((x1 + x2) / 2, (y1 + y3) / 2);
      await page.waitForTimeout(700);
      return;
    } catch {
      // nœud caché : le suivant
    }
  }
  assert.fail(`${what} not found`);
}
const button = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text === label;

/** Comme T3 Code : hors d'une boîte modale, une lettre ou un collage va dans le message de la page. */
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
/** Les deux attributs de l'élément hôte sont là quand un champ est ouvert, et seulement là. */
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
/** Remplace le texte du champ par un collage (coupé du champ lui-même, donc sans autre source). */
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
  await cdp.send("Extensions.loadUnpacked", { path: resolve("extension") });
  const ready = await connectCdp(CDP_URL);
  try {
    for (let i = 0; i < 20; i++) {
      if (await evaluateInExtension(ready, EXTENSION_ID, "globalThis.markspot?.status()").catch(() => null)) break;
      await sleep(250);
    }
  } finally {
    ready.close();
  }
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, newWindow: true });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await page.evaluate(stealTyping);
  const { targetInfos } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as { targetInfos: { targetId: string; url: string }[] };
  await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId: targetInfos.find((t) => t.url.startsWith(url))!.targetId });
  await page.waitForFunction(() => document.querySelector("markspot-overlay") !== null);
  await page.waitForTimeout(500);

  // Deux notes : le bouton et le titre.
  for (const [selector, text] of [["#acheter", "Première note à modifier"], ["h1", "Deuxième note à supprimer du menu"]] as const) {
    await openNote(page, selector);
    await retypeByPaste(page, text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
    await assertModal(page, false, "new note saved");
  }
  const notes = await agent.list({ urlPrefix: url });
  const first = notes.find((t) => t.annotation.comment === "Première note à modifier")!;
  const second = notes.find((t) => t.annotation.comment === "Deuxième note à supprimer du menu")!;
  assert.ok(first && second, "both notes saved");
  const pageCdp = await context.newCDPSession(page);
  await pageCdp.send("DOM.enable");

  // Nouvelle note abandonnée : Échap, puis Annuler.
  await openNote(page, "#acheter");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await assertModal(page, false, "new note left with Escape");
  // Un second clic au même endroit, sans bouger le pointeur.
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(800);
  await assertModal(page, true, "new note open again without moving the pointer");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await openNote(page, "#acheter");
  await click(page, pageCdp, button("Annuler"), "Annuler in the new note");
  await assertModal(page, false, "new note cancelled");

  // Fiche : Modifier, Échap annule ; Modifier, Enregistrer.
  const pin = (seq: number) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && classes(n).includes("pin") && text === String(seq);
  await click(page, pageCdp, pin(first.annotation.seq), "pin of the first note");
  await click(page, pageCdp, button("Modifier"), "Modifier in the card");
  await assertModal(page, true, "edit open in the card");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await assertModal(page, false, "edit left with Escape in the card");
  assert.ok((await flat(pageCdp)).some((n) => texts.get(n.nodeId) === "Fermer"), "Escape cancels the edit and keeps the card");
  await click(page, pageCdp, button("Modifier"), "Modifier in the card");
  await retypeByPaste(page, "Commentaire modifié depuis la fiche");
  await click(page, pageCdp, button("Enregistrer"), "Enregistrer");
  await until(async () => (await agent.get(first.annotation.id))?.annotation.comment === "Commentaire modifié depuis la fiche");
  assert.equal((await agent.get(first.annotation.id))?.annotation.comment, "Commentaire modifié depuis la fiche", "the edit reaches the notes folder");
  await assertModal(page, false, "edit saved in the card");
  console.log("ok: comment edited from the card");

  // Fiche : Supprimer, puis confirmer.
  await click(page, pageCdp, button("Supprimer"), "Supprimer in the card");
  await click(page, pageCdp, button("Confirmer la suppression"), "confirm");
  await sleep(800);
  assert.equal(await agent.get(first.annotation.id), null, "the note is removed from the notes folder");
  console.log("ok: note deleted from the card");

  // Menu : Modifier (replier le menu ferme aussi le champ), puis Supprimer sur la ligne, puis Oui.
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
  console.log("edit and delete test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
}
