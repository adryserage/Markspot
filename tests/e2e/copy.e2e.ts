// Essai sur le Chrome dédié (CDP 127.0.0.1:9223) : « Copier pour Claude ». Écrit une note, la copie
// depuis la boîte, le menu et la fiche, et lit le presse-papiers comme le ferait la personne.
// Marche avec ou sans programme local : sans lui, « Envoyer à Claude » est désactivé et le dit.
// Lancer : npm run build && node tests/e2e/copy.e2e.ts

import assert from "node:assert/strict";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

async function inWorker(expression: string): Promise<unknown> {
  const direct = await connectCdp(CDP_URL);
  try {
    return await evaluateInExtension(direct, EXTENSION_ID, expression);
  } finally {
    direct.close();
  }
}
const clipboard = () => page!.evaluate(() => navigator.clipboard.readText());
async function openNote(selector: string): Promise<void> {
  const box = (await page!.locator(selector).boundingBox())!;
  await page!.mouse.click(box.x + 10, box.y + box.height / 2);
  await until(async () => (await flat(dom)).some((n) => button("Enregistrer la note")(n, textOf(n))));
  await page!.waitForTimeout(400);
}
const states = async (dom: CDPSession) => (await flat(dom)).filter((n) => classes(n).includes("state")).map(textOf);
const cls = (name: string) => (n: FlatNode) => n.nodeName === "BUTTON" && classes(n).includes(name);
/** Celui de la boîte ou de la fiche, pas le bouton express du même nom. */
const copyButton = (n: FlatNode, text: string) => button("Copier pour Claude")(n, text) && !classes(n).includes("quick-button");
const starts = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text.startsWith(label);

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  // Sans programme local, l'extension l'attend quelques secondes avant de montrer le menu.
  const menuShown = () => flat(dom).then((nodes) => {
    const toggle = nodes.find(cls("menu-toggle"));
    return toggle ? dom.send("DOM.getBoxModel", { nodeId: toggle.nodeId }).then(() => true, () => false) : false;
  });
  await until(menuShown);
  const connected = (await inWorker("markspot.status().connected")) as boolean;
  console.log(`local program: ${connected ? "present" : "missing"}`);

  // La boîte : l'image d'abord, puis le texte. « Copier pour Claude » garde aussi la note.
  await openNote("#acheter");
  await page.keyboard.type("Le bouton déborde");
  await click(page, dom, button("Copier la capture"), "Copier la capture in the box");
  // Chrome encode l'image après coup.
  await until(() => page!.evaluate(async () => (await navigator.clipboard.read())[0]?.types.includes("image/png") ?? false));
  const image = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item!.getType("image/png"));
    return { width: bitmap.width, height: bitmap.height };
  });
  assert.ok(image.width > 300 && image.height > 20, `the close-up is in the clipboard (${image.width}x${image.height})`);
  await click(page, dom, copyButton, "Copier pour Claude in the box");
  await until(async () => (await clipboard()).includes("Le bouton déborde"));
  const first = await clipboard();
  for (const part of [`— ${url}`, "**Demande :** Le bouton déborde", "`#acheter`", "`Acheter`", "`OffreBase` (`/src/components/OffreBase.vue`)", "- Écran : "]) {
    assert.ok(first.includes(part), `copied text has ${part}:\n${first}`);
  }

  // Un formulaire : ce qui est tapé dans un champ ne part pas.
  await openNote("input");
  await page.keyboard.type("Champ trop petit");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);

  await click(page, dom, cls("menu-toggle"), "menu toggle");
  assert.ok((await states(dom)).includes("Copiée"), "the copied note says so");
  if (!connected) {
    const send = (await flat(dom)).filter((n) => n.nodeName === "BUTTON" && textOf(n) === "Envoyer à Claude" && (n.attributes ?? []).includes("title"));
    assert.ok(send.some((n) => n.attributes!.includes("disabled")), "Send to Claude is off without the local program");
  }
  await click(page, dom, starts("Copier toutes les notes ouvertes (2)"), "Copier toutes les notes ouvertes");
  await until(async () => (await clipboard()).includes("Champ trop petit"));
  const all = await clipboard();
  assert.equal(all.match(/^## Note \d+/gm)?.length, 2, `one block with both notes:\n${all}`);
  assert.ok(!all.includes("ne-pas-lire"), "the text typed in a field is not copied");
  assert.deepEqual((await states(dom)).filter((s) => s !== "Copiée"), [], "both notes are copied");

  await click(page, dom, button("JSON"), "JSON");
  await until(async () => (await clipboard()).startsWith("{"));
  const json = JSON.parse(await clipboard()) as { format: string; annotations: { comment: string; png: { zone: null } }[] };
  assert.equal(json.format, "markspot-export");
  assert.deepEqual(json.annotations.map((a) => [a.comment, a.png.zone]), [["Le bouton déborde", null], ["Champ trop petit", null]]);

  // La fiche.
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  await click(page, dom, cls("pin"), "pin");
  await click(page, dom, copyButton, "Copier pour Claude in the card");
  await until(async () => (await clipboard()).startsWith("Notes prises"));
  assert.equal((await clipboard()).match(/^## Note \d+/gm)?.length, 1, "the card copies its note alone");
  console.log("ok: copied from the box, the menu and the card, as Markdown, JSON and image");
  console.log("copy test passed");
} finally {
  if (page) {
    // Retire les notes de l'essai, en file ou chez le programme local, par le même chemin que le menu.
    await click(page, dom, button("Tout effacer"), "Tout effacer")
      .then(() => click(page!, dom, button("Oui, effacer"), "Oui, effacer"))
      .catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
    await page.close().catch(() => undefined);
  }
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await browser.close().catch(() => undefined);
  server.close();
}
