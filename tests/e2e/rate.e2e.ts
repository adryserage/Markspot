// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the review link shows only once, from
// three notes resolved by Claude on, and the page makes no request for it.
// Needs the local program. Run: npm run build && node tests/e2e/rate.e2e.ts

import assert from "node:assert/strict";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, button, classes, click, flat, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const inWorker = async (expression: string): Promise<unknown> => {
  const direct = await connectCdp(CDP_URL);
  try {
    return await evaluateInExtension(direct, EXTENSION_ID, expression);
  } finally {
    direct.close();
  }
};
const CLAUDE = { kind: "agent", id: "claude-code", name: "Claude Code" } as const;
const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
const shown = async (name: string) => (await flat(dom)).some(cls(name));

try {
  await inWorker(`chrome.storage.local.remove("rateShown")`).catch(() => null);
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  const requests: string[] = [];
  context.on("request", (r) => void (r.url().startsWith("http") && !r.url().startsWith(url) && requests.push(r.url())));
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  for (const [i, text] of ["25 ans", "52 projets", "48 villes"].entries()) {
    const box = (await page.getByText(text).boundingBox())!;
    await page.mouse.click(box.x + 5, box.y + box.height / 2);
    await until(() => shown("composer"));
    await assertTyping(page, "the field takes the typing");
    await page.keyboard.type(`Note d'avis ${i + 1}`);
    await page.keyboard.press("Enter");
    await until(async () => !(await shown("composer")));
  }

  const store = await openAgentStore(await loadConfig());
  const mine = async () => (await store.list({ urlPrefix: url })).map((t) => t.annotation.id);
  await until(async () => (await mine()).length === 3);
  const ids = await mine();
  assert.equal(ids.length, 3);

  const openPin = async () => {
    await click(page!, dom, cls("pin"), "pin");
    await until(() => shown("card"));
    await page!.waitForTimeout(500);
  };
  const resolvedPins = async () => (await flat(dom)).filter((n) => cls("pin")(n) && classes(n).includes("resolved")).length;
  for (const id of ids.slice(0, 2)) await store.resolve(id, "Corrigé.", CLAUDE);
  await until(async () => (await resolvedPins()) === 2);
  // On a computer that is already in use, older notes count too: the link would rightly show here.
  if ((await store.list({})).filter((t) => t.resolution?.author.kind === "agent").length < 3) {
    await openPin();
    assert.equal(await shown("card-rate"), false, "the link came before the third note");
    await click(page, dom, button("Fermer"), "Fermer");
  } else console.log("skipped: the link before the third note, this computer already has three");

  await store.resolve(ids[2]!, "Corrigé.", CLAUDE);
  await until(async () => (await resolvedPins()) === 3);
  await openPin();
  assert.equal(await shown("card-rate"), true, "no link after three notes resolved by Claude");
  const link = (await flat(dom)).find(cls("card-rate"))!;
  assert.ok(link.attributes!.includes(`https://chromewebstore.google.com/detail/${EXTENSION_ID}/reviews`));
  await click(page, dom, button("Fermer"), "Fermer");
  await openPin();
  assert.equal(await shown("card-rate"), false, "the link came back");
  await click(page, dom, button("Fermer"), "Fermer");
  assert.deepEqual(requests, [], "a request left the page");
  assert.equal(await inWorker(`chrome.storage.local.get("rateShown").then((k) => k.rateShown)`), true, "not remembered after a restart");
  const { name, short_name } = (await inWorker("chrome.runtime.getManifest()")) as { name: string; short_name: string };
  assert.match(name, /^Markspot ?: /);
  assert.equal(short_name, "Markspot");
  console.log("ok: the review link shows once, after three notes resolved by Claude");
  console.log("rate test passed");
} finally {
  if (page) {
    await click(page, dom, button("Tout effacer"), "Tout effacer")
      .then(() => click(page!, dom, button("Oui, effacer"), "Oui, effacer"))
      .catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
    await page.close().catch(() => undefined);
  }
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await browser.close().catch(() => undefined);
  server.close();
}
