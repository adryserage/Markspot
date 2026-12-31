// Test on the dedicated Chrome (CDP 127.0.0.1:9223): "Create a GitHub issue". Opens a ticket from the card,
// then from the menu, and reads the address of the tab and the clipboard. npm run e2e gives Chrome no
// network (own-chrome.ts): nothing leaves the computer. Then the note changes in the notes folder: another comment, a reply
// with a screenshot nobody signed, no signature at all.
// Run: npm run build && npm run e2e issue

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { fr } from "../../src/core/i18n.ts";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, openTab, startAnnotating } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const { url, server } = await serveFixtures();
const { origin } = new URL(url);
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const kept = () => inExtension<string | null>(CDP_URL, `chrome.storage.local.get("tracker:${origin}").then((s) => s["tracker:${origin}"] ?? null)`);
const shows = async (text: string) => (await flat(dom)).some((n) => textOf(n) === text);
const cls = (name: string) => (n: FlatNode) => n.nodeName === "BUTTON" && classes(n).includes(name);
/** The button of a row of the menu, not the one of the card. */
const inRow = (label: string) => (n: FlatNode, text: string) => button(label)(n, text) && classes(n).includes("small");
/** The button of the card, whatever it names. */
const inCard = (label: string) => (n: FlatNode, text: string) => button(label)(n, text) && !classes(n).includes("small");
const hasButton = async (pick: (n: FlatNode, text: string) => boolean) => (await flat(dom)).some((n) => pick(n, textOf(n)));
/** The width of the image in the clipboard, 0 without one. */
const copiedWidth = () => page!.evaluate(async () => {
  const [item] = await navigator.clipboard.read();
  return item?.types.includes("image/png") ? (await createImageBitmap(await item.getType("image/png"))).width : 0;
});
/** The tabs of tickets, by the address they were asked for: it stays there without a network, and nothing has to load. */
const tickets = async () => (await cdp.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page" && /^https:\/\/(github\.com|linear\.app)\//.test(t.url));

/** Replaces what the field holds, then goes to "Open" with Enter, which opens nothing by itself. */
async function chooseTracker(text: string): Promise<void> {
  await assertTyping(page!, "the field of the ticket takes the typing");
  assert.ok(await shows(fr["issue.warning"]), "the person is told where the text goes, before the tab opens");
  await page!.keyboard.press("Control+A");
  await page!.keyboard.type(text);
  await page!.keyboard.press("Enter");
  await page!.waitForTimeout(500);
  assert.equal((await tickets()).length, 0, "Enter in the field opens nothing");
}
async function openTicket(press: () => Promise<void>, covered = true): Promise<URL> {
  await press();
  // Kept as it is read: the address is empty for a moment, when the page that could not load takes its place.
  let tab: Awaited<ReturnType<typeof tickets>>[number] | undefined;
  await until(async () => (tab = (await tickets())[0]) !== undefined);
  assert.ok(tab, "a tab opens");
  const address = new URL(tab.url);
  await cdp.send("Target.closeTarget", { targetId: tab.targetId });
  await until(async () => (await tickets()).length === 0);
  assert.equal((await tickets()).length, 0, "only one tab opens");
  await page!.bringToFront();
  const width = await copiedWidth();
  assert.ok(covered ? width > 300 : width === 0, `the clipboard has ${covered ? "the covered close-up" : "no image"} (${width})`);
  await page!.evaluate(() => navigator.clipboard.writeText("empty"));
  return address;
}

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  page = await openTab(cdp, context, url);
  await assert.rejects(page.evaluate(() => fetch("https://example.com/", { mode: "no-cors" })), "this Chrome reaches the internet: run it with npm run e2e");
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, "the comment field takes the typing");
  await page.keyboard.type("Le bouton déborde");
  await page.keyboard.press("Enter");
  await until(async () => (await flat(dom)).some(cls("pin")));
  await page.waitForTimeout(800);

  // The card. Cancel and Escape leave without a tab.
  await click(page, dom, cls("pin"), "pin");
  for (const leave of ["Annuler", "Escape"]) {
    await click(page, dom, button("Créer une issue GitHub"), "Créer une issue GitHub in the card");
    await chooseTracker("acme/site");
    if (leave === "Escape") await page.keyboard.press("Escape");
    else await click(page, dom, button("Annuler"), "Annuler");
    await page.waitForTimeout(500);
    assert.ok(!(await shows(fr["issue.warning"])), `${leave} closes the form`);
    assert.deepEqual([(await tickets()).length, await kept()], [0, null], `${leave} opens nothing and keeps nothing`);
  }
  await click(page, dom, button("Créer une issue GitHub"), "Créer une issue GitHub in the card");
  await chooseTracker("https://evil.test/acme/site");
  await click(page, dom, button("Ouvrir"), "Ouvrir");
  assert.ok(await shows(fr["issue.badTracker"]), "another site is refused");
  assert.equal((await tickets()).length, 0);
  await chooseTracker("https://github.com/acme/site/issues");
  const github = await openTicket(() => page!.keyboard.press("Enter"));
  assert.equal(github.origin + github.pathname, "https://github.com/acme/site/issues/new");
  assert.equal(github.searchParams.get("title"), "Le bouton déborde");
  const body = github.searchParams.get("body")!;
  for (const part of ["Le bouton déborde\n", `- Page : \`${url}`, "- Élément : `#acheter`", "- Composant : `OffreBase` (`/src/components/OffreBase.vue`)", fr["issue.paste"]]) assert.ok(body.includes(part), `${part} in:\n${body}`);
  await until(() => shows(fr["issue.opened"]));
  assert.ok(await shows(fr["issue.opened"]), "the card says to paste the screenshot");
  assert.equal(await kept(), "acme/site");
  console.log("ok: opened from the card");

  // The menu: the repository is already there.
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  await click(page, dom, inRow("Créer une issue GitHub"), "Créer une issue GitHub in the menu");
  await assertTyping(page, "the field of the ticket takes the typing");
  assert.ok(await shows(fr["issue.warning"]), "the warning comes back each time");
  assert.equal((await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"))).pathname, "/acme/site/issues/new", "the choice is kept for the site");
  // A Linear team instead: the button takes its name.
  await click(page, dom, inRow("Créer une issue GitHub"), "Créer une issue GitHub in the menu");
  await chooseTracker("https://linear.app/acme/team/ENG/active");
  const linear = await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"));
  assert.equal(linear.origin + linear.pathname, "https://linear.app/team/ENG/new");
  assert.ok(linear.searchParams.get("description")!.includes("- Élément : `#acheter`"));
  await until(async () => (await flat(dom)).some((n) => inRow("Créer un ticket Linear")(n, textOf(n))));
  assert.ok(await hasButton(inCard("Créer un ticket Linear")), "the card that stayed open names Linear too");
  await click(page, dom, inRow("Créer un ticket Linear"), "Créer un ticket Linear in the menu");
  await chooseTracker("acme/site");
  await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"));
  await until(() => hasButton(inCard("Créer une issue GitHub")));
  assert.ok(await hasButton(inCard("Créer une issue GitHub")), "and GitHub again");
  console.log("ok: opened from the menu, on GitHub then on Linear");

  // Edited elsewhere while the form is open: the new comment does not leave before the person has read it.
  const config = await loadConfig();
  const [store, agent] = [await openHostStore(config), await openAgentStore(config)];
  const current = async () => (await store.list({ urlPrefix: url }))[0]!;
  const { id } = (await current()).annotation;
  const openForm = async () => {
    await click(page!, dom, inCard("Créer une issue GitHub"), "Créer une issue GitHub in the card");
    await assertTyping(page!, "the field of the ticket takes the typing");
  };
  await click(page, dom, cls("menu-toggle"), "menu toggle"); // closes the menu
  await openForm();
  assert.equal((await store.editComment(id, "Texte écrit ailleurs")).kind, "edited");
  await page.waitForTimeout(1500);
  await click(page, dom, button("Ouvrir"), "Ouvrir");
  await until(() => shows(fr["issue.changed"]));
  assert.ok(await shows(fr["issue.changed"]), "the person is asked to read the note again");
  assert.ok((await flat(dom)).some((n) => classes(n).includes("card-comment") && textOf(n) === "Texte écrit ailleurs"), "the card shows the new comment");
  assert.equal((await tickets()).length, 0, "nothing left");
  await openForm();
  const edited = await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"));
  assert.equal(edited.searchParams.get("title"), "Texte écrit ailleurs");
  // The same without a form: the open card follows.
  await store.editComment(id, "Encore changé");
  await until(() => shows("Encore changé"));
  assert.ok(await shows("Encore changé"), "the open card shows the comment written elsewhere");
  console.log("ok: a comment changed elsewhere is read again before it leaves");

  // A signed note, then a reply that nobody signed: only the close-up of the note is copied.
  const folder = dirname(store.capturePath(id, "zone"));
  const unsign = async (file: string, change = {}) => {
    const { integrity: _integrity, ...rest } = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...rest, ...change }));
  };
  await agent.resolve(id, "Corrigé", { kind: "agent", id: "claude-code", name: "Claude" });
  const reply = { turnId: "01JD8000000000000000000009", resolvedAt: (await current()).resolution!.resolvedAt, text: "Encore", captures: sampleNote(id).captures, pngs: { zone: PNG, context: PNG } };
  assert.equal((await store.reply(id, reply)).kind, "replied");
  await unsign(join(folder, "turns", "2.json"));
  assert.deepEqual([(await current()).verified, (await current()).turns?.at(-1)?.verified], [true, false]);
  const reopenCard = async () => {
    await page!.reload();
    await page!.bringToFront();
    await startAnnotating(cdp, page!);
    await until(() => hasButton(cls("pin")));
    await page!.waitForTimeout(500);
    await click(page!, dom, cls("pin"), "pin");
  };
  await reopenCard();
  await openForm();
  const mixed = await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"));
  assert.ok(mixed.searchParams.get("body")!.includes(fr["issue.paste"]));
  // Not signed any more: no image, and the ticket does not ask for it.
  await unsign(join(folder, "annotation.json"), { comment: "Demande à @octocat", revision: 99 });
  await until(async () => (await inExtension<boolean>(CDP_URL, `markspot.threads().some((t) => t.verified === false)`)));
  await reopenCard();
  await openForm();
  const unsigned = await openTicket(() => click(page!, dom, button("Ouvrir"), "Ouvrir"), false);
  assert.ok(!unsigned.searchParams.get("body")!.includes(fr["issue.paste"]));
  assert.ok(unsigned.searchParams.get("body")!.includes("`Demande à @octocat`"), "the text nobody signed stays in its code");
  await until(() => shows(fr["issue.openedNoImage"].replace("{error}", fr["issue.uncovered"])));
  assert.ok(await shows(fr["issue.openedNoImage"].replace("{error}", fr["issue.uncovered"])), "the card says why");
  console.log("ok: only the close-up signed with the note is copied");
  console.log("issue test passed");
} finally {
  if (page) {
    await click(page, dom, button("Tout effacer"), "Tout effacer")
      .then(() => click(page!, dom, button("Oui, effacer"), "Oui, effacer"))
      .catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
    await page.close().catch(() => undefined);
  }
  await inExtension(CDP_URL, `chrome.storage.local.remove("tracker:${origin}")`).catch(() => undefined);
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await browser.close().catch(() => undefined);
  server.close();
}
