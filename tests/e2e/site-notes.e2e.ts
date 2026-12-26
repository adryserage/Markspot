// Test on the dedicated Chrome (CDP 127.0.0.1:9223): "Whole site" in the notes menu. A note
// left at a temporary address can be seen, sent and deleted from another page of the same
// site, and a note from another origin never appears there.
// Run: npm run build && node tests/e2e/site-notes.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertModal, assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const SESSION = `essai-site-${process.pid}`;

const [site, other] = [await serveFixtures(), await serveFixtures()];
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const agent = await openAgentStore(await loadConfig());
const pages: Page[] = [];
let listener: ChildProcess | undefined;
let restoreLang: (() => Promise<void>) | undefined;

async function openPage(address: string): Promise<{ page: Page; dom: CDPSession }> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(address));
  await cdp.send("Target.createTarget", { url: address, ...WINDOW });
  const page = await opened;
  pages.push(page);
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  return { page, dom };
}
const find = async (comment: string) => (await agent.list({})).find((t) => t.annotation.comment === comment);
async function write(page: Page, selector: string, comment: string): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, `field ready for: ${comment}`);
  await page.keyboard.type(comment);
  await page.keyboard.press("Enter");
  await until(async () => Boolean(await find(comment)));
  assert.ok(await find(comment), `note saved: ${comment}`);
  await assertModal(page, false, `field closed after: ${comment}`);
}
const pins = async (dom: CDPSession) => (await flat(dom)).filter((n) => classes(n).includes("pin")).length;
const comments = async (dom: CDPSession) => (await flat(dom)).filter((n) => classes(n).includes("menu-comment")).map(textOf);
const menuToggle = (n: FlatNode) => n.nodeName === "BUTTON" && classes(n).includes("menu-toggle");
const starts = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text.startsWith(label);

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);

  const foreign = await openPage(`${other.url}ailleurs`);
  await write(foreign.page, "#acheter", "Note d'une autre origine");

  // A note at a throwaway address, then the same application changes address without reloading.
  const { page, dom } = await openPage(`${site.url}draft/1f3a`);
  await write(page, "#acheter", "Note du brouillon");
  assert.equal(await pins(dom), 1, "the note has its pin on its own page");
  await page.evaluate(() => history.pushState(null, "", "/accueil"));
  await until(async () => (await pins(dom)) === 0);
  assert.equal(await pins(dom), 0, "no pin from another page after the address changed");

  // No note here: the menu still opens, on the whole site.
  await click(page, dom, menuToggle, "menu toggle");
  assert.deepEqual(await comments(dom), ["Note du brouillon"], "the menu lists the note of the page that is gone, not the other origin");
  await click(page, dom, starts("Cette page"), "Cette page");
  assert.deepEqual(await comments(dom), [], "nothing on this page");
  await click(page, dom, menuToggle, "menu toggle");

  await write(page, "h1", "Note de l'accueil");
  await write(page, "#acheter", "Autre note de l'accueil");
  await click(page, dom, menuToggle, "menu toggle");
  assert.deepEqual(await comments(dom), ["Note de l'accueil", "Autre note de l'accueil"], "this page only by default");
  await click(page, dom, starts("Tout le site"), "Tout le site");
  assert.deepEqual((await comments(dom)).sort(), ["Autre note de l'accueil", "Note de l'accueil", "Note du brouillon"], "the whole site");
  console.log("ok: the menu lists the page, then the whole site, never another origin");

  // A session listens: "Send" on the draft's note, and only that one goes out.
  let output = "";
  listener = spawn(process.execPath, ["dist/cli.js", "listen", "--name", SESSION, "--url", site.url, "--timeout", "60"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, MARKSPOT_BYPASS: "0" } });
  listener.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  await until(async () => (await agent.listeners(site.url)).some((l) => l.name === SESSION));
  await click(page, dom, button("Envoyer"), "Envoyer on the note of the other page");
  await until(async () => output.includes("Note du brouillon"));
  assert.match(output, /Note du brouillon/, "the session received the note of the page that is gone");
  assert.doesNotMatch(output, /accueil/, "the notes of the open page were not sent");
  console.log("ok: a note of another page is sent alone");

  // "Clear all" applies only to the open page, even from the site view.
  await click(page, dom, button("Tout effacer"), "Tout effacer");
  await click(page, dom, button("Oui, effacer"), "Oui, effacer");
  await until(async () => !(await find("Note de l'accueil")) && !(await find("Autre note de l'accueil")));
  assert.equal(await find("Note de l'accueil"), undefined, "the notes of the open page are cleared");
  assert.ok(await find("Note du brouillon"), "the note of the other page stays");

  await click(page, dom, starts("Tout le site"), "Tout le site");
  await click(page, dom, button("Supprimer"), "Supprimer");
  await click(page, dom, button("Oui, supprimer"), "Oui, supprimer");
  await until(async () => !(await find("Note du brouillon")));
  assert.equal(await find("Note du brouillon"), undefined, "the note of the other page is deleted from here");
  assert.ok(await find("Note d'une autre origine"), "the other origin is untouched");
  console.log("ok: clear all stays on the page, one note of another page is deleted from here");
  console.log("site notes test passed");
} finally {
  listener?.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  for (const { url } of [site, other]) {
    await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  }
  for (const page of pages) await page.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  site.server.close();
  other.server.close();
}
