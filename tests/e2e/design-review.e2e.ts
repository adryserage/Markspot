// Test on the dedicated Chrome: the design review of the menu finds the values written by hand where a variable of
// :root is equal or close, changes nothing in the page, and saves a note only when the person does.
// Run: npm run build && npm run e2e design-review

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertModal, assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const ELEMENTS = 5000;
const RULES = 2000;
/** The longest the page may wait. */
const LIMIT_MS = 200;

const html = await readFile(join(import.meta.dirname, "../fixtures/design-review.html"), "utf8");
/** Every element has a value to report, every rule declares a reviewed property. */
const BIG = `<!doctype html><title>Big</title><style>:root { --space-4: 16px; --brand: #1d4ed8 }
${Array.from({ length: RULES }, (_, i) => (i % 2 ? `.u${i}, .x > .u${i} { padding: 15px; color: #1d4ed8 }` : `.u${i + 1}, .none .y${i} { margin: ${i % 7}px; border-radius: 3px }`)).join("\n")}</style>
${Array.from({ length: ELEMENTS / 5 }, (_, i) => `<div class="x"><p class="u${(i * 2 + 1) % RULES}">a</p><p class="u${(i * 6 + 1) % RULES}">b</p><p class="u1">c</p><p class="u3">d</p></div>`).join("\n")}`;
const PAGES: Record<string, string> = {
  "/big": BIG,
  "/bare": '<!doctype html><title>Bare</title><style>.a { --local: 15px; padding: 15px; color: #1d4ed8 }</style><p class="a" style="margin: 15px">No token</p>',
};
const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0]!;
  const css = path === "/cdn.css";
  response.writeHead(200, { "content-type": `text/${css ? "css" : "html"}; charset=utf-8` });
  response.end(css ? ".lost { padding: 3px !important }" : (PAGES[path] ?? html.replace("{{CDN}}", `${cdn}cdn.css`)));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const cdn = url.replace("127.0.0.1", "localhost");

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
let restoreLang: (() => Promise<void>) | undefined;

async function open(address: string): Promise<{ page: Page; dom: CDPSession }> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(address));
  await cdp.send("Target.createTarget", { url: address, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  return { page, dom };
}

const attribute = (n: FlatNode, name: string) => (n.attributes ?? [])[(n.attributes ?? []).indexOf(name) + 1];
/** The lines of the list: the rule, the number of elements, the value and its token. */
async function rows(dom: CDPSession): Promise<string[]> {
  const nodes = await flat(dom);
  return nodes.filter((n) => classes(n).includes("review-gap")).map((row) => nodes.filter((n) => n.parentId === row.nodeId && n.nodeType === 1).map(textOf).join(" | "));
}
async function status(dom: CDPSession): Promise<string> {
  const nodes = await flat(dom);
  const review = nodes.find((n) => classes(n).includes("review"))!;
  const node = nodes.find((n) => n.parentId === review.nodeId && classes(n).includes("hint"))!;
  return node.attributes?.includes("hidden") ? "" : textOf(node);
}
/** The sign of each outline in the window. */
const signs = async (dom: CDPSession) => (await flat(dom)).filter((n) => classes(n).includes("gap")).map((n) => attribute(n, "data-sign")!).sort();
async function finished(dom: CDPSession, reading: string): Promise<void> {
  await until(async () => ![reading, ""].includes(await status(dom)));
}
/** Clicks the line of a rule. */
const row = (rule: string) => (page: Page, dom: CDPSession) => click(page, dom, (n, text) => n.nodeName === "CODE" && text === rule, rule);
const notes = async () => (await store.list({ urlPrefix: url })).map((one) => one.annotation);
/** What the page sees of itself, without the host element of Markspot. */
const markup = (page: Page) => page.evaluate(() => {
  const copy = document.documentElement.cloneNode(true) as Element;
  copy.querySelector("markspot-overlay")?.remove();
  return copy.outerHTML;
});
/** How long the page's thread worked in this time. */
async function work(dom: CDPSession, page: Page, ms: number): Promise<number> {
  const total = async () => ((await dom.send("Performance.getMetrics")) as { metrics: { name: string; value: number }[] }).metrics.find((m) => m.name === "TaskDuration")!.value * 1000;
  const before = await total();
  await page.waitForTimeout(ms);
  return Math.round((await total()) - before);
}

try {
  await loadExtension(cdp, CDP_URL);
  const { page, dom } = await open(url);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => {
    const seen = window as unknown as { changes: string[] };
    seen.changes = [];
    const own = (node: Node) => node.nodeName === "MARKSPOT-OVERLAY";
    new MutationObserver((records) => {
      for (const { type, target, attributeName, addedNodes, removedNodes } of records) {
        const nodes = [...addedNodes, ...removedNodes];
        if (!own(target) && !(nodes.length > 0 && nodes.every(own))) seen.changes.push(`${type} ${target.nodeName} ${attributeName ?? ""}`);
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  });
  const before = await markup(page);

  assert.equal(await status(dom), "", "nothing runs before the mode is on");
  assert.deepEqual(await signs(dom), []);
  await click(page, dom, button("Design review"), "Design review");
  await finished(dom, "Reading the styles of the page…");
  const expected = [
    ".cta | 12 elements | color: #1d4ed8 = var(--brand-600)",
    ".card | 4 elements | padding: 15px ≈ var(--space-4) (16px)",
    "element.style | 2 elements | border-radius: 6px = var(--radius-md)",
    ".badge | 1 element | font-size: 13px ≈ var(--text-sm) (14px)",
    ".sides | 1 element | padding-inline: 15px ≈ var(--space-4) (16px)",
    ".deep | 1 element | background-color: oklch(0.5 0.1 260) = var(--deep)",
    ".framed | 1 element | border-color: #1d4ed9 ≈ var(--brand-600) (#1d4ed8)",
    ".both | 1 element | color: #1d4ed8 = var(--brand-600)",
    ".both | 1 element | font-size: 13px ≈ var(--text-sm) (14px)",
  ];
  assert.deepEqual(await rows(dom), expected, "var(), a beaten, inherited or hidden value, and keywords are never reported");
  assert.equal(await status(dom), "9 hard-coded values. Click one to write a note. 1 style sheet from another site could not be read: it was ignored.");
  assert.deepEqual(await signs(dom), [...Array(15).fill("="), "= ≈", ...Array(7).fill("≈")].sort(), "one outline per element, equal or close");
  console.log("ok: equal and close values, grouped by rule, and never one that goes through var()");

  // The outlines follow the page: those out of the window go.
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await until(async () => (await signs(dom)).length === 0);
  assert.deepEqual(await signs(dom), []);
  await page.evaluate(() => scrollTo(0, 0));
  await until(async () => (await signs(dom)).length === 23);
  assert.equal((await signs(dom)).length, 23);

  // A click opens a note to read again: nothing is saved until the person does.
  await row(".card")(page, dom);
  await assertTyping(page, "the note is open");
  assert.deepEqual(await notes(), [], "a click saves nothing");
  await row(".badge")(page, dom);
  assert.ok((await flat(dom)).some((n) => textOf(n) === "Save or cancel the open note first."), "the open note is kept");
  await click(page, dom, button("Cancel"), "Cancel");
  await assertModal(page, false, "cancelled");
  assert.deepEqual(await notes(), [], "nor does cancelling");
  await row(".badge")(page, dom);
  await assertTyping(page, "the note is open again");
  await page.keyboard.press("End");
  await page.keyboard.type(" Thanks.");
  await page.keyboard.press("Enter");
  await until(async () => (await notes()).length > 0);
  const [note, ...others] = await notes();
  assert.equal(note?.comment, "font-size: 13px is hard-coded in .badge. The closest token is var(--text-sm) (14px). Replace it if the difference is not intended. Thanks.");
  assert.equal(note.mark.anchor.selector, "#badge");
  assert.deepEqual(others, [], "one note only");
  await assertModal(page, false, "saved");
  assert.equal((await rows(dom)).length, 9, "the results stay for the next note");
  console.log("ok: a click opens a filled note, saved only by the person");

  // The language changes while the results are on screen.
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await until(async () => (await status(dom)).startsWith("9 écarts"));
  assert.match(await status(dom), /^9 écarts\. .* 1 feuille de style d'un autre site/);
  await row(".card")(page, dom);
  await assertTyping(page, "the note is open in French");
  await page.keyboard.press("Enter");
  await until(async () => (await notes()).length > 1);
  const texts = async () => (await notes()).map((one) => one.comment);
  assert.ok((await texts()).includes("padding: 15px est écrit en dur dans .card. Le jeton le plus proche est var(--space-4) (16px). Remplace-le si l'écart n'est pas voulu."), JSON.stringify(await texts()));
  await assertModal(page, false, "saved");
  await row("element.style")(page, dom);
  await assertTyping(page, "the note on a style attribute is open");
  await page.keyboard.press("Enter");
  await until(async () => (await notes()).length > 2);
  assert.ok((await texts()).includes("border-radius: 6px est écrit en dur dans l'attribut style. Remplace la valeur par var(--radius-md), qui est la même."), JSON.stringify(await texts()));
  await assertModal(page, false, "saved");

  // An element that left the page.
  await page.evaluate(() => {
    const seen = window as unknown as { changes: string[]; before: string[] };
    seen.before = [...seen.changes];
  });
  assert.equal(await markup(page), before, "the page is as it was");
  assert.deepEqual(await page.evaluate(() => (window as unknown as { before: string[] }).before), [], "and never changed meanwhile");
  await page.evaluate(() => document.querySelector("#badge")!.remove());
  await row(".badge")(page, dom);
  assert.ok((await flat(dom)).some((n) => textOf(n).startsWith("Cet élément n'est plus dans la page")));
  assert.equal((await notes()).length, 3);

  // Another address in the same application, then the button, then Escape: nothing is left each time.
  const isOff = async (when: string) => {
    await until(async () => (await status(dom)) === "");
    assert.equal(await status(dom), "", when);
    assert.deepEqual(await signs(dom), [], when);
    assert.deepEqual(await rows(dom), [], when);
  };
  await page.evaluate(() => history.pushState(null, "", "/other"));
  await isOff("the address changed");
  const start = async () => {
    await click(page, dom, button("Revue de design"), "Revue de design");
    await finished(dom, "Lecture des styles de la page…");
    assert.equal((await rows(dom)).length, 8);
  };
  await start();
  await click(page, dom, button("Revue de design"), "Revue de design");
  await isOff("the button was clicked again");
  await start();
  await page.keyboard.press("Escape");
  await isOff("annotation mode is off");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("ok: the page never changed, and nothing is left once the mode is off");

  const bare = await open(`${url}bare`);
  await click(bare.page, bare.dom, button("Revue de design"), "Revue de design");
  await finished(bare.dom, "Lecture des styles de la page…");
  assert.match(await status(bare.dom), /^Cette page n'a aucune variable de couleur ou de taille dans :root/);
  assert.deepEqual([await signs(bare.dom), await rows(bare.dom)], [[], []]);
  await bare.page.close();
  console.log("ok: a page without a token says so");

  const big = await open(`${url}big`);
  assert.equal(await big.page.evaluate(() => document.body.querySelectorAll("*").length), ELEMENTS);
  await big.dom.send("Performance.enable");
  const toggle = async () => {
    const nodes = await flat(big.dom);
    const { model } = (await big.dom.send("DOM.getBoxModel", { nodeId: nodes.find((n) => classes(n).includes("review-toggle"))!.nodeId })) as { model: { content: number[] } };
    await big.page.mouse.click(model.content[0]! + 20, model.content[1]! + 5);
  };
  // Stopped in the middle of the reading: the work ends there.
  await toggle();
  const during = await work(big.dom, big.page, 100);
  await toggle();
  const left = await work(big.dom, big.page, 500);
  assert.equal(await status(big.dom), "");
  assert.deepEqual([await signs(big.dom), await rows(big.dom)], [[], []]);
  console.log(`stopped in the middle: ${during} ms of work in the 100 ms before, ${left} ms in the 500 ms after`);
  assert.ok(left < 200, `the page still worked for ${left} ms after the end`);

  // The page watches its own thread, as the person feels it.
  await big.page.evaluate(() => {
    const seen = window as unknown as { longest: number; began: number; busy: number };
    let last = performance.now();
    Object.assign(seen, { longest: 0, began: 0, busy: 0 });
    addEventListener("pointerdown", () => ((seen.began = performance.now()), (seen.longest = 0), (seen.busy = 0)), { capture: true });
    const tick = new MessageChannel();
    tick.port1.onmessage = () => {
      const now = performance.now();
      // The reading takes slices of 8 ms: it is over once the thread stays free for a while.
      if (now - last > 4 && now - (seen.busy || now) < 300) seen.busy = now;
      seen.longest = Math.max(seen.longest, now - last);
      last = now;
      tick.port2.postMessage(0);
    };
    tick.port2.postMessage(0);
  });
  await toggle();
  await big.page.waitForTimeout(4000); // nothing is asked of the page meanwhile: reading the overlay would block it
  const { longest, total } = await big.page.evaluate(() => {
    const { longest, busy, began } = window as unknown as { longest: number; began: number; busy: number };
    return { longest: Math.round(longest), total: Math.round(busy - began) };
  });
  await finished(big.dom, "Lecture des styles de la page…");
  const found = await rows(big.dom);
  assert.ok(found.length >= 1000, `${found.length} lines`);
  assert.ok((await signs(big.dom)).length > 10);
  console.log(`${ELEMENTS} elements, ${RULES} rules, ${found.length} lines: ${total} ms in all, the page was blocked for ${longest} ms at most`);
  assert.ok(longest < LIMIT_MS, `the page was blocked for ${longest} ms`);
  await big.page.close();
  console.log("design review test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url });
  await browser.close();
  server.close();
}
