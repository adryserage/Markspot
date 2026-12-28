// Test on the dedicated Chrome: the pins stay on their element when the page moves without a scroll or a resize of the
// window, and a slow click still opens a card on a page that never stops changing.
// Run: npm run build && npm run e2e pins-follow

import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertModal, assertTyping, classes, click, flat, until } from "./ui.ts";

const STYLE = "body { margin: 0 } p { margin: 0; padding: 15px } img { display: block } #panel { height: 0; transition: height 0.3s } #panel.open { height: 100px }";
const PAGES: Record<string, string> = {
  "/flow": `<!doctype html><title>Flow</title><style>${STYLE}</style><div id="panel"></div><img id="image" alt=""><div id="gone" style="height: 40px"></div><p>Target</p>`,
  "/shell": `<!doctype html><title>Shell</title><style>${STYLE} body { height: 100vh; overflow: hidden }</style><div id="panel"></div><p>Target</p>`,
  // The padding of the paragraph is close to a token: the design review outlines it.
  "/swap": `<!doctype html><title>Swap</title><style>:root { --space: 16px } ${STYLE}</style><img alt=""><p>Target</p>`,
  // Something changes at every frame, above the element and elsewhere: its size never does.
  "/busy": `<!doctype html><title>Busy</title><style>${STYLE}</style><div id="clock">0</div><p>Target</p>
    <script>let n = 0; requestAnimationFrame(function tick() { clock.textContent = ++n; clock.style.width = 100 + (n % 50) + "px"; requestAnimationFrame(tick); });</script>`,
};
/** The image answers when the test says so. */
let image: ServerResponse | undefined;
const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0]!;
  if (path === "/late.svg") return void (image = response);
  response.writeHead(PAGES[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  response.end(PAGES[path]);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
let restoreLang: (() => Promise<void>) | undefined;

/** Opens a page and leaves one note on its paragraph. */
async function annotated(path: string): Promise<{ page: Page; dom: CDPSession; tab: () => Promise<string> }> {
  const address = url + path;
  const opened = context.waitForEvent("page", (p) => p.url() === address);
  await cdp.send("Target.createTarget", { url: address, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  const tab = () => startAnnotating(cdp, page);
  await tab();
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const comment = `Note de ${path}`;
  const box = (await page.locator("p").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, `field ready for: ${comment}`);
  await page.keyboard.type(comment);
  await page.keyboard.press("Enter");
  await until(async () => (await store.list({ urlPrefix: address })).length === 1);
  await assertModal(page, false, `field closed after: ${comment}`);
  await until(async () => (await pins(dom)).length === 1);
  return { page, dom, tab };
}

const attribute = (attributes: string[], name: string) => attributes[attributes.indexOf(name) + 1]!;
const pins = async (dom: CDPSession) => (await flat(dom)).filter((n) => classes(n).includes("pin"));
/** Where the pin is, and where its element is. */
async function places(page: Page, dom: CDPSession): Promise<{ pin: number; element: number }> {
  const [pin] = await pins(dom);
  assert.ok(pin, "the pin is there");
  const top = /top: ([^;]+)px/.exec(attribute(pin.attributes!, "style"))![1]!;
  return { pin: parseFloat(top), element: await page.evaluate(() => document.querySelector("p")!.getBoundingClientRect().top) };
}
/** Changes the page, then finds the pin on its element again. Nothing scrolls. */
async function follows(page: Page, dom: CDPSession, what: string, change: () => unknown): Promise<void> {
  const before = await places(page, dom);
  await change();
  await page.waitForTimeout(600); // the transition is over
  const after = await places(page, dom);
  assert.notEqual(after.element, before.element, `${what}: the element moved`);
  assert.ok(Math.abs(after.pin - after.element - (before.pin - before.element)) < 1, `${what}: the pin is at ${after.pin}, its element at ${after.element}`);
  assert.equal(await page.evaluate(() => scrollY), 0, `${what}: nothing scrolled`);
}
const open = (page: Page) => page.evaluate(() => (document.querySelector("#panel")!.className = "open"));
const close = (page: Page) => page.evaluate(() => (document.querySelector("#panel")!.className = ""));

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);

  /** Loads the image of the page. Its answer comes long after the change of its attribute: only the size of the page changes then. */
  const loads = async (page: Page, dom: CDPSession, what: string) => {
    image = undefined;
    await page.evaluate(() => (document.querySelector("img")!.src = `/late.svg?${Math.random()}`));
    await until(async () => image !== undefined);
    await page.waitForTimeout(300);
    await follows(page, dom, what, () =>
      image!.writeHead(200, { "content-type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="60"/>'));
  };

  const flow = await annotated("flow");
  await follows(flow.page, flow.dom, "a panel opened above", () => open(flow.page));
  await loads(flow.page, flow.dom, "an image loaded above");
  await follows(flow.page, flow.dom, "an element left above", () => flow.page.evaluate(() => document.querySelector("#gone")!.remove()));
  console.log("ok: the pin follows a panel, an image and an element that leaves");

  // Out of the mode, then in again.
  await flow.page.keyboard.press("Escape");
  await flow.tab();
  await follows(flow.page, flow.dom, "the mode left and started again", () => close(flow.page));
  console.log("ok: the pin still follows once the mode is started again");

  // The pins are not made again when they move: their label still follows the language.
  const label = async () => attribute((await pins(flow.dom))[0]!.attributes!, "aria-label");
  assert.match(await label(), / : Note de flow$/);
  await inExtension(CDP_URL, 'chrome.storage.local.set({ lang: "en" })');
  await until(async () => !(await label()).includes(" : "));
  assert.match(await label(), /^Note 1, .*: Note de flow$/);
  assert.ok(!(await label()).includes(" : "), "the label is in English without a scroll");
  await flow.page.close();

  // In a body of a fixed height, only the end of the transition tells.
  const shell = await annotated("shell");
  await follows(shell.page, shell.dom, "a panel opened in a body of a fixed height", () => open(shell.page));
  await shell.page.close();
  console.log("ok: the pin follows the end of a transition in a body of a fixed height");

  // A page can replace its body during the mode, or get it only after the start.
  const swap = await annotated("swap");
  const BODY = '<img alt=""><p>Target</p>';
  await swap.page.evaluate((html) => {
    const body = document.createElement("body");
    body.innerHTML = html;
    document.body.replaceWith(body);
  }, BODY);
  await click(swap.page, swap.dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await click(swap.page, swap.dom, (n) => classes(n).includes("review-toggle"), "design review");
  const outlines = async () => (await flat(swap.dom)).filter((n) => classes(n).includes("gap")).map((n) => parseFloat(/top: ([^;]+)px/.exec(attribute(n.attributes!, "style"))![1]!));
  await until(async () => (await outlines()).length === 1);
  await loads(swap.page, swap.dom, "an image loaded in a new body");
  assert.deepEqual(await outlines(), [(await places(swap.page, swap.dom)).element], "the outline is on the element of the new body");
  await swap.page.keyboard.press("Escape");
  await swap.page.evaluate(() => document.body.remove());
  await swap.tab();
  await swap.page.evaluate((html) => {
    document.documentElement.append(document.createElement("body"));
    document.body.innerHTML = html;
  }, BODY);
  await swap.page.waitForTimeout(300);
  await loads(swap.page, swap.dom, "an image loaded in a body that came after the start");
  await swap.page.close();
  console.log("ok: the pin and the outline follow a new body");

  const busy = await annotated("busy");
  await busy.dom.send("Performance.enable");
  const total = async () => ((await busy.dom.send("Performance.getMetrics")) as { metrics: { name: string; value: number }[] }).metrics;
  const value = (metrics: { name: string; value: number }[], name: string) => metrics.find((m) => m.name === name)!.value * 1000;
  const before = await total();
  await busy.page.waitForTimeout(2000);
  const after = await total();
  const spent = (name: string) => Math.round(value(after, name) - value(before, name));
  console.log(`page that changes at every frame, 2000 ms: ${spent("TaskDuration")} ms of work, ${spent("ScriptDuration")} ms of script`);
  const [pin] = await pins(busy.dom);
  const { model } = (await busy.dom.send("DOM.getBoxModel", { nodeId: pin!.nodeId })) as { model: { content: number[] } };
  await busy.page.mouse.move((model.content[0]! + model.content[2]!) / 2, (model.content[1]! + model.content[5]!) / 2);
  await busy.page.mouse.down();
  await busy.page.waitForTimeout(150);
  await busy.page.mouse.up();
  const card = async () => (await flat(busy.dom)).some((n) => classes(n).includes("card"));
  await until(card);
  assert.ok(await card(), "a slow click on the pin opens its card");
  await busy.page.close();
  console.log("ok: a slow click on a pin opens its card while the page changes");
  console.log("pins follow test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await browser.close().catch(() => undefined);
  server.closeAllConnections();
  server.close();
}
