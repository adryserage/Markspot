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
  "/moving": `<!doctype html><title>Moving</title><style>:root { --red: #ff0000; --brand: #1d4ed8; --space: 16px; --large: 32px } @keyframes a { from, to { color: var(--brand) } }
    .on, .off { color: red } .on { animation: a 1s infinite }
    @keyframes grow { from { padding-top: 16px } to { padding-top: var(--large) } } .card { padding-top: 16px; animation: grow 1s -2s forwards }
    @keyframes lift { to { margin-top: var(--large) } } .done { margin-top: 16px; animation: lift 1s -2s forwards } .held { margin-top: 16px; animation: lift 1s paused }
    @keyframes nudge { from { margin-left: 0px } to { margin-left: 2px } } .added { margin-left: 16px; animation: nudge 1s -2s forwards; animation-composition: add }
    @keyframes pulse { 50% { margin-top: var(--large) } } .back { margin-top: 16px; animation: pulse 1s -2s forwards } .middle { margin-top: 16px; animation: pulse 1s -0.5s paused }
    @keyframes stay { 50%, 100% { margin-top: var(--large) } } .stay { margin-top: 16px; animation: stay 1s linear -0.75s paused } .leave { margin-top: 16px; animation: stay 1s linear -0.25s paused }
    @layer high, low; @keyframes first { from, to { color: var(--brand) } } @layer low { @keyframes first { to { color: var(--brand) } } }
    @layer low { @keyframes last { to { color: var(--brand) } } } @keyframes last { from, to { color: var(--brand) } }
    @layer low { @keyframes named { from, to { color: var(--brand) } } } @layer high { @keyframes named { to { color: var(--brand) } } }
    .first { color: red; animation: first 1s infinite } .last { color: red; animation: last 1s infinite } .named { color: red; animation: named 1s infinite }
    @keyframes logical { to { margin-inline-start: var(--large) } } .logical { margin-left: 16px; animation: logical 1s -2s forwards }
    @keyframes fall { from { margin-top: var(--large) } } .soon { margin-top: 16px; animation: fall 1s 3600s backwards } .later { margin-top: 16px; animation: lift 1s 3600s backwards }
    .blink { margin-top: 16px; animation: fall 1s infinite step-end } .jump { margin-top: 16px; animation: fall 1s infinite step-start }
    .step { margin-top: 16px; animation: fall 1s -0.1s paused steps(4) } .stepped { margin-top: 16px; animation: fall 1s -0.3s paused steps(4) }</style>
    <p class="on">Animated</p><p class="off">Still</p><p class="card">Written first frame</p><p class="done">Over</p><p class="held">Held</p><p class="added">Added</p>
    <p class="back">Back to its rule</p><p class="middle">Held on the written frame</p><p class="stay">Between two written frames</p><p class="leave">Leaving its rule</p>
    <p class="first">First</p><p class="last">Last</p><p class="named">Named</p>
    <p class="logical">Logical end</p><p class="soon">Waits on its written frame</p><p class="later">Waits on its rule</p>
    <p class="blink">Never on its rule</p><p class="jump">Always on its rule</p><p class="step">Before the first step</p><p class="stepped">After it</p>`,
  "/shell": `<!doctype html><title>Shell</title><style>:root { --space: 16px } body { margin: 0; height: 100vh; overflow: hidden } p { margin: 0; padding: 15px }
    #panel { height: 0; transition: height 0.3s } #panel.open { height: 100px }</style><div id="panel"></div><p>One</p><p>Two</p>`,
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
    ".ring | 1 element | color: #00ff00 = var(--ring)",
    ".inner | 1 element | padding: 15px ≈ var(--gap-l) (16px)",
    ".own | 1 element | padding: 1rem = var(--gap-l)",
    ".layered | 1 element | padding-top: 15px ≈ var(--space-4) (16px)",
    ".layered | 1 element | padding-top: 15px ≈ var(--space-4) (16px)",
    ".waiting | 1 element | color: #1d4ed8 = var(--brand-600)",
    ".strong | 1 element | color: #1d4ed8 = var(--brand-600)",
    ".added | 1 element | margin-left: 16px = var(--space-4)",
    ".partial | 1 element | padding-top: 15px ≈ var(--space-4) (16px)",
    ".same | 1 element | color: #00ff00 = var(--ring)",
    ".same | 1 element | padding: 16px = var(--space-4)",
  ];
  assert.deepEqual(await rows(dom), expected, "var(), a beaten, inherited, animated or hidden value, and keywords are never reported");
  assert.equal(await status(dom), "20 hard-coded values. Click one to write a note. 1 style sheet from another site could not be read: it was ignored.");
  assert.deepEqual(await signs(dom), [...Array(21).fill("="), "= ≈", ...Array(11).fill("≈")].sort(), "one outline per element, equal or close");
  console.log("ok: equal and close values, grouped by rule, and never one that goes through var()");

  // The outlines follow the page: those out of the window go.
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await until(async () => (await signs(dom)).length === 0);
  assert.deepEqual(await signs(dom), []);
  await page.evaluate(() => scrollTo(0, 0));
  await until(async () => (await signs(dom)).length === 33);
  assert.equal((await signs(dom)).length, 33);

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
  assert.equal((await rows(dom)).length, 20, "the results stay for the next note");

  // A note being edited in its card is kept too.
  await until(async () => (await flat(dom)).some((n) => classes(n).includes("pin"))); // drawn a little after the note is saved
  await click(page, dom, (n) => classes(n).includes("pin"), "pin");
  await click(page, dom, (n, text) => button("Edit")(n, text) && !classes(n).includes("small"), "Edit in the card");
  await assertTyping(page, "the comment is a field");
  await page.keyboard.press("End");
  await page.keyboard.type(" Edited.");
  await row(".card")(page, dom);
  assert.ok((await flat(dom)).some((n) => textOf(n) === "Save or cancel the open note first."), "the edit is kept");
  await click(page, dom, button("Save"), "Save");
  await until(async () => (await notes())[0]!.comment.endsWith(" Edited."));
  assert.match((await notes())[0]!.comment, /^font-size: 13px .* Thanks\. Edited\.$/);
  await assertModal(page, false, "edited");
  console.log("ok: a click opens a filled note, saved only by the person");

  // The language changes while the results are on screen.
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await until(async () => (await status(dom)).startsWith("20 écarts"));
  assert.match(await status(dom), /^20 écarts\. .* 1 feuille de style d'un autre site/);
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
  /** Runs this in the page just after the next click, while it scrolls to the element, before the note would open. */
  const soon = (code: string) => page.evaluate((text) => addEventListener("click", () => setTimeout(text, 20), { capture: true, once: true }), code);
  await soon('document.querySelector(".sides").remove()');
  await row(".sides")(page, dom);
  const gone = async () => (await flat(dom)).some((n) => textOf(n).startsWith("Cet élément n'est plus dans la page"));
  await until(gone);
  assert.ok(await gone(), "the element left meanwhile");
  await assertModal(page, false, "the element left meanwhile");
  for (let i = 0; i < 2; i++) await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle"); // opened again, the menu has no message
  assert.ok(!(await gone()));
  await page.evaluate(() => document.querySelector("#badge")!.remove());
  await row(".badge")(page, dom);
  assert.ok(await gone());
  assert.equal((await notes()).length, 3);

  // The same for another address: no note opens.
  await soon('history.pushState(null, "", "/meanwhile")');
  await row(".card")(page, dom);
  await page.waitForTimeout(500);
  await assertModal(page, false, "the address changed meanwhile");
  assert.equal(await status(dom), "", "the review is over");
  await click(page, dom, button("Revue de design"), "Revue de design");
  await finished(dom, "Lecture des styles de la page…");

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
    assert.equal((await rows(dom)).length, 18);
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

  // Every sheet can be read here: only the animation says that the red of its rule does not show.
  const moving = await open(`${url}moving`);
  await click(moving.page, moving.dom, button("Revue de design"), "Revue de design");
  await finished(moving.dom, "Lecture des styles de la page…");
  assert.deepEqual(await rows(moving.dom), [
    ".on, .off | 1 élément | color: red = var(--red)",
    ".held | 1 élément | margin-top: 16px = var(--space)",
    ".added | 1 élément | margin-left: 16px = var(--space)",
    ".back | 1 élément | margin-top: 16px = var(--space)",
    ".leave | 1 élément | margin-top: 16px = var(--space)",
    ".later | 1 élément | margin-top: 16px = var(--space)",
    ".jump | 1 élément | margin-top: 16px = var(--space)",
    ".stepped | 1 élément | margin-top: 16px = var(--space)",
  ], "a written first frame with the value of the rule does not show it once the animation is at its end");
  await moving.page.close();
  console.log("ok: a value that an animation replaces is not reported");

  // The page moves without a scroll or a resize of the window. Its body keeps its height at first, as in many applications.
  const shell = await open(`${url}shell`);
  await click(shell.page, shell.dom, button("Revue de design"), "Revue de design");
  await finished(shell.dom, "Lecture des styles de la page…");
  const tops = async () => (await flat(shell.dom)).filter((n) => classes(n).includes("gap")).map((n) => parseFloat(/top: ([^;]+)px/.exec(attribute(n, "style")!)![1]!));
  const follow = async (what: string, code: string, count: number) => {
    const before = await tops();
    await shell.page.evaluate(code);
    await shell.page.waitForTimeout(600); // the transition is over
    const places = await shell.page.evaluate(() => [...document.querySelectorAll("p")].map((p) => p.getBoundingClientRect().top));
    assert.equal(places.length, count);
    assert.notDeepEqual(places, before, `${what}: the page moved`);
    assert.deepEqual(await tops(), places, what);
  };
  assert.equal((await tops()).length, 2);
  await follow("a panel opened slowly", 'document.querySelector("#panel").className = "open"', 2);
  await follow("an element left", 'document.querySelector("p").remove()', 1);
  await shell.page.evaluate(() => (document.body.style.height = "auto"));
  await follow("the body grew, its nodes did not change", 'document.styleSheets[0].insertRule("#panel.open { height: 200px; transition: none }", document.styleSheets[0].cssRules.length)', 1);
  await click(shell.page, shell.dom, button("Revue de design"), "Revue de design");
  await shell.page.evaluate(() => (document.querySelector("#panel")!.className = ""));
  await shell.page.waitForTimeout(600);
  assert.deepEqual(await signs(shell.dom), [], "nothing comes back once the review is closed");
  await shell.page.close();
  console.log("ok: the outlines follow a page that moves on its own");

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

  // The page watches its own thread, as the person feels it, from the click to the last line on screen.
  await big.page.evaluate(() => {
    const seen = window as unknown as { longest: number; began: number };
    let last = performance.now();
    addEventListener("pointerdown", () => ((seen.began = performance.now()), (seen.longest = 0)), { capture: true });
    const tick = new MessageChannel();
    tick.port1.onmessage = () => {
      const now = performance.now();
      seen.longest = Math.max(seen.longest, now - last);
      last = now;
      tick.port2.postMessage(0);
    };
    tick.port2.postMessage(0);
  });
  const list = (await flat(big.dom)).find((n) => classes(n).includes("review-list"))!;
  const { node } = (await big.dom.send("DOM.describeNode", { nodeId: list.nodeId })) as { node: { backendNodeId: number } };
  await toggle();
  await big.dom.send("DOM.disable"); // no event for each new line: only their number is asked, which costs the page nothing
  const lines = async () => ((await big.dom.send("DOM.describeNode", { backendNodeId: node.backendNodeId })) as { node: { childNodeCount?: number } }).node.childNodeCount ?? 0;
  const deadline = Date.now() + 40_000;
  while ((await lines()) < RULES && Date.now() < deadline) await big.page.waitForTimeout(50);
  const { longest, total } = await big.page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const { longest, began } = window as unknown as { longest: number; began: number };
    return { longest: Math.round(longest), total: Math.round(performance.now() - began) };
  });
  assert.equal(await lines(), RULES, "each rule with a color and a padding to report gives two lines");
  await big.dom.send("DOM.enable");
  assert.ok((await signs(big.dom)).length > 10);
  console.log(`${ELEMENTS} elements, ${RULES} rules, ${await lines()} lines: ${total} ms in all, the page was blocked for ${longest} ms at most`);
  assert.ok(longest < LIMIT_MS, `the page was blocked for ${longest} ms`);
  await big.page.close();
  console.log("design review test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url });
  await browser.close();
  server.close();
}
