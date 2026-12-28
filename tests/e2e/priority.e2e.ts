// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the priority of a note, "Group by" in the notes menu,
// "Send this group", and the summary of the resolved notes for a pull request.
// Run: npm run build && node tests/e2e/priority.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { priorityOf } from "../../src/core/model.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertModal, assertTyping, button, classes, click, flat, isVisible, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const SESSION = `essai-priorite-${process.pid}`;
const CLAUDE = { kind: "agent", id: "claude-code", name: "Claude" } as const;

const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const agent = await openAgentStore(await loadConfig());
let page!: Page;
let dom!: CDPSession;
let listener: ChildProcess | undefined;
let restoreLang: (() => Promise<void>) | undefined;

const find = async (comment: string) => (await agent.list({ urlPrefix: url })).find((t) => t.annotation.comment === comment);
const priority = async (comment: string) => {
  const thread = await find(comment);
  return thread && [priorityOf(thread.annotation), thread.verified];
};
const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
/** The select under the label with this text. */
async function selectOf(label: string): Promise<FlatNode> {
  const nodes = await flat(dom);
  for (const span of nodes.filter((n) => n.nodeName === "SPAN" && textOf(n) === label)) {
    const select = nodes.find((n) => n.nodeName === "SELECT" && n.parentId === span.parentId);
    if (select && (await isVisible(dom, select))) return select;
  }
  assert.fail(`no list "${label}"`);
}
/** Like a person at the keyboard: the first letters of a choice select it, without opening the list. */
async function choose(label: string, letters: string): Promise<void> {
  await dom.send("DOM.focus", { nodeId: (await selectOf(label)).nodeId });
  await page.keyboard.type(letters);
  await page.waitForTimeout(1200); // letters typed within a second are one search
}
async function write(selector: string, comment: string, letters?: string): Promise<void> {
  const box = (await page.locator(selector).first().boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, `field ready for: ${comment}`);
  await page.keyboard.type(comment);
  // Enter saves from the list too.
  if (letters) await choose("Priorité", letters);
  await page.keyboard.press("Enter");
  await until(async () => Boolean(await find(comment)));
  assert.ok(await find(comment), `note saved: ${comment}`);
  await assertModal(page, false, `field closed after: ${comment}`);
}
/** The menu as read: each group, then its notes. */
async function groups(): Promise<string[][]> {
  const nodes = await flat(dom);
  const under = (n: FlatNode, root: FlatNode): boolean => {
    for (let at: FlatNode | undefined = n; at; at = nodes.find((p) => p.nodeId === at!.parentId)) if (at.nodeId === root.nodeId) return true;
    return false;
  };
  return nodes.filter(cls("menu-page")).map((group) => [
    ...nodes.filter((n) => n.nodeName === "STRONG" && under(n, group)).map(textOf),
    ...nodes.filter((n) => cls("menu-comment")(n) && under(n, group)).map(textOf),
  ]);
}
/** The button with this label, by its place: each read of the page gives new node ids. */
function nth(label: string, place: number): (n: FlatNode, text: string) => boolean {
  let seen = 0;
  return (n, text) => button(label)(n, text) && seen++ === place;
}
const count = async (label: string) => (await flat(dom)).filter((n) => button(label)(n, textOf(n))).length;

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

  // #acheter has a source hint (OffreBase.vue), the others have none.
  await write("#acheter", "Bouton illisible", "Bl");
  await write("h1", "Titre trop grand");
  await write("h2", "Bloc deja regle", "Bl");
  await write("p", "Marge a revoir");
  assert.deepEqual([await priority("Bouton illisible"), await priority("Titre trop grand")], [["blocker", true], ["normal", true]]);
  assert.ok(!("priority" in (await find("Titre trop grand"))!.annotation), "normal is not written");
  console.log("ok: a priority chosen in the box is saved, normal by default");

  // Escape on the list of priorities leaves the list, not the note being written.
  const box = (await page.locator("h1").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, "field ready");
  await dom.send("DOM.focus", { nodeId: (await selectOf("Priorité")).nodeId });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await assertModal(page, true, "the box is still open");
  await page.keyboard.press("Escape");
  await assertModal(page, false, "the second Escape closes it");

  // Changed afterwards, in the menu.
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  assert.deepEqual(await groups(), [], "by page, a single page is a plain list");
  await click(page, dom, nth("Modifier", 3), "Modifier on the last note");
  await choose("Priorité", "Fi");
  await click(page, dom, button("Enregistrer"), "Enregistrer");
  await until(async () => (await priority("Marge a revoir"))?.[0] === "polish");
  assert.deepEqual(await priority("Marge a revoir"), ["polish", true], "changed in the menu, still signed");
  assert.deepEqual((await flat(dom)).filter(cls("menu-priority")).map(textOf), ["Bloquante", "Bloquante", "Finition"], "a tag on the notes that are not normal");
  console.log("ok: the priority changes afterwards in the menu, and the note stays signed");

  await agent.resolve((await find("Bloc deja regle"))!.annotation.id, "Bloc élargi, voir http://localhost:3000/x et /home/jane/site/a.css.", CLAUDE);
  await until(async () => (await flat(dom)).filter(cls("state")).map(textOf).includes("Réglée"));

  await choose("Grouper par", "Pr");
  assert.deepEqual(await groups(), [["Bloquante", "Bouton illisible", "Bloc deja regle"], ["Normale", "Titre trop grand"], ["Finition", "Marge a revoir"]]);
  await choose("Grouper par", "Co");
  assert.deepEqual(await groups(), [["OffreBase.vue", "Bouton illisible"], ["Autres", "Bloc deja regle", "Titre trop grand", "Marge a revoir"]]);
  console.log("ok: grouped by priority, then by component, the notes without one under Autres");

  let output = "";
  listener = spawn(process.execPath, ["dist/cli.js", "listen", "--name", SESSION, "--url", url, "--timeout", "60"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, MARKSPOT_BYPASS: "0" } });
  listener.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const ended = new Promise<void>((resolve) => listener!.on("close", () => resolve()));
  await until(async () => (await agent.listeners(url)).some((l) => l.name === SESSION));
  await choose("Grouper par", "Pr");
  assert.equal(await count("Envoyer ce groupe"), 3, "a button on each group");
  await click(page, dom, nth("Envoyer ce groupe", 0), "Envoyer ce groupe of the first group, Bloquante");
  await ended; // it stops after a dispatch: the output is whole
  assert.match(output, /open, priority blocker: Bouton illisible/);
  assert.doesNotMatch(output, /Titre trop grand|Marge a revoir/, "the other groups stay");
  assert.doesNotMatch(output, /Bloc deja regle/, "a resolved note of the group stays");
  console.log("ok: a group is sent alone, with its open notes only");

  // Every note of a group resolved: nothing to send.
  await agent.resolve((await find("Bouton illisible"))!.annotation.id, "Contraste corrigé.", CLAUDE);
  await until(async () => (await flat(dom)).filter(cls("state")).filter((n) => textOf(n) === "Réglée").length === 2);
  assert.equal(await count("Envoyer ce groupe"), 2, "no button on the group without an open note");

  await click(page, dom, button("Copier le résumé pour une PR"), "Copier le résumé pour une PR");
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await until(async () => (await clipboard()).startsWith("## "));
  assert.equal(
    await clipboard(),
    "## Corrections visuelles (2 notes)\n\n### OffreBase.vue\n- [blocker] Bouton illisible : Contraste corrigé.\n\n### Autres\n- [blocker] Bloc deja regle : Bloc élargi, voir … et a.css.\n",
  );
  assert.ok(!(await flat(dom)).filter(cls("state")).map(textOf).includes("Copiée"), "the summary does not mark a note as copied");
  console.log("ok: the summary has the resolved notes, without a local address or an absolute path");
  console.log("priority test passed");
} finally {
  listener?.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
}
