// Test on the dedicated Chrome (CDP 127.0.0.1:9223): "Create a GitHub issue". Opens a ticket from the card,
// then from the menu, and reads the address of the tab and the clipboard. github.com and linear.app are
// answered here: nothing leaves the computer.
// Run: npm run build && npm run e2e issue

import assert from "node:assert/strict";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { fr } from "../../src/core/i18n.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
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
const imageCopied = () => page!.evaluate(async () => (await navigator.clipboard.read())[0]?.types.includes("image/png") ?? false);
const tickets = () => context.pages().filter((p) => /^https:\/\/(github\.com|linear\.app)\//.test(p.url()));

/** Replaces what the field holds, then goes to "Open" with Enter, which opens nothing by itself. */
async function chooseTracker(text: string): Promise<void> {
  await assertTyping(page!, "the field of the ticket takes the typing");
  assert.ok(await shows(fr["issue.warning"]), "the person is told where the text goes, before the tab opens");
  await page!.keyboard.press("Control+A");
  await page!.keyboard.type(text);
  await page!.keyboard.press("Enter");
  await page!.waitForTimeout(500);
  assert.equal(tickets().length, 0, "Enter in the field opens nothing");
}
async function openTicket(press: () => Promise<void>): Promise<URL> {
  const opening = context.waitForEvent("page", { timeout: 15_000 });
  await press();
  const tab = await opening;
  await tab.waitForURL(/^https:/);
  const address = new URL(tab.url());
  await tab.close();
  await page!.bringToFront();
  assert.ok(await imageCopied(), "the close-up is in the clipboard");
  await page!.evaluate(() => navigator.clipboard.writeText("empty"));
  return address;
}

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await context.route(/^https:\/\/(github\.com|linear\.app)\//, (route) => route.fulfill({ contentType: "text/html", body: "<title>ticket</title>" }));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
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
    assert.deepEqual([tickets().length, await kept()], [0, null], `${leave} opens nothing and keeps nothing`);
  }
  await click(page, dom, button("Créer une issue GitHub"), "Créer une issue GitHub in the card");
  await chooseTracker("https://evil.test/acme/site");
  await click(page, dom, button("Ouvrir"), "Ouvrir");
  assert.ok(await shows(fr["issue.badTracker"]), "another site is refused");
  assert.equal(tickets().length, 0);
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
  await click(page, dom, inRow("Créer un ticket Linear"), "Créer un ticket Linear in the menu");
  await page.keyboard.press("Escape");
  console.log("ok: opened from the menu, on GitHub then on Linear");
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
