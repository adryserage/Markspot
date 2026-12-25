// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the page's errors and failed requests in a note.
// Nothing is kept before Alt+C, the page sees no difference after it, and what is saved is what the
// person left in the box. Needs the local program.
// Run: npm run build && node tests/e2e/page-events.e2e.ts [file for a screenshot of the box]

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, type CDPSession, type Page } from "playwright-core";
import type { PageEvent } from "../../src/core/page-events.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { button, classes, click, flat, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const HOOK = "markspot.events";
// The page fails while it loads, before anyone can press Alt+C.
const HTML = `<!doctype html><title>Events</title><body><main style="padding:30px"><button id="save" style="width:200px;height:60px">Save</button></main>
<script>
  window.handled = [];
  addEventListener("unhandledrejection", (e) => handled.push(String(e.reason)));
  console.error("early error");
  fetch("/early", { method: "PUT" });
</script>`;
// Its fetch was replaced before Alt+C, as a monitoring tool does, by one whose promise can be cancelled.
const CUSTOM = HTML.replace("<script>", `<script>
  const real = fetch;
  window.fetch = (...args) => (window.last = Object.assign(real(...args), { cancel: () => "cancelled" }));
`);
const server = createServer((request, response) => {
  const path = new URL(request.url!, "http://x").pathname;
  if (path === "/cut") return void request.socket.destroy();
  if (path === "/slow") return; // until the page gives up
  const status = { "/early": 500, "/api/profile": 500, "/missing": 404, "/page": 200, "/custom": 200, "/ok": 200 }[path] ?? 404;
  response.writeHead(status, { "content-type": path === "/page" || path === "/custom" ? "text/html" : "text/plain", "x-reply": "reply-header-secret" });
  response.end(path === "/page" ? HTML : path === "/custom" ? CUSTOM : "reply-body-secret");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as { port: number };

const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
const pages: Page[] = [];

async function open(host: string, path = "/page"): Promise<{ page: Page; dom: CDPSession }> {
  const url = `http://${host}:${port}${path}`;
  const opened = context.waitForEvent("page", (p) => p.url() === url);
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  const page = await opened;
  pages.push(page);
  await page.waitForLoadState("networkidle");
  await page.bringToFront();
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  return { page, dom };
}
const texts = async (dom: CDPSession) => (await flat(dom)).map(textOf);
const rows = async (dom: CDPSession) => (await flat(dom)).filter((n) => n.nodeName === "CODE").map(textOf);
async function openBox(page: Page, dom: CDPSession): Promise<void> {
  const box = (await page.locator("#save").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 20);
  await until(async () => (await texts(dom)).includes("Save note"));
  await page.waitForTimeout(500);
}
/** The "Attach to the note" checkbox, read as the person sees it; null when it is not shown. */
async function attached(dom: CDPSession): Promise<boolean | null> {
  const box = (await flat(dom)).find((n) => n.nodeName === "INPUT" && n.attributes?.includes("checkbox"));
  if (!box || !(await dom.send("DOM.getBoxModel", { nodeId: box.nodeId }).then(() => true, () => false))) return null;
  const { object } = (await dom.send("DOM.resolveNode", { nodeId: box.nodeId })) as { object: { objectId: string } };
  const { result } = (await dom.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { return this.checked; }" })) as { result: { value: boolean } };
  return result.value;
}
/** Types the comment, saves, and gives the events of the note in the notes folder. */
async function save(page: Page, comment: string): Promise<PageEvent[] | undefined> {
  await page.keyboard.type(comment);
  await page.keyboard.press("Enter");
  const find = async () => (await store.list()).find((t) => t.annotation.comment === comment);
  await until(async () => (await find()) !== undefined);
  const note = await find();
  assert.ok(note, `the note "${comment}" did not reach the local program`);
  await page.waitForTimeout(300);
  return note.annotation.events;
}
const hooked = (page: Page) => page.evaluate((key) => Symbol.for(key) in window, HOOK);
const setOption = (on: boolean) =>
  inExtension(CDP_URL, `(async () => {
    await chrome.storage.local.set({ eventsFromLoad: ${on} });
    for (let i = 0; i < 50 && ((await chrome.scripting.getRegisteredContentScripts()).length > 0) !== ${on}; i++) await new Promise((r) => setTimeout(r, 100));
    return (await chrome.scripting.getRegisteredContentScripts()).length;
  })()`);

try {
  await loadExtension(cdp, CDP_URL);
  const { page, dom } = await open("localhost");

  // Before Alt+C: the page's functions are its own.
  const natives = () => page.evaluate(() => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const clean = frame.contentWindow as unknown as typeof globalThis;
    const text = (f: Function) => Function.prototype.toString.call(f);
    const pairs = [[console.error, clean.console.error], [fetch, clean.fetch], [XMLHttpRequest.prototype.open, clean.XMLHttpRequest.prototype.open], [XMLHttpRequest.prototype.send, clean.XMLHttpRequest.prototype.send]] as const;
    const same = pairs.map(([mine, theirs]) => text(mine) === text(theirs));
    frame.remove();
    return same;
  });
  assert.equal(await hooked(page), false);
  assert.deepEqual(await natives(), [true, true, true, true], "nothing is replaced before Alt+C");
  await startAnnotating(cdp, page);
  assert.equal(await hooked(page), true);
  assert.deepEqual(await natives(), [false, false, false, false], "the check above sees a replaced function");
  await openBox(page, dom);
  assert.ok((await texts(dom)).includes("0 errors, 0 failed requests"), "the count shows even at zero");
  assert.ok((await texts(dom)).some((text) => text.startsWith("What happened before you turned Markspot on")));
  assert.deepEqual(await rows(dom), [], "an error from before Alt+C is not there");
  assert.equal(await save(page, "Nothing yet"), undefined);
  console.log("ok: nothing is kept before Alt+C, and the box says so");

  // One event of each kind, with annotation mode off, as when the person tries the button.
  await page.keyboard.press("Escape");
  const seen = await page.evaluate(async () => {
    const secrets = { headers: { Authorization: "sent-header-secret" }, body: "sent-body-secret" };
    const w = window as unknown as { handled: string[] };
    w.handled.length = 0;
    console.error("Warning: %s in <%s>", "missing key", "List", { config: secrets, response: secrets });
    setTimeout(() => { throw new TypeError("uncaught one"); });
    void Promise.reject(new Error("rejected one"));
    const response = await fetch("/api/profile?token=url-secret&a=1", { method: "post", ...secrets });
    const reply = [response instanceof Response, response.status, response.headers.get("x-reply"), await response.text()];
    const ok = await (await fetch("/ok")).text();
    const xhr = (path: string, abort = false) => new Promise<unknown[]>((resolve) => {
      const request = new XMLHttpRequest();
      request.open("GET", path);
      request.setRequestHeader("x-sent", "sent-header-secret");
      request.onloadend = () => resolve([request.status, request.responseText]);
      request.send();
      if (abort) request.abort();
    });
    const missing = await xhr("/missing");
    await xhr("/slow", true);
    const caught = await fetch("/cut").catch((error: Error) => [error instanceof TypeError, error.message]);
    const controller = new AbortController();
    const aborted = fetch("/slow", { signal: controller.signal }).catch((error: Error) => error.name);
    controller.abort();
    const abortName = await aborted;
    const refused = await fetch("/ok", { method: "GET", body: "x" }).catch((error: Error) => error.name);
    void fetch("/cut?alone");
    await new Promise((r) => setTimeout(r, 800));
    return { reply, ok, missing, caught, abortName, refused, handled: w.handled };
  });
  assert.deepEqual(seen, {
    reply: [true, 500, "reply-header-secret", "reply-body-secret"],
    ok: "reply-body-secret",
    missing: [404, "reply-body-secret"],
    caught: [true, "Failed to fetch"],
    abortName: "AbortError",
    refused: "TypeError",
    handled: ["Error: rejected one", "TypeError: Failed to fetch"],
  }, "the page gets the same replies, and one report for each rejection it does not catch");

  await startAnnotating(cdp, page);
  await openBox(page, dom);
  const listed = await rows(dom);
  const expected = [
    /^Warning: missing key in <List> \[object Object\]$/,
    /^Unhandled rejection: Error: rejected one\n    at /,
    /^TypeError: uncaught one\n    at /,
    /^POST \/api\/profile\?token=%5B\S+%5D&a=1 → 500 \(\d+ ms\)$/,
    /^GET \/missing → 404 \(\d+ ms\)$/,
    /^GET \/cut → failed \(\d+ ms\)$/,
    /^GET \/ok → failed \(\d+ ms\)$/,
    /^GET \/cut\?alone → failed \(\d+ ms\)$/,
    /^Unhandled rejection: TypeError: Failed to fetch/,
  ];
  for (const pattern of expected) assert.equal(listed.filter((text) => pattern.test(text)).length, 1, `${pattern} in ${JSON.stringify(listed, null, 1)}`);
  assert.equal(listed.length, expected.length, `nothing else: ${JSON.stringify(listed, null, 1)}`);
  assert.ok((await texts(dom)).includes("4 errors, 5 failed requests"));
  assert.equal(await attached(dom), true, "checked by default on localhost");
  console.log("ok: each kind of error and request is listed, and the page sees no difference");

  // Unfold, remove the first line, save the rest.
  await click(page, dom, (n) => n.nodeName === "SUMMARY", "the count");
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await click(page, dom, button("Remove"), "Remove");
  assert.ok((await texts(dom)).includes("3 errors, 5 failed requests"));
  const kept = await save(page, "The button does nothing");
  assert.equal(kept?.length, expected.length - 1);
  const saved = JSON.stringify(kept);
  assert.ok(!saved.includes("missing key"), "the removed line is not in the note");
  assert.ok(!saved.includes("secret"), saved);
  for (const event of kept!) assert.deepEqual(Object.keys(event).sort(), event.kind === "console" ? ["kind", "text"] : ["kind", "method", "ms", "status", "url"]);

  // Unchecked: no field at all.
  await openBox(page, dom);
  await click(page, dom, (n) => n.nodeName === "INPUT" && (n.attributes?.includes("checkbox") ?? false), "Attach to the note");
  assert.equal(await attached(dom), false);
  await click(page, dom, (n) => classes(n).includes("panel-title"), "the title"); // the focus may be anywhere
  const frame = (await flat(dom)).find((n) => n.nodeName === "IFRAME" && n.attributes?.some((a) => a.includes("compose-frame")))!;
  const { model } = (await dom.send("DOM.getBoxModel", { nodeId: frame.nodeId })) as { model: { content: number[] } };
  await page.mouse.click(model.content[0]! + 20, model.content[1]! + 15);
  assert.equal(await save(page, "Without the events"), undefined);
  console.log("ok: a removed line stays out of the note, and so does everything when the box is unchecked");

  // The page's own getters and conversions run as often as without Markspot, and its cancellations are not failures.
  const own = await open("localhost", "/page?own"); // startAnnotating finds a tab by its address
  await startAnnotating(cdp, own.page);
  const careful = await own.page.evaluate(async () => {
    const reads: string[] = [];
    const init = { get method() { reads.push("method"); return reads.length === 1 ? "GET" : "POST"; } };
    const status = (await fetch("/missing?getter", init)).status;
    const address = { toString: () => (reads.push("address"), "/missing?object") };
    await fetch(address as unknown as string);
    const trap = new Error("booby");
    Object.defineProperty(trap, "message", { get: () => (reads.push("message"), "x") });
    // With a debugger attached, as here, Chrome's console reads them itself: compare with an untouched one.
    const log = (target: Console) => {
      const from = reads.length;
      target.error(trap, { get [Symbol.toStringTag]() { reads.push("tag"); return "x"; } });
      return reads.splice(from).join();
    };
    const frame = document.body.appendChild(document.createElement("iframe"));
    const console2 = (frame.contentWindow as unknown as typeof globalThis).console;
    const sameReads = log(console) === log(console2);
    frame.remove();
    const reason = new TypeError("mine");
    const abort = async (start: (signal: AbortSignal) => Promise<unknown>) => {
      const controller = new AbortController();
      const failed = start(controller.signal).then(() => null, (error: unknown) => error === reason);
      controller.abort(reason);
      return failed;
    };
    const same = [await abort((signal) => fetch("/slow", { signal })), await abort((signal) => fetch(new Request("/slow", { signal })))];
    const late = await fetch("/slow?late", { signal: AbortSignal.timeout(50) }).catch((error: Error) => error.name);
    const send = (path: string, async: boolean) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", path, async);
      const ended = new Promise((resolve) => xhr.addEventListener("loadend", resolve));
      try {
        xhr.send();
      } catch (error) {
        return (error as Error).name;
      }
      return ended.then(() => "event");
    };
    const xhrs = [await send("/cut?sync", false), await send("/cut?async", true), await send("/missing?sync", false)];
    let state = "";
    try { new XMLHttpRequest().send(); } catch (error) { state = (error as Error).name; }
    return { status, reads, sameReads, same, late, xhrs, state };
  });
  assert.deepEqual(careful, { status: 404, reads: ["method", "address"], sameReads: true, same: [true, true], late: "TimeoutError", xhrs: ["NetworkError", "event", "event"], state: "InvalidStateError" });
  const raw = await own.page.evaluate((key) => (window as unknown as Record<symbol, { events: Record<string, unknown>[] }>)[Symbol.for(key)]!.events.splice(0), HOOK);
  assert.match(String(raw[1]?.text), /^Error(\n    at .*)* \[object Object\]$/);
  assert.deepEqual(raw.filter((e) => e.kind === "request").map((e) => [e.method, String(e.url).split("/").at(-1), e.status]), [
    ["UNKNOWN", "missing?getter", 404], ["GET", "slow?late", null], ["GET", "cut?sync", null], ["GET", "cut?async", null], ["GET", "missing?sync", 404],
  ]);
  console.log("ok: no getter of the page runs twice, cancellations are left out, synchronous failures are not");

  // A fetch that the page replaced: its own promise, its own rejections, and still the failures.
  const custom = await open("localhost", "/custom");
  await startAnnotating(cdp, custom.page);
  const kept2 = await custom.page.evaluate(async () => {
    const w = window as unknown as { last: unknown; handled: string[] };
    w.handled.length = 0;
    const first = fetch("/missing", { method: "delete" });
    const same = first === w.last;
    const cancel = (first as unknown as { cancel(): string }).cancel();
    await first;
    await fetch("/cut").catch(() => undefined);
    const controller = new AbortController();
    const stopped = fetch("/slow", { signal: controller.signal }).catch(() => undefined);
    controller.abort(new TypeError());
    await stopped;
    void fetch("/cut?alone");
    await new Promise((r) => setTimeout(r, 800));
    return { same, cancel, handled: w.handled };
  });
  assert.deepEqual(kept2, { same: true, cancel: "cancelled", handled: ["TypeError: Failed to fetch"] });
  await openBox(custom.page, custom.dom);
  assert.deepEqual((await rows(custom.dom)).map((text) => text.replace(/ \(\d+ ms\)$|\n[^]*/, "")).sort(), [
    "DELETE /missing → 404", "GET /cut → failed", "GET /cut?alone → failed", "Unhandled rejection: TypeError: Failed to fetch",
  ]);
  console.log("ok: a fetch replaced by the page keeps its promise and its rejections");

  // Another site, served by the test in the browser itself: the box is not checked.
  const other = await context.newPage();
  pages.push(other);
  await other.route("http://site.test/**", (route) => route.fulfill({ contentType: "text/html", body: HTML }));
  await other.goto("http://site.test/page");
  await other.bringToFront();
  await startAnnotating(cdp, other);
  await other.evaluate(() => console.error("elsewhere"));
  const otherDom = await context.newCDPSession(other);
  await otherDom.send("DOM.enable");
  await openBox(other, otherDom);
  assert.ok((await texts(otherDom)).includes("1 error, 0 failed requests"));
  assert.equal(await attached(otherDom), false, "not checked away from localhost");
  assert.equal(await save(other, "Elsewhere"), undefined);
  console.log("ok: not attached by default on another site");

  // From page load: off by default, then on. The tab has already been activated.
  await page.bringToFront();
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await hooked(page), false, "off by default: a reload leaves the page alone");
  assert.equal(await setOption(true), 1);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await hooked(page), true);
  await startAnnotating(cdp, page);
  await openBox(page, dom);
  const early = await rows(dom);
  assert.deepEqual([early[0], early[1]?.replace(/\d+ ms/, "N ms"), early.length], ["early error", "PUT /early → 500 (N ms)", 2]);
  assert.ok((await texts(dom)).includes("Listed since the page loaded."));
  assert.equal((await save(page, "From the load"))?.length, 2);
  const fresh = await open("localhost");
  assert.equal(await hooked(fresh.page), false, "a tab where nobody pressed Alt+C stays alone");
  assert.equal(await setOption(false), 0);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await hooked(page), false, "off again");
  console.log("ok: from page load, only when the option is on and the tab was activated");
  console.log("page events test passed");
} finally {
  await setOption(false).catch(() => undefined);
  await inExtension(CDP_URL, `chrome.storage.local.remove("eventsFromLoad")`).catch(() => undefined);
  const mine = (await store.list()).filter((t) => [`http://localhost:${port}/`, "http://site.test/"].some((site) => t.annotation.page.url.startsWith(site)));
  for (const site of new Set(mine.map((t) => new URL(t.annotation.page.url).origin))) await store.clear({ state: "all", urlPrefix: site });
  for (const page of pages) await page.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.closeAllConnections();
  server.close();
}
