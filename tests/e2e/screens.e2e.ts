// Test on the dedicated Chrome: "Attach other screen sizes". What the style sheets change on the element at
// 375, 768 and 1440 px, read without moving the page, and what the note says when a size cannot be read.
// Run: npm run build && npm run e2e screens

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Page } from "playwright-core";
import type { Annotation } from "../../src/core/model.ts";
import { describeScreen, type ScreenStyles } from "../../src/core/screens.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { assertTyping, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const box = "height: 30px; background: #eee";
/** Registered variables that each send to the next one: checked one after the other, 2 to this power otherwise. */
const LINKS = 30;
const MAIN = `<!doctype html><title>Screens</title>
<style>
  @import "/narrow.css" (max-width: 500px);
  @property --pad { syntax: "<length>"; inherits: false; initial-value: 8px }
  @property --line { syntax: "*"; inherits: false; initial-value: solid }
  body { margin: 0; width: 2000px; height: 3000px }
  :root { --gap: 24px; --text: 18px }
  @media (max-width: 800px) { :root { --gap: 12px } }
  #card { display: flex; width: 340px; font-size: var(--text) }
  @media (max-width: 1000px) { #card { width: 100%; font-size: 16px } }
  @media (max-width: 500px) { #card { display: none } }
  #token { padding: var(--gap); margin: 4px }
  #imported { opacity: 1 }
  div#loses { letter-spacing: 1px }
  @media (max-width: 1000px) { #loses { letter-spacing: 9px } }
  #same { width: 300px }
  #part { padding: 8px }
  @media (max-width: 500px) { #part { padding-top: 2px; margin-inline: 6px } }
  #parent { color: rgb(1, 1, 1) }
  @media (max-width: 500px) { #parent { color: rgb(2, 2, 2) } }
  @media (max-width: 500px) { #registered { border-style: var(--line); border-width: 1px } }
  @media (max-width: 500px) and (orientation: portrait) { #dark { z-index: 5 } }
  @media (max-width: 500px) and (prefers-color-scheme: dark) { #dark { opacity: 0.5 } }
  @media (max-width: 500px) and (prefers-color-scheme: light) { #dark { opacity: 0.1 } }
  #registered { padding: var(--pad, 99px) }
  @media (max-width: 500px) { #registered { --pad: initial } }
  #invalid { --w: 100px; width: var(--w); --pad: 3px; margin: var(--pad) }
  @media (max-width: 500px) { #invalid { --w: red; --pad: red } }
  #turned { width: 100px; gap: 1px }
  @media (max-width: 500px) { #turned { writing-mode: vertical-rl; inline-size: 200px; gap: 2px } }
  .sides { margin: 10px }
  @media (max-width: 500px) { .sides { margin: 20px } }
  #sides { margin-left: 5px }
  #contained { opacity: 1; gap: 1px }
  @media (max-width: 500px) { #contained { gap: 2px } }
  @media (max-width: 375px) { #exact { opacity: 0.3 } }
  @container (min-width: 1px) { #contained { opacity: 0.4 } }
  @property --loop { syntax: "<length>"; inherits: false; initial-value: 1px }
  #circle { gap: 1px }
  @media (max-width: 500px) { #circle { --loop: var(--loop); width: var(--loop); gap: 2px } }
  ${Array.from({ length: LINKS }, (_, i) => `@property --r${i} { syntax: "<length>"; inherits: false; initial-value: 0px } #chained { --r${i}: ${i + 1 < LINKS ? `var(--r${i + 1})` : "4px"} }`).join("\n  ")}
  #chained { letter-spacing: var(--r0) }
  @media (max-width: 500px) { #chained { --r${LINKS - 1}: 6px } }
</style>
${["card", "token", "imported", "loses", "same", "part", "registered", "dark", "gone", "exact", "invalid", "turned", "sides", "importing", "linking", "circle", "chained"].map((id) => `<div id="${id}" class="${id}" style="${box}">${id}</div>`).join("\n")}
<div id="parent"><div id="inherits" style="${box}">inherits</div></div>
<div style="container-type: inline-size"><div id="contained" style="${box}">contained</div></div>
<div id="hosted" style="${box}"><template shadowrootmode="closed"><style>@media (max-width: 500px) { :host { display: none } }</style>hosted</template></div>`;
/** The sheet of another origin wins over the local width, and may hold anything else. */
const FOREIGN = (cdn: string) => `<!doctype html><title>Foreign</title>
<style>#foreign { width: 300px; display: flex; height: 40px; background: #eee } @media (max-width: 500px) { #foreign { width: 100px; display: block } }</style>
<link rel="stylesheet" href="${cdn}cdn.css"><div id="foreign">foreign</div>`;
/** The first rule that the reader refuses stops it in the middle: an error, once the frames are there. */
const BROKEN = `<!doctype html><title>Broken</title><style>body { width: 2000px; height: 3000px } @media (max-width: 500px) { ${`.${"a".repeat(6000)}`} { color: red } } #broken { ${box} }</style><div id="broken">broken</div>`;

const server = createServer((request, response) => {
  if (request.url === "/never.css") return; // still loading when the note is saved
  const css = request.url === "/narrow.css" ? "#imported { opacity: 0.5 !important }" : request.url === "/cdn.css" ? "div#foreign { width: 200px }" : null;
  const policy = request.url === "/csp" ? { "content-security-policy": "frame-src 'none'; default-src 'self' 'unsafe-inline'" } : {};
  response.writeHead(200, { "content-type": `text/${css === null ? "html" : "css"}; charset=utf-8`, ...policy });
  response.end(css ?? (request.url === "/foreign" ? FOREIGN(cdn) : request.url === "/broken" ? BROKEN : MAIN));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const cdn = url.replace("127.0.0.1", "localhost");

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());

async function open(path: string): Promise<Page> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(`${url}${path}`));
  await cdp.send("Target.createTarget", { url: `${url}${path}`, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await page.emulateMedia({ colorScheme: "dark" });
  await startAnnotating(cdp, page);
  return page;
}

/** What the page can tell about itself. */
const stateOf = (page: Page) => page.evaluate(() => [innerWidth, innerHeight, scrollX, scrollY, document.documentElement.scrollWidth, document.documentElement.scrollHeight, window.length, document.querySelectorAll("*").length]);

/** Marks the element like a person. attach: checks the box. meanwhile: what happens while the box is open. frames: those created by the save. */
async function noteOn(page: Page, id: string, { attach = true, meanwhile = async (): Promise<unknown> => undefined } = {}): Promise<{ annotation: Annotation; screens: ScreenStyles[] | undefined; frames: number }> {
  const at = (await page.locator(`#${id}`).boundingBox())!;
  await page.mouse.click(at.x + 60, at.y + at.height / 2);
  await assertTyping(page, `the box for #${id}`);
  const comment = `${id} ${attach}`;
  await page.keyboard.type(comment);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const option = (n: FlatNode, text: string) => n.nodeName === "LABEL" && text === "Attach other screen sizes";
  assert.ok((await flat(dom)).some((n) => option(n, textOf(n))), "the option is in the box");
  if (attach) await click(page, dom, option, "the option");
  await meanwhile();
  let frames = 0;
  const count = () => void frames++;
  page.on("frameattached", count);
  await page.keyboard.press("Enter"); // from the comment, or from the option
  let annotation: Annotation | undefined;
  await until(async () => Boolean((annotation = (await store.list({ urlPrefix: url })).find((t) => t.annotation.comment === comment)?.annotation)));
  page.off("frameattached", count);
  await dom.detach();
  assert.ok(annotation, `the note on #${id} was not saved`);
  await page.waitForTimeout(300);
  return { annotation, screens: annotation.mark.anchor.screens, frames };
}

await loadExtension(cdp, CDP_URL);
try {
  const page = await open("");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => scrollTo(30, 5));
  const before = await stateOf(page);
  assert.deepEqual(before.slice(2, 4), [30, 5], "the page is scrolled");

  const off = await noteOn(page, "card", { attach: false });
  assert.ok(!("screens" in off.annotation.mark.anchor), "not checked: the note is as before");
  assert.equal(off.frames, 0, "not checked: nothing is read");
  assert.deepEqual(await stateOf(page), before);
  console.log("ok: not checked by default, the note does not change and no frame is created");

  const card = await noteOn(page, "card");
  assert.ok(card.frames > 0, "checked: the frames are counted, so none above means none");
  assert.deepEqual(card.screens, [
    { width: 375, changes: [{ property: "font-size", before: "18px", after: "16px" }, { property: "display", before: "flex", after: "none" }, { property: "width", before: "340px", after: "100%" }] },
    { width: 768, changes: [{ property: "font-size", before: "18px", after: "16px" }, { property: "width", before: "340px", after: "100%" }] },
    { width: 1440, changes: [] },
  ]);
  assert.equal(describeScreen(card.screens![1]!), '768 px: font-size "18px" → "16px" · width "340px" → "100%"');
  assert.deepEqual(Object.keys(card.annotation.captures).sort(), ["context", "zone"], "no other screenshot");
  assert.deepEqual(await stateOf(page), before, "the page has the same size, scroll and frames");
  console.log("ok: the example of the issue at 375, 768 and 1440 px, the page does not move");

  /** The changes at 375 px, and the problem. */
  const narrow = async (id: string, meanwhile?: () => Promise<unknown>) => {
    const { screens } = await noteOn(page, id, { meanwhile });
    return [screens![0]!.changes.map(({ property, before: from, after }) => [property, from, after]), screens![0]!.problem];
  };
  assert.deepEqual(await narrow("token"), [[["padding", "24px", "12px"]], undefined], "a variable changed under @media");
  assert.deepEqual(await narrow("imported"), [[["opacity", "1", "0.5"]], undefined], "@import with a condition");
  assert.deepEqual(await narrow("loses"), [[], undefined], "a rule that loses changes nothing");
  assert.deepEqual(await narrow("same"), [[], undefined]);
  assert.deepEqual(await narrow("part"), [[["margin-inline", null, "6px"], ["padding-top", "8px", "2px"]], undefined], "one side of a shorthand");
  assert.deepEqual(await narrow("inherits"), [[["color", "rgb(1, 1, 1)", "rgb(2, 2, 2)"]], undefined], "from the parent");
  assert.deepEqual(await narrow("registered"), [[["border-width", null, "1px"], ["border-style", null, "solid"]], undefined], "the initial value of @property");
  assert.deepEqual(await narrow("dark"), [[["opacity", null, "0.5"], ["z-index", null, "5"]], undefined], "the color scheme of the page, the height of the window");
  assert.deepEqual(await narrow("contained"), [[["gap", "1px", "2px"]], "partial"], "a container: said, never guessed");
  assert.deepEqual(await narrow("gone", () => page.evaluate(() => document.getElementById("gone")!.remove())), [[], "unread"], "the element left the page");
  assert.deepEqual(await narrow("invalid"), [[], "partial"], "values that the browser refuses are not given");
  assert.deepEqual(await narrow("turned"), [[["gap", "1px", "2px"]], "partial"], "the sides are not compared when the text turns");
  assert.deepEqual(await narrow("sides"), [[["margin-top", "10px", "20px"], ["margin-right", "10px", "20px"], ["margin-bottom", "10px", "20px"]], undefined], "a side that another rule gives is not in the shorthand");
  assert.deepEqual(await narrow("circle"), [[["gap", "1px", "2px"]], "partial"], "a registered variable set to itself: that style alone is not given");
  assert.deepEqual(await narrow("chained"), [[["letter-spacing", "4px", "6px"]], undefined], "a chain of registered variables is read once");
  const add = (html: string) => page.evaluate((text) => document.body.insertAdjacentHTML("beforeend", text), html);
  assert.deepEqual(await narrow("importing", () => add('<style id="late">@import "/never.css" (max-width: 500px);</style>')), [[], "partial"], "an @import still loading");
  await page.evaluate(() => document.getElementById("late")!.remove());
  assert.deepEqual(await narrow("linking", () => add('<link rel="stylesheet" href="/never.css" media="(max-width: 500px)">')), [[], "partial"], "a sheet still loading");
  assert.deepEqual(errors, [], "an error in the page");
  await page.close();
  console.log("ok: variables, @import, cascade, shorthands, inheritance, @property, container, element gone");

  const foreign = await open("foreign");
  assert.deepEqual((await noteOn(foreign, "foreign")).screens, [
    { width: 375, changes: [{ property: "display", before: "flex", after: "block" }], problem: "partial" },
    { width: 768, changes: [], problem: "partial" },
    { width: 1440, changes: [], problem: "partial" },
  ], "a sheet of another origin: what it overrides is not given");
  await foreign.close();

  const broken = await open("broken");
  await broken.evaluate(() => scrollTo(30, 5));
  const still = await stateOf(broken);
  const failed = await noteOn(broken, "broken");
  assert.ok(failed.frames > 0);
  assert.deepEqual(failed.screens, [{ width: 375, changes: [], problem: "unread" }, { width: 768, changes: [] }, { width: 1440, changes: [] }], "one size fails, the others stay");
  assert.deepEqual(await stateOf(broken), still, "after an error, the page has the same size, scroll and frames");
  await broken.close();

  const csp = await open("csp");
  assert.deepEqual((await noteOn(csp, "hosted")).screens!.map(({ problem }) => problem), ["partial", "partial", "partial"], "the rules of a shadow root are not read");
  // Zoomed, as on a screen set to 125 %: 375 px is no longer a whole number of pixels.
  const zoom = () => inExtension(CDP_URL, "chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => chrome.tabs.setZoom(tab.id, 1.25))");
  assert.deepEqual((await noteOn(csp, "exact", { meanwhile: zoom })).screens, [{ width: 375, changes: [{ property: "opacity", before: null, after: "0.3" }] }, { width: 768, changes: [] }, { width: 1440, changes: [] }], "a page that forbids frames is read too, with a breakpoint at exactly 375 px");
  await csp.close();
  console.log("ok: another origin, an error in the middle of the read, a page that forbids frames, a zoomed page, a shadow root");
} finally {
  await store.clear({ state: "all", urlPrefix: url });
  await browser.close();
  server.close();
  server.closeAllConnections();
}
