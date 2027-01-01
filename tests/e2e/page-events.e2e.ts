// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the page's errors and failed requests in a note.
// Nothing is kept before Alt+C, the page sees no difference after it, and what is saved is what the
// person left in the box. Needs the local program.
// Run: npm run build && node tests/e2e/page-events.e2e.ts [file for a screenshot of the box]

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { chromium, type CDPSession, type Page } from "playwright-core";
import type { PageEvent } from "../../src/core/page-events.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { READ_KEY } from "../../extension/src/page-events.ts";
import { readToken } from "../../extension/src/read-grant.ts";
import { inExtension, loadExtension, openTab, startAnnotating } from "./extension.ts";
import { assertTyping, button, classes, click, flat, isVisible, textOf, until, type FlatNode } from "./ui.ts";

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
  // An address with "defer" starts later, as when the tool does something first.
  const start = (...args) => (typeof args[0] === "string" && args[0].includes("defer") ? new Promise((r) => setTimeout(r, 5)).then(() => real(...args)) : real(...args));
  window.fetch = (...args) => (window.last = Object.assign(start(...args), { cancel: () => "cancelled" }));
`);
/** Requests that the test answers when it chooses. */
const held: ServerResponse[] = [];
const INVALID = '{"error":"validation","field":"email","message":"already used"}';
const REFUSED = '{"error":"refused","password":"reply-body-secret"}';
const LONG = JSON.stringify({ error: "é".repeat(600_000) });
/** When the connection of each response without end was closed, by its query. */
const closed = new Map<string, number>();
const server = createServer((request, response) => {
  const { pathname: path, search } = new URL(request.url!, "http://x");
  if (search === "?later") return void setTimeout(() => response.writeHead(422, { "content-type": "application/json" }).end(INVALID), 400);
  if (path === "/invalid" || path === "/long") return void response.writeHead(422, { "content-type": "application/json" }).end(path === "/long" ? LONG : INVALID);
  if (path === "/refused") return void response.writeHead(403, { "content-type": "application/json" }).end(REFUSED);
  if (path === "/endless") {
    response.writeHead(422, { "content-type": "application/json" });
    const sending = setInterval(() => response.write('{"line":1}\n'), 20);
    return void response.on("close", () => (clearInterval(sending), closed.set(search, Date.now())));
  }
  if (path === "/cut") return void request.socket.destroy();
  if (path === "/moved") return void response.writeHead(302, { location: "/ok" }).end();
  if (path === "/broken") return void setTimeout(() => request.socket.destroy(), 300);
  if (path === "/slow") return; // until the page gives up
  if (path === "/held") return void held.push(response);
  // The same address answers a POST at once and a GET later: /both fails the POST, /late fails the GET.
  const [status, wait] = path === "/both" || path === "/late" ? (request.method === "POST" ? [path === "/both" ? 500 : 200, 0] : [path === "/both" ? 200 : 500, 400]) : [{ "/early": 500, "/api/profile": 500, "/missing": 404, "/page": 200, "/custom": 200, "/ok": 200 }[path] ?? 404, 0];
  setTimeout(() => {
    // Another site may read the reply only when the address says "cors".
    response.writeHead(status, { "content-type": path === "/page" || path === "/custom" ? "text/html" : "text/plain", "x-reply": "reply-header-secret", ...(search.includes("cors") ? { "access-control-allow-origin": "*" } : {}) });
    response.end(path === "/page" ? HTML : path === "/custom" ? CUSTOM : "reply-body-secret");
  }, wait);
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
  const page = await openTab(cdp, context, url);
  pages.push(page);
  await page.waitForLoadState("networkidle");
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
  // "Save note" is in the page while the box is still hidden and its field not ready: typing then is lost.
  await assertTyping(page, "the comment field is not ready");
}
/** The "Attach to the note" checkbox, read as the person sees it; null when it is not shown. */
async function attached(dom: CDPSession): Promise<boolean | null> {
  const box = (await flat(dom)).find((n) => n.nodeName === "INPUT" && n.attributes?.includes("checkbox"));
  if (!box || !(await dom.send("DOM.getBoxModel", { nodeId: box.nodeId }).then(() => true, () => false))) return null;
  const { object } = (await dom.send("DOM.resolveNode", { nodeId: box.nodeId })) as { object: { objectId: string } };
  const { result } = (await dom.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { return this.checked; }" })) as { result: { value: boolean } };
  return result.value;
}
/** The text of the open comment field: in its iframe, or in the plain field without one. */
async function typed(page: Page, dom: CDPSession): Promise<string | undefined> {
  const frame = page.frames().find((f) => f.url().includes("/compose-frame.html"));
  if (frame) return frame.evaluate(() => (document.getElementById("field") as HTMLTextAreaElement).value);
  const plain = (await flat(dom)).find((n) => n.nodeName === "TEXTAREA");
  if (!plain) return undefined;
  const { object } = (await dom.send("DOM.resolveNode", { nodeId: plain.nodeId })) as { object: { objectId: string } };
  const { result } = (await dom.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { return this.value; }" })) as { result: { value: string } };
  return result.value;
}
/** The checkbox of the excerpts, the second one; null when it is not shown. act: what a script of the page could do to it. */
async function excerptBox(dom: CDPSession, act = ""): Promise<{ checked: boolean; disabled: boolean } | null> {
  const box = (await flat(dom)).filter((n) => n.nodeName === "INPUT" && n.attributes?.includes("checkbox"))[1];
  if (!box || !(await isVisible(dom, box))) return null;
  const { object } = (await dom.send("DOM.resolveNode", { nodeId: box.nodeId })) as { object: { objectId: string } };
  const { result } = (await dom.send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () { ${act}; return { checked: this.checked, disabled: this.disabled }; }` })) as { result: { value: { checked: boolean; disabled: boolean } } };
  return result.value;
}
const EXCERPT_LABEL = "Also attach the failed responses";
const clickExcerpts = (page: Page, dom: CDPSession) => click(page, dom, (n, text) => n.nodeName === "LABEL" && text === EXCERPT_LABEL, "the choice of the excerpts");
/** Types the comment, saves, and gives the events of the note in the notes folder. */
async function save(page: Page, dom: CDPSession, comment: string): Promise<PageEvent[] | undefined> {
  await page.keyboard.type(comment);
  assert.equal(await typed(page, dom), comment, `comment not typed: ${comment}`);
  await page.keyboard.press("Enter");
  // The box closes only once the extension has the note; otherwise its hint says why.
  const open = async () => (await flat(dom)).some((n) => button("Save note")(n, textOf(n)));
  await until(async () => !(await open()));
  const stillOpen = await open();
  const hints = stillOpen ? (await flat(dom)).filter((n) => classes(n).includes("hint")).map(textOf) : [];
  assert.ok(!stillOpen, `note not sent: ${comment} (${hints.join(" | ")})`);
  return savedEvents(page, comment);
}
async function savedEvents(page: Page, comment: string): Promise<PageEvent[] | undefined> {
  const find = async () => (await store.list()).find((t) => t.annotation.comment === comment);
  await until(async () => (await find()) !== undefined);
  const note = await find();
  assert.ok(note, `note late: ${comment} did not reach the local program`);
  await page.waitForTimeout(300);
  return note.annotation.events;
}
/** A point near the corner of a node, for clicks that follow each other at once. */
async function pointIn(dom: CDPSession, pick: (n: FlatNode) => boolean, dx = 5, dy = 5): Promise<[number, number]> {
  const { model } = (await dom.send("DOM.getBoxModel", { nodeId: (await flat(dom)).find(pick)!.nodeId })) as { model: { content: number[] } };
  return [model.content[0]! + dx, model.content[1]! + dy];
}
const pointInField = (dom: CDPSession) => pointIn(dom, (n) => n.nodeName === "IFRAME" && (n.attributes?.some((a) => a.includes("compose-frame")) ?? false), 20, 15);
/** The focus may be anywhere: back to the comment. */
async function focusField(page: Page, dom: CDPSession): Promise<void> {
  await click(page, dom, (n) => classes(n).includes("panel-title"), "the title");
  await page.mouse.click(...(await pointInField(dom)));
}
const hooked = (page: Page) => page.evaluate((key) => key in window, HOOK);
/** The key that the extension keeps in its own world of this page: the page itself does not have it. */
/** The hook as the extension runs it on Alt+C: a function, with the key that the extension made as its argument. It gives the key back when it kept it. */
const HOOK_CODE = `(${(await readFile(new URL("../../extension/dist/page-hook-func.js", import.meta.url), "utf8")).replace(/^export /, "")})([11, 22, 33, 44, 55, 66, 77, 88])`;
// Strict mode only counts as the first line of a function. Without it, the page could read the key in the arguments of a running function.
for (const name of ["page-hook-func", "page-hook-load"]) {
  const code = await readFile(new URL(`../../extension/dist/${name}.js`, import.meta.url), "utf8");
  assert.match(code, /^(?:export function pageHook\(markspotReadKey\)|\(\(\) =>) \{\s*"use strict";/, `${name} is not strict`);
}
/**
 * What the extension does when the person checks the choice, for a test that plays its part in the page: a new
 * reading number, and for each failed request (of these numbers, when given) what lets the hook read its response
 * once. Without a method of a list of the page. last: what a page in the way of that asking would have heard.
 */
const ASK_CODE = `(() => {
  const token = ${readToken.toString()};
  let reading = 1000;
  const ask = (hook, readKey, ids) => {
    const key = typeof readKey === "string" ? readKey.split(".").map(Number) : readKey;
    const grants = [];
    reading++;
    for (let i = hook.events.length - 1; i >= 0 && grants.length < 5; i--) {
      const event = hook.events[i];
      if (event.kind !== "request" || !(event.status >= 400) || (ids && !ids.includes(event.id))) continue;
      const made = token(key || [], 2, event.id, reading);
      grants[grants.length] = [event.id, made[0], made[1], made[2], made[3]];
    }
    ask.last = [reading, grants];
    return grants.length === 0 ? Promise.resolve(Array.from(hook.events)) : hook.excerpts(reading, grants);
  };
  return ask;
})()`;
type Ask = ((hook: unknown, readKey: unknown, ids?: number[]) => Promise<Record<string, unknown>[] | null>) & { last: [number, number[][]] };
const readKeyOf = (page: Page) =>
  inExtension<string>(CDP_URL, `(async () => {
    const read = (name) => ({ url: location.href, key: globalThis[name] });
    for (const { id } of await chrome.tabs.query({})) {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId: id }, func: read, args: [${JSON.stringify(READ_KEY)}] }).catch(() => []);
      if (frame?.result?.url === ${JSON.stringify(page.url())}) return frame.result.key;
    }
  })()`);
const setOption = (on: boolean) =>
  inExtension(CDP_URL, `(async () => {
    await chrome.storage.local.set({ eventsFromLoad: ${on} });
    for (let i = 0; i < 50 && ((await chrome.scripting.getRegisteredContentScripts()).length === 2) !== ${on}; i++) await new Promise((r) => setTimeout(r, 100));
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
  assert.equal(await save(page, dom, "Nothing yet"), undefined);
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
  const kept = await save(page, dom, "The button does nothing");
  assert.equal(kept?.length, expected.length - 1);
  const saved = JSON.stringify(kept);
  assert.ok(!saved.includes("missing key"), "the removed line is not in the note");
  assert.ok(!saved.includes("secret"), saved);
  for (const event of kept!) assert.deepEqual(Object.keys(event).sort(), event.kind === "console" ? ["kind", "text"] : ["kind", "method", "ms", "status", "url"]);

  // Unchecked: no field at all.
  await openBox(page, dom);
  await click(page, dom, (n) => n.nodeName === "INPUT" && (n.attributes?.includes("checkbox") ?? false), "Attach to the note");
  assert.equal(await attached(dom), false);
  await focusField(page, dom);
  assert.equal(await save(page, dom, "Without the events"), undefined);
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
    await fetch({ toString: () => "/cut?object" } as unknown as string).catch(() => undefined);
    // A function converts as an object does.
    const callable = (name: string, path: string) => Object.assign(() => 0, { toString: () => (reads.push(name), path) }) as unknown as string;
    await fetch(callable("function", "/missing?function"));
    // A signal behind a getter is read once, by fetch: a failure is still one, a cancellation still is not.
    const viaGetter = async (path: string, ...abort: unknown[][]) => {
      const controller = new AbortController();
      let count = 0;
      const ended = fetch(path, { get signal() { count++; return controller.signal; } }).then(() => "reply", (error: Error) => error.name);
      for (const reason of abort) controller.abort(...reason);
      return [await ended, count];
    };
    const getter = [await viaGetter("/cut?getter"), await viaGetter("/slow?getter-abort", []), await viaGetter("/slow?getter-reason", [new TypeError("mine")])];
    const other = `http://127.0.0.1:${location.port}`;
    await fetch(`${other}/cut?cross`).catch(() => undefined);
    const opaque = (await fetch(`${other}/ok?opaque`, { mode: "no-cors" })).type;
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
    const object = (path: string) => ({ toString: () => (reads.push("xhr"), path) }) as unknown as string;
    xhrs.push(await send(object("/missing?xhr-object"), true), await send(object("/cut?xhr-object"), true), await send(object("/cut?xhr-sync"), false), await send(callable("xhr", "/missing?xhr-function"), true));
    await new Promise((r) => setTimeout(r, 500));
    let state = "";
    try { new XMLHttpRequest().send(); } catch (error) { state = (error as Error).name; }
    return { status, reads, getter, opaque, sameReads, same, late, xhrs, state };
  });
  assert.deepEqual(careful, {
    status: 404, reads: ["method", "address", "function", "xhr", "xhr", "xhr", "xhr"], getter: [["TypeError", 1], ["AbortError", 1], ["TypeError", 1]], opaque: "opaque",
    sameReads: true, same: [true, true], late: "TimeoutError", xhrs: ["NetworkError", "event", "event", "event", "event", "NetworkError", "event"], state: "InvalidStateError",
  });
  const raw = await own.page.evaluate((key) => (window as unknown as Record<string, { events: Record<string, unknown>[] }>)[key]!.events.splice(0), HOOK);
  assert.match(String(raw.find((e) => e.kind === "console")?.text), /^Error(\n    at .*)* \[object Object\]$/);
  // An address that only the browser converted comes with its timing, a little later: no order here.
  assert.deepEqual(raw.filter((e) => e.kind === "request").map((e) => `${e.method} ${new URL(String(e.url)).host === `localhost:${port}` ? "" : "other:"}${String(e.url).split("/").at(-1)} ${e.status}`).sort(), [
    "GET cut?async null", "GET cut?getter null", "GET cut?object null", "GET cut?sync null", "GET cut?xhr-object null", "GET cut?xhr-sync null",
    "GET missing?function 404", "GET missing?object 404", "GET missing?sync 404", "GET missing?xhr-function 404", "GET missing?xhr-object 404", "GET other:cut?cross null", "GET slow?late null", "UNKNOWN missing?getter 404",
  ]);
  console.log("ok: no getter of the page runs twice, cancellations are left out, failures are not, whatever the address was given as");

  // A fetch that the page replaced: its own promise, its own rejections, and still the failures.
  const custom = await open("localhost", "/custom");
  // Started before Alt+C, answered after it: not listed.
  await custom.page.evaluate(() => void fetch("/held?before").catch(() => undefined));
  await until(async () => held.length === 1);
  await startAnnotating(cdp, custom.page);
  for (const response of held.splice(0)) response.writeHead(500).end();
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
    // Two requests to one address at the same time: the reply that comes first belongs to the second.
    const slow = fetch("/both?apart");
    await new Promise((r) => setTimeout(r, 20));
    await fetch("/both?apart", { method: "POST" });
    // Started in the same instant, whichever reply comes first: the failure, or the success of the other one.
    const together = ["/both?together", "/late?together", "/both?defer", "/late?defer"].flatMap((path) => [fetch(path), fetch(path, { method: "POST" })]);
    await Promise.all([slow, ...together]);
    // Another site: a failure is one, a reply that the page may not read is not.
    const other = `http://127.0.0.1:${location.port}`;
    await fetch(`${other}/cut?cross`).catch(() => undefined);
    await fetch(`${other}/ok?blocked`).catch(() => undefined);
    await fetch(`${other}/missing?cors`);
    await fetch(`${other}/ok?cors`);
    const opaque = [(await fetch(`${other}/ok?opaque`, { mode: "no-cors" })).type, (await fetch(new Request(`${other}/missing?opaque`, { mode: "no-cors" }))).type];
    await fetch(`${other}/cut?no-cors`, { mode: "no-cors" }).catch(() => undefined);
    await fetch({ toString: () => "/missing?object" } as unknown as string);
    // A signal behind a getter, read once by the page's fetch: a failure is listed, a cancellation is not.
    const viaGetter = async (path: string, abort: boolean, active = new AbortController(), aborted = active, busy = 0) => {
      let count = 0;
      const ended = fetch(path, { get signal() { count++; return active.signal; } }).then(() => "reply", (error: Error) => error.name);
      await new Promise((r) => setTimeout(r, 50));
      if (abort) aborted.abort();
      for (const end = performance.now() + busy; performance.now() < end; );
      return [await ended, count];
    };
    const getter = [await viaGetter("/cut?getter", false), await viaGetter("/slow?getter-abort", true)];
    // The abort() of another request, while this one goes on to fail, hides nothing. A page busy after its own abort() changes nothing.
    getter.push(await viaGetter("/broken?getter-other", true, new AbortController(), new AbortController()), await viaGetter("/slow?getter-busy", true, undefined, undefined, 200));
    // abort() called to tidy up, once the request failed by itself; a redirection that the page did not follow; the signal of a frame.
    const tidy = new AbortController();
    try { await fetch("/cut?tidy", { signal: tidy.signal }); } catch { /* expected */ } finally { tidy.abort(); }
    const follow = new AbortController();
    try { await fetch(new Request("/cut?tidy-request", { signal: follow.signal })); } catch { /* expected */ } finally { follow.abort(); }
    const joined = new AbortController();
    const cancelled = fetch("/slow?any", { signal: AbortSignal.any([joined.signal]) }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    joined.abort();
    await cancelled;
    opaque.push((await fetch("/moved?manual", { redirect: "manual" })).type, (await fetch(new Request("/moved?manual-request", { redirect: "manual" }))).type);
    const frame = document.body.appendChild(document.createElement("iframe"));
    const theirs = new (frame.contentWindow as unknown as typeof globalThis).AbortController();
    const framed = fetch("/slow?frame", { signal: theirs.signal }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    theirs.abort();
    await framed;
    frame.remove();
    await fetch(Object.assign(() => 0, { toString: () => "/missing?function" }) as unknown as string);
    void fetch("/cut?alone");
    await new Promise((r) => setTimeout(r, 800));
    return { same, cancel, opaque, getter, handled: w.handled };
  });
  assert.deepEqual(kept2, { same: true, cancel: "cancelled", opaque: ["opaque", "opaque", "opaqueredirect", "opaqueredirect"], getter: [["TypeError", 1], ["AbortError", 1], ["TypeError", 1], ["AbortError", 1]], handled: ["TypeError: Failed to fetch"] });
  await openBox(custom.page, custom.dom);
  const there = `http://127.0.0.1:${port}`;
  const lines = (await rows(custom.dom)).map((text) => text.replace(/ \(\d+ ms\)$|\n[^]*/, ""));
  // Sent in the same instant, the two calls may not be told apart: the method is then unknown, never the wrong one.
  const together = lines.filter((line) => line.includes("?together"));
  assert.ok(together.length === 2 && together.some((line) => /^(POST|UNKNOWN) \/both\?together → 500$/.test(line)) && together.some((line) => /^(GET|UNKNOWN) \/late\?together → 500$/.test(line)), JSON.stringify(together));
  // A no-cors failure on another site is not there: the browser's timing is the same as for a reply that the page may not read.
  assert.deepEqual(lines.filter((line) => !together.includes(line)).sort(), [
    "DELETE /missing → 404", "GET /cut → failed", "GET /cut?alone → failed", "GET /cut?getter → failed", "GET /broken?getter-other → failed", "GET /cut?tidy → failed", "GET /cut?tidy-request → failed", "GET /missing?function → 404", "GET /missing?object → 404",
    `GET ${there}/cut?cross → failed`, `GET ${there}/missing?cors → 404`, `GET ${there}/ok?blocked → failed`, "POST /both?apart → 500",
    "UNKNOWN /both?defer → 500", "UNKNOWN /late?defer → 500", "Unhandled rejection: TypeError: Failed to fetch",
  ].sort());
  console.log("ok: a fetch replaced by the page keeps its promise and its rejections, on this site and on another");

  // The page gets the same responses while they are held: whole, cloned, as a stream, cancelled, very long or without end.
  const replies = await open("localhost", "/page?replies");
  const receive = (when: string) => replies.page.evaluate(async (when) => {
    const hash = async (bytes: BufferSource) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].join();
    const stream = async (response: Response, mode?: "byob") => {
      const reader = response.body!.getReader(mode ? { mode } as never : undefined) as ReadableStreamBYOBReader;
      const parts: BlobPart[] = [];
      while (true) {
        const { done, value } = await reader.read(...((mode ? [new Uint8Array(10_000)] : []) as unknown as [Uint8Array<ArrayBuffer>]));
        if (done) return hash(await new Blob(parts).arrayBuffer());
        parts.push(value as Uint8Array<ArrayBuffer>);
      }
    };
    const seen: unknown[] = [];
    for (const path of ["/invalid", "/long"]) {
      const response = await fetch(path);
      seen.push(response.status, response.type, response.url, response.bodyUsed, response.body!.locked, [...response.headers.keys()].join());
      const copy = response.clone();
      const text = await response.text();
      seen.push(text.length, text.slice(0, 80), (await copy.text()) === text, response.bodyUsed);
      seen.push(await stream(await fetch(path)), await stream(await fetch(path), "byob"));
      seen.push(await hash(await (await fetch(path)).arrayBuffer()), Object.keys(await (await fetch(path)).json()).join());
      seen.push(await (await fetch(path)).body!.cancel());
    }
    const endless = async (name: string, leave: (response: Response, stop: AbortController) => Promise<unknown>) => {
      const stop = new AbortController();
      const response = await fetch(`/endless?${when}-${name}`, { signal: stop.signal });
      const began = performance.now();
      seen.push(await leave(response, stop), performance.now() - began < 1000);
    };
    await endless("cancel", (response) => (Object.assign(window, { left: Date.now() }), response.body!.cancel()));
    await endless("read", async (response) => {
      const reader = response.body!.getReader();
      const { value } = await reader.read();
      return [new TextDecoder().decode(value).slice(0, 10), await reader.cancel()];
    });
    await endless("abort", async (response, stop) => {
      stop.abort();
      return response.text().catch((error: Error) => error.name);
    });
    return seen;
  }, when);
  const allClosed = (when: string) => until(async () => ["cancel", "read", "abort"].every((name) => closed.has(`?${when}-${name}`)));
  const plain = await receive("without");
  await allClosed("without");
  // What a library of the page may keep from before Alt+C.
  await replies.page.evaluate(() => void Object.assign(window, { before: { fetch: window.fetch.bind(window), open: XMLHttpRequest.prototype.open } }));
  await startAnnotating(cdp, replies.page);
  await replies.page.keyboard.press("Escape");
  assert.deepEqual(await receive("with"), plain, "the page receives the same with Markspot");
  // Noted by the page as it leaves: the responses read after it can take a second on a busy computer.
  const left = await replies.page.evaluate(() => (window as unknown as { left: number }).left);
  await allClosed("with");
  for (const name of ["cancel", "read", "abort"]) assert.ok(closed.has(`?with-${name}`), `the connection of a response that the page left (${name}) stays open`);
  assert.ok(closed.get("?with-cancel")! > left + 1000, "the response was held: without it, this test proves nothing");

  // The address of a stream without end is an object: converting it fetches without the hook, and that one ends first.
  await replies.page.evaluate(async () => {
    const { before } = window as unknown as { before: { fetch: typeof fetch } };
    const response = await fetch({ toString: () => (void before.fetch("/invalid?later"), "/endless?nested") } as unknown as string);
    await response.body!.cancel();
  });
  await until(async () => closed.has("?nested"));
  assert.ok(closed.has("?nested"), "the timing of another fetch keeps the stream open");

  // The excerpts are there well after the failure, for fetch and XMLHttpRequest, and only when asked.
  const readKey = await readKeyOf(replies.page);
  assert.match(readKey, /^\d+(\.\d+){7}$/);
  const read = await replies.page.evaluate(async ({ key, readKey, askCode }) => {
    const ask = (0, eval)(askCode) as Ask;
    const send = (path: string, type: XMLHttpRequestResponseType = "") => new Promise<XMLHttpRequest>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", path);
      xhr.responseType = type;
      xhr.onloadend = () => resolve(xhr);
      xhr.send("sent-body-secret");
    });
    const hook = (window as unknown as Record<string, { events: Record<string, unknown>[]; excerpts(reading?: unknown, grants?: unknown): Promise<Record<string, unknown>[] | null> }>)[key]!;
    const list = async (ids?: number[]) => (await ask(hook, readKey, ids))!.map(({ url, excerpt }) => [new URL(String(url)).pathname + new URL(String(url)).search, excerpt ?? null]);
    hook.events.length = 0;
    await fetch("/invalid?fetch", { method: "POST", body: "sent-body-secret" });
    await fetch({ toString: () => "/invalid?object" } as unknown as string);
    // The page can call it, not with the key: nothing is read, and nothing is kept as read.
    const refused: unknown[] = [];
    for (const forged of [undefined, "", null, true, {}, "0.0.0.0", { toString: () => readKey }, [readKey]]) refused.push(await hook.excerpts(forged), await hook.excerpts(forged, forged), await hook.excerpts(5000, forged));
    // With the numbers of its events and tokens that it made up, or the key itself in their place.
    const ids = hook.events.map(({ id }) => id as number);
    for (const made of [[1, 2, 3, 4], [0, 0, 0, 0], readKey.split(".").map(Number).slice(0, 4), []]) refused.push(await hook.excerpts(5000, ids.map((id) => [id, ...made])));
    const soon = (await list()).at(-1); // its end is never sure: it is released after the delay, unless it was read
    // The same asking again, as a page that heard it would send it: each one comes once.
    refused.push(await hook.excerpts(...ask.last), await hook.excerpts(ask.last[0] - 1, ask.last[1]));
    const text = (await send("/invalid?xhr", "text")).responseText;
    const json = (await send("/invalid?json", "json")).response;
    await send("/long?xhr");
    await new Promise((r) => setTimeout(r, 2500)); // longer than a response without end is held
    const first = await list();
    hook.events.length = 0;
    await fetch({ toString: () => "/invalid?unread" } as unknown as string);
    // Twice in the same instant, as React does in development; then a request opened again by the page.
    await Promise.all([fetch("/invalid?twice"), fetch("/invalid?twice")]);
    const again = await send("/invalid?again");
    again.open("GET", "/ok");
    await new Promise((r) => setTimeout(r, 2500));
    const second = await list();
    // Opened again with the browser's own open(): the page's next response is not the one of the failed request.
    const { open } = (window as unknown as { before: { open: XMLHttpRequest["open"] } }).before;
    const reused = await send("/invalid?reused");
    const reload = (path: string) => new Promise((resolve) => {
      open.call(reused, "GET", path, true);
      reused.onloadend = resolve;
      reused.send();
    });
    await reload("/ok");
    const third = [(await list()).at(-1)];
    await reload("/invalid?reload");
    third.push(...(await list()).slice(-2));
    hook.events.splice(-2);
    const events = hook.events.some((event) => "excerpt" in event);
    const shown = hook.events.splice(0);
    // The same, when a listener of the page that came first keeps the change of state from the others.
    const stopped: unknown[] = [];
    for (const next of ["/ok?stopped", "/page?stopped", "/refused?stopped", "/invalid?stopped-again"]) {
      const xhr = new XMLHttpRequest();
      let stop = false;
      xhr.addEventListener("readystatechange", (event) => void (stop && event.stopImmediatePropagation()));
      const ended = (path: string, again: boolean) => new Promise((resolve) => {
        if (again) open.call(xhr, "GET", path, true);
        else xhr.open("GET", path);
        xhr.onloadend = resolve;
        xhr.send();
      });
      await ended("/invalid?stopped", false);
      stop = true;
      await ended(next, true);
      stopped.push(await list());
      hook.events.length = 0;
    }
    // Sent twice, which throws: the request that runs is still followed.
    const twice = new XMLHttpRequest();
    twice.open("POST", "/invalid?twice-sent");
    const over = new Promise((resolve) => (twice.onloadend = resolve));
    twice.send();
    let error = "";
    try {
      twice.send();
    } catch (thrown) {
      error = (thrown as Error).name;
    }
    await over;
    const sentTwice = [error, hook.events.map(({ method }) => method).join(), ...(await list())];
    // Two boxes in a row, and a new request between them. The first one is checked: what a page in the way heard then
    // reads nothing of the new response, whatever it changes in it; only a new asking does, for the events that it names.
    hook.events.length = 0;
    await fetch("/invalid?box-one");
    const boxOne = await list();
    const [heardReading, heardGrants] = ask.last;
    await fetch("/invalid?box-two");
    const [oldId, newId] = hook.events.map(({ id }) => id as number) as [number, number];
    const stolen = [newId, ...heardGrants[0]!.slice(1)];
    const replayed: unknown[] = [];
    for (const [reading, grants] of [[heardReading, heardGrants], [heardReading + 1, heardGrants], [heardReading, [stolen]], [heardReading + 1, [stolen]], [heardReading + 1, [...heardGrants, [newId, 0, 0, 0, 0]]], [heardReading + 1, [[newId]]]] as const) replayed.push(await hook.excerpts(reading, grants));
    // The second box, with only the first request left in it, then with both.
    const boxTwo = [await list([oldId]), await list()];
    // Three failed requests, and the person removes two of them from the box. The page writes the number of the one
    // that stays on the two others, with its proof: their responses are still not read. Asked for afterwards, they are.
    hook.events.length = 0;
    await fetch("/invalid?stays");
    await fetch("/invalid?removed");
    await send("/invalid?removed-xhr");
    const [stays, ...removed] = hook.events as [Record<string, unknown>, ...Record<string, unknown>[]];
    const theirs = removed.map(({ id, proof }) => ({ id, proof }));
    for (const event of removed) Object.assign(event, { id: stays.id, proof: stays.proof });
    const sameNumber = await list([stays.id as number]);
    removed.forEach((event, i) => Object.assign(event, theirs[i]));
    const askedAfter = await list();
    // The page's own push() on the list makes another event while one is being kept: a console error, then a failed
    // request that ends at once. Each response keeps the number of its own event: asked for one, the other is not read.
    const nested: unknown[] = [];
    for (const inside of [() => console.error("nested"), () => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/invalid?inner", false);
      xhr.send();
    }]) {
      for (const outer of [() => fetch("/refused?outer"), () => send("/refused?outer")]) {
        hook.events.length = 0;
        hook.events.push = function (...added) {
          Reflect.deleteProperty(this, "push");
          const length = this.push(...added);
          inside();
          return length;
        };
        await outer();
        const [own, other] = hook.events.map(({ id }) => id as number) as [number, number];
        const read = async (id: number) => (await ask(hook, readKey, [id]))!.flatMap(({ kind, excerpt }) => (kind === "request" ? [excerpt ?? null] : []));
        nested.push([await read(other), await read(own)]);
      }
    }
    hook.events.splice(0, Infinity, ...shown);
    // What the extension finds cannot be replaced, so the page is never handed the key.
    const w = window as unknown as Record<string, unknown>;
    const fixed = [Reflect.set(hook, "excerpts", () => null), Reflect.set(w, key, {}), Reflect.deleteProperty(w, key), Reflect.defineProperty(w, key, { value: {} }), w[key] === hook, readKey in window];
    return { refused, text, json, soon, first, second, third, stopped, sentTwice, fixed, events, boxOne, replayed, boxTwo, sameNumber, askedAfter, nested };
  }, { key: HOOK, readKey, askCode: ASK_CODE });
  assert.deepEqual(read, {
    refused: Array(30).fill(null),
    boxOne: [["/invalid?box-one", INVALID]],
    replayed: Array(6).fill(null),
    sameNumber: [["/invalid?stays", INVALID], ["/invalid?removed", null], ["/invalid?removed-xhr", null]],
    nested: [...Array(2).fill([[null], [REFUSED]]), ...Array(2).fill([[null, INVALID], [REFUSED, null]])],
    askedAfter: [["/invalid?stays", INVALID], ["/invalid?removed", INVALID], ["/invalid?removed-xhr", INVALID]],
    boxTwo: [[["/invalid?box-one", INVALID], ["/invalid?box-two", null]], [["/invalid?box-one", INVALID], ["/invalid?box-two", INVALID]]],
    text: INVALID, json: JSON.parse(INVALID),
    soon: ["/invalid?object", INVALID],
    first: [["/invalid?fetch", INVALID], ["/invalid?object", INVALID], ["/invalid?xhr", INVALID], ["/invalid?json", null], ["/long?xhr", null]],
    second: [["/invalid?unread", null], ["/invalid?twice", INVALID], ["/invalid?twice", INVALID], ["/invalid?again", null]],
    third: [["/invalid?reused", null], ["/invalid?reused", null], ["/invalid?reload", INVALID]],
    stopped: [[["/invalid?stopped", null]], [["/invalid?stopped", null]], [["/invalid?stopped", null], ["/refused?stopped", REFUSED]], [["/invalid?stopped", null], ["/invalid?stopped-again", INVALID]]],
    sentTwice: ["InvalidStateError", "POST", ["/invalid?twice-sent", INVALID]],
    fixed: [false, false, false, false, true, false],
    events: false,
  });
  // Nobody asked: not even an excerpt that the page wrote itself is shown.
  await replies.page.evaluate((key) => {
    const { events } = (window as unknown as Record<string, { events: Record<string, unknown>[] }>)[key]!;
    for (const event of events) event.excerpt = "forged-excerpt";
  }, HOOK);
  await startAnnotating(cdp, replies.page);
  await openBox(replies.page, replies.dom);
  const unasked = await rows(replies.dom);
  assert.ok(unasked.length === 4 && !/forged-excerpt|validation/.test(unasked.join()), JSON.stringify(unasked));
  console.log("ok: the page gets the same responses, and their text is read only when asked");

  // The choice of the excerpts in the box: unchecked, even here.
  const asked = await open("localhost", "/page?excerpts");
  await startAnnotating(cdp, asked.page);
  await asked.page.keyboard.press("Escape");
  await asked.page.evaluate(async () => {
    await fetch("/cut").catch(() => undefined);
    for (const path of ["/refused", "/invalid", "/long"]) await fetch(path, { method: "POST", body: "sent-body-secret", headers: { "x-sent": "sent-header-secret" } });
  });
  // The test slows the reading down, or breaks it, on the side of the extension: the page cannot. Only this call has three arguments in the page's world.
  await inExtension(CDP_URL, `void (() => {
    const real = chrome.scripting.executeScript;
    globalThis.slowed = { delay: 0, broken: false, asked: 0, answered: 0 };
    chrome.scripting.executeScript = async (injection) => {
      if (injection.world !== "MAIN" || injection.args?.length !== 3) return real.call(chrome.scripting, injection);
      slowed.asked++;
      await new Promise((r) => setTimeout(r, slowed.delay));
      if (slowed.broken) throw new Error("broken");
      return real.call(chrome.scripting, injection).finally(() => slowed.answered++);
    };
  })()`);
  const set = (values: { delay?: number; broken?: boolean }) => inExtension(CDP_URL, `void Object.assign(slowed, ${JSON.stringify(values)})`);
  const askedCount = () => inExtension<number>(CDP_URL, "slowed.asked");
  const pending = () => inExtension<number>(CDP_URL, "slowed.asked - slowed.answered");
  const lined = async () => (await rows(asked.dom)).map((text) => text.replace(/ \(\d+ ms\)$/, ""));
  const requests = ["GET /cut → failed", "POST /refused → 403", "POST /invalid → 422", "POST /long → 422"];
  const withBoth = [...requests.slice(0, 2), REFUSED.replace("reply-body-secret", "[masqué]"), requests[2]!, INVALID, requests[3]!];
  const withOne = [...requests.slice(0, 3), INVALID, requests[3]!];
  const excerptsOf = (events: PageEvent[] | undefined) => events?.map((event) => (event.kind === "request" ? (event.excerpt ?? null) : "console"));
  const none = [null, null, null, null];
  await startAnnotating(cdp, asked.page);
  await openBox(asked.page, asked.dom);
  assert.equal(await attached(asked.dom), true);
  assert.deepEqual(await excerptBox(asked.dom), { checked: false, disabled: false }, "unchecked on localhost too");
  assert.deepEqual(await lined(), requests);
  assert.deepEqual(excerptsOf(await save(asked.page, asked.dom, "Not asked")), none);

  await openBox(asked.page, asked.dom);
  for (const act of ["this.click()", "this.closest('label').click()", "this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))"])
    assert.deepEqual(await excerptBox(asked.dom, act), { checked: false, disabled: false }, `${act} does not check it`);
  await asked.page.waitForTimeout(500);
  assert.deepEqual([await lined(), await askedCount()], [requests, 0], "without the person, no response is read");

  await clickExcerpts(asked.page, asked.dom);
  await until(async () => (await lined()).length === withBoth.length);
  assert.deepEqual(await lined(), withBoth, "each excerpt is under its request, masked");
  const shown = (await flat(asked.dom)).filter((n) => n.nodeName === "CODE");
  for (const node of shown) assert.ok(await isVisible(asked.dom, node), "the list unfolds");
  if (process.argv[2]) await asked.page.screenshot({ path: process.argv[2].replace(/(\.\w+)?$/, "-excerpts$1") });
  await click(asked.page, asked.dom, button("Remove excerpt"), "Remove excerpt");
  assert.deepEqual(await lined(), withOne, "the request stays");
  await clickExcerpts(asked.page, asked.dom);
  assert.deepEqual(await lined(), requests, "unchecked: none is left");
  await clickExcerpts(asked.page, asked.dom);
  await until(async () => (await lined()).length === withOne.length);
  assert.deepEqual(await lined(), withOne, "a removed excerpt does not come back");
  await focusField(asked.page, asked.dom);
  const chosen = await save(asked.page, asked.dom, "With one excerpt");
  assert.deepEqual(excerptsOf(chosen), [null, null, INVALID, null], "the note has what the box showed");
  assert.ok(!JSON.stringify(chosen).includes("secret"), JSON.stringify(chosen));

  // A whole line removed takes its excerpt away. Once no response is left, the choice is gone.
  await openBox(asked.page, asked.dom);
  assert.deepEqual(await excerptBox(asked.dom), { checked: false, disabled: false }, "unchecked again in each box");
  await clickExcerpts(asked.page, asked.dom);
  for (const left of [withBoth.slice(1), withOne.slice(2)]) {
    await click(asked.page, asked.dom, button("Remove"), "Remove");
    assert.deepEqual(await lined(), left);
  }
  await click(asked.page, asked.dom, button("Remove"), "Remove");
  await click(asked.page, asked.dom, button("Remove"), "Remove");
  assert.equal(await excerptBox(asked.dom), null, "no response, no choice");
  await asked.page.keyboard.press("Escape");

  // Unchecked, either of them: nothing is sent.
  await openBox(asked.page, asked.dom);
  await clickExcerpts(asked.page, asked.dom);
  await clickExcerpts(asked.page, asked.dom);
  await focusField(asked.page, asked.dom);
  assert.deepEqual(excerptsOf(await save(asked.page, asked.dom, "Unchecked excerpts")), none);
  await openBox(asked.page, asked.dom);
  await clickExcerpts(asked.page, asked.dom);
  assert.deepEqual(await lined(), withBoth);
  const clickAttach = () => click(asked.page, asked.dom, (n) => n.nodeName === "INPUT" && (n.attributes?.includes("checkbox") ?? false), "Attach to the note");
  await clickAttach();
  assert.deepEqual([await attached(asked.dom), await excerptBox(asked.dom), await lined()], [false, { checked: false, disabled: true }, requests]);
  await clickAttach();
  assert.deepEqual([await attached(asked.dom), await excerptBox(asked.dom), await lined()], [true, { checked: false, disabled: false }, requests], "attached again, still without them");
  await focusField(asked.page, asked.dom);
  assert.deepEqual(excerptsOf(await save(asked.page, asked.dom, "Attached again")), none);

  // Unchecked while they are read, by either of them, then saved while they are read: the late reply changes nothing.
  // The worker waits one second at most for the page.
  await set({ delay: 800 });
  await openBox(asked.page, asked.dom);
  await asked.page.keyboard.type("Saved while reading");
  const labelled = (text: string) => pointIn(asked.dom, (n) => n.nodeName === "LABEL" && textOf(n) === text);
  const [choice, attach, comment] = [await labelled(EXCERPT_LABEL), await labelled("Attach to the note"), await pointInField(asked.dom)];
  /** The person checks the choice, then does something else at once: the page has not answered yet, and does afterwards. */
  const whileReading = async (act: () => Promise<void>) => {
    await asked.page.mouse.click(...choice);
    await until(async () => (await pending()) === 1);
    await act();
    assert.equal(await pending(), 1, "still reading");
    await until(async () => (await pending()) === 0);
    await asked.page.waitForTimeout(300);
  };
  for (const uncheck of [choice, attach]) {
    await whileReading(() => asked.page.mouse.click(...uncheck));
    assert.deepEqual([(await excerptBox(asked.dom))?.checked, await lined()], [false, requests]);
  }
  await asked.page.mouse.click(...attach);
  await whileReading(async () => {
    await asked.page.mouse.click(...comment);
    await asked.page.keyboard.press("Enter");
  });
  assert.deepEqual(excerptsOf(await savedEvents(asked.page, "Saved while reading")), none);

  // Nothing to show: the box says so.
  await set({ delay: 0, broken: true });
  await openBox(asked.page, asked.dom);
  await clickExcerpts(asked.page, asked.dom);
  const says = async (start: string) => {
    const node = (await flat(asked.dom)).find((n) => textOf(n).startsWith(start));
    return node !== undefined && (await isVisible(asked.dom, node));
  };
  assert.ok(await says("The responses could not be read."));
  await set({ broken: false });
  await clickExcerpts(asked.page, asked.dom);
  assert.ok(!(await says("The responses could not be read.")), "unchecked, it says nothing");
  await clickExcerpts(asked.page, asked.dom);
  assert.deepEqual(await lined(), withBoth);
  assert.ok(!(await says("No response to show")));
  await asked.page.keyboard.press("Escape");
  await asked.page.evaluate(async (key) => {
    (window as unknown as Record<string, { events: object[] }>)[key]!.events.length = 0;
    await fetch("/long");
  }, HOOK);
  await openBox(asked.page, asked.dom);
  await clickExcerpts(asked.page, asked.dom);
  assert.ok(await says("No response to show"));
  await asked.page.keyboard.press("Escape");

  // Once the box is open, the shown request leaves the page's list and one that looks the same comes: its text is not the one of the line.
  const alike = (body: string, first: boolean) => asked.page.evaluate(async ({ key, body, first }) => {
    const { events } = (window as unknown as Record<string, { events: { ms: number }[] }>)[key]!;
    if (first) events.length = 0;
    else for (let i = 0; i < 49; i++) console.error("filler");
    await fetch(body);
    events.at(-1)!.ms = 5;
  }, { key: HOOK, body, first });
  await alike("/invalid", true);
  await openBox(asked.page, asked.dom);
  await alike("/invalid", false);
  await clickExcerpts(asked.page, asked.dom);
  assert.ok(await says("No response to show"));
  assert.deepEqual(await lined(), ["GET /invalid → 422"]);
  await asked.page.keyboard.press("Escape");
  console.log("ok: the excerpts are asked for, shown, removed one by one, and the note has what the box shows");

  // Each function that reads a response, replaced by the page: before Alt+C, no excerpt; after, it is not called.
  const replaced = await replies.page.evaluate(async ({ code, key, askCode }) => {
    const ask = (0, eval)(askCode) as Ask;
    type Frame = typeof globalThis & Record<string, { excerpts(readKey?: string): Promise<{ url: string; excerpt?: string }[]> }>;
    const both = (w: Frame): [object, string, string][] => [[Object.getPrototypeOf(w.Uint8Array.prototype), "byteLength", "fetch,xhr"]];
    const ofFetch = (w: Frame): [object, string, string][] => [
      [w.Response.prototype, "clone", "fetch"], [w.Response.prototype, "headers", "fetch"], [w.Response.prototype, "body", "fetch"], [w.Headers.prototype, "get", "fetch"],
      [w.ReadableStream.prototype, "getReader", "fetch"], [w.ReadableStream.prototype, "cancel", "fetch"], [w.ReadableStreamDefaultReader.prototype, "read", "fetch"],
      [w.ReadableStreamDefaultReader.prototype, "cancel", "fetch"], [w.TextDecoder.prototype, "decode", "fetch"], [w, "TextDecoder", "fetch"], [w, "setTimeout", "fetch"], [w, "clearTimeout", "fetch"],
    ];
    const ofXhr = (w: Frame): [object, string, string][] => [
      [w.XMLHttpRequest.prototype, "getResponseHeader", "xhr"], [w.XMLHttpRequest.prototype, "responseText", "xhr"], [w.XMLHttpRequest.prototype, "responseType", "xhr"],
      [w.ProgressEvent.prototype, "loaded", "xhr"], [w.TextEncoder.prototype, "encode", "xhr"], [w, "TextEncoder", "xhr"],
    ];
    const list = (w: Frame) => [...both(w), ...ofFetch(w), ...ofXhr(w)];
    const wrong: string[] = [];
    const attempt = async (index: number, before: boolean) => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      const w = frame.contentWindow as unknown as Frame;
      const [owner, name, kinds] = list(w)[index]!;
      let calls = 0;
      const replace = () => {
        const found = Object.getOwnPropertyDescriptor(owner, name)!;
        const spy = (own: Function) => new Proxy(own, { apply: (target, self, args) => (calls++, Reflect.apply(target, self, args)), construct: (target, args) => (calls++, Reflect.construct(target, args)) });
        Object.defineProperty(owner, name, found.get ? { ...found, get: spy(found.get) as () => unknown } : { ...found, value: spy(found.value) });
      };
      if (before) replace();
      const readKey = (w as unknown as { eval(code: string): string }).eval(code);
      if (!before) replace();
      await w.fetch("/invalid?fetch");
      await new Promise((resolve) => {
        const xhr = new w.XMLHttpRequest();
        xhr.open("GET", "/invalid?xhr");
        xhr.onloadend = resolve;
        xhr.send();
      });
      const got = (await ask(w[key], readKey))!.filter((event) => event.excerpt).map((event) => String(event.url).split("?")[1]).join();
      const expected = ["fetch", "xhr"].filter((kind) => !before || !kinds.split(",").includes(kind)).join();
      if (calls !== 0 || got !== expected) wrong.push(`${name} ${before ? "before" : "after"}: ${calls} calls, excerpts of ${got}`);
      frame.remove();
    };
    const count = list(window as unknown as Frame).length;
    await Promise.all(Array.from({ length: count * 2 }, (_, i) => attempt(i >> 1, i % 2 === 0)));
    // Removed by the page: no excerpt when a response needs it, and the events are kept all the same.
    const removed: string[] = [];
    for (const pick of [(w: Frame) => [w, "TextEncoder"], (w: Frame) => [w.Response.prototype, "clone"]] as ((w: Frame) => [object, string])[]) {
      const frame = document.body.appendChild(document.createElement("iframe"));
      const w = frame.contentWindow as unknown as Frame;
      Reflect.deleteProperty(...pick(w));
      const readKey = (w as unknown as { eval(code: string): string }).eval(code);
      await w.fetch("/invalid?removed");
      removed.push(...(await ask(w[key], readKey))!.map((event) => `${new URL(String(event.url)).search} ${event.excerpt}`));
      frame.remove();
    }
    const inFrame = async (change: (w: Frame) => void) => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      const w = frame.contentWindow as unknown as Frame;
      change(w);
      const readKey = (w as unknown as { eval(code: string): string }).eval(code);
      const xhr = new w.XMLHttpRequest();
      await new Promise((resolve) => (xhr.open("GET", "/invalid?xhr"), (xhr.onloadend = resolve), xhr.send()));
      if (typeof w.fetch === "function") await w.fetch("/invalid?fetch");
      const got = (await ask(w[key], readKey))!.map((event) => `${String(event.url).split("?")[1]} ${event.excerpt !== undefined}`).join();
      frame.remove();
      return got;
    };
    // A getter of the page on a global that only the excerpts need: never read.
    const accessors: string[] = [];
    for (const name of ["Headers", "ReadableStream", "ReadableStreamDefaultReader", "TextDecoder", "TextEncoder", "Uint8Array", "Performance", "ProgressEvent", "setTimeout", "clearTimeout"]) {
      let reads = 0;
      const got = await inFrame((w) => {
        const value = Reflect.get(w, name);
        Object.defineProperty(w, name, { configurable: true, get: () => (reads++, value) });
      });
      accessors.push(`${name} ${reads} ${got}`);
    }
    // Without fetch, XMLHttpRequest is followed all the same.
    const without: string[] = [];
    for (const value of [undefined, null]) without.push(await inFrame((w) => Reflect.set(w, "fetch", value)));
    return { count, wrong, removed, accessors, without };
  }, { code: HOOK_CODE, key: HOOK, askCode: ASK_CODE });
  assert.deepEqual(replaced, { count: 19, wrong: [], removed: [`?removed ${INVALID}`, "?removed undefined"],
    accessors: [
      ...["Headers", "ReadableStream", "ReadableStreamDefaultReader", "TextDecoder"].map((name) => `${name} 0 xhr true,fetch false`), "TextEncoder 0 xhr false,fetch true", "Uint8Array 0 xhr false,fetch false",
      "Performance 0 xhr true,fetch false", "ProgressEvent 0 xhr false,fetch true", "setTimeout 0 xhr true,fetch false", "clearTimeout 0 xhr true,fetch false",
    ],
    without: ["xhr true", "xhr true"],
  });
  console.log("ok: no function that the page replaced runs once more to read a response");

  // Function.prototype.toString, which tells the browser's own functions, and addEventListener: replaced by the page, they are called as often as before this change.
  const counted = await replies.page.evaluate(async ({ code, key, askCode }) => {
    const ask = (0, eval)(askCode) as Ask;
    type Event = { kind: string; url: string; excerpt?: string };
    type Frame = typeof globalThis & Record<string, { events: Event[]; excerpts(readKey?: string): Promise<Event[]> }>;
    const run = async (change: (w: Frame, calls: string[]) => void | ((readKey?: number[]) => Promise<void>), late = false) => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      const w = frame.contentWindow as unknown as Frame;
      const calls: string[] = [];
      const after = late ? undefined : change(w, calls);
      const readKey = (w as unknown as { eval(code: string): number[] | undefined }).eval(code);
      if (late) change(w, calls);
      // Each Alt+C injects the script again: it stops at once, before any check.
      if ((w as unknown as { eval(code: string): unknown }).eval(code) !== undefined) calls.push("a second key");
      w.console.error("kept");
      const xhr = new w.XMLHttpRequest();
      await new Promise((resolve) => (xhr.open("GET", "/invalid?xhr"), (xhr.onloadend = resolve), xhr.send()));
      await w.fetch("/invalid?fetch");
      // A fetch that is not known to be the browser's own is followed by its timing.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await after?.(readKey);
      const got = ((readKey && ((await ask(w[key], readKey)) as Event[] | null)) || w[key]!.events).map((event) => (event.kind === "console" ? "console" : `${event.url.split("?")[1]} ${event.excerpt !== undefined}`)).sort().join();
      frame.remove();
      return `${calls.join()} | ${got}`;
    };
    const toString = (fail: boolean) => (w: Frame, calls: string[]) => {
      const real = w.Function.prototype.toString;
      w.Function.prototype.toString = function (this: Function) {
        calls.push("toString");
        if (fail) throw new Error("trap");
        return real.call(this);
      };
    };
    const listener = (owner: (w: Frame) => EventTarget) => (w: Frame, calls: string[]) => {
      const real = w.EventTarget.prototype.addEventListener;
      owner(w).addEventListener = function (this: EventTarget, type: string, ...rest: [EventListener]) {
        calls.push(type);
        if (type === "readystatechange") throw new Error("trap");
        return real.call(this, type, ...rest);
      };
    };
    // Reflect.apply and Reflect.construct, which make and fill the numbers of the reading key: a page that replaced them would see it.
    const reflect = (name: "apply" | "construct") => (w: Frame, calls: string[]) => {
      const real = w.Reflect[name] as (...args: unknown[]) => unknown;
      (w.Reflect as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        if (args[0] === w.Uint32Array || args[0] === w.Crypto.prototype.getRandomValues || args[0] === w.Object.freeze) calls.push("key");
        return real(...args);
      };
    };
    // One that answers for itself with the text of the browser's function, and passes everything else on.
    const lying = (w: Frame, calls: string[]) => {
      const real = w.Reflect.apply;
      const text = w.Function.prototype.toString;
      const fake = (target: Function, self: unknown, args: unknown[]): unknown => {
        if (target === w.Uint32Array || target === w.Crypto.prototype.getRandomValues || target === w.Object.freeze) calls.push("key");
        return target === text && self === fake ? "function apply() { [native code] }" : real(target, self, args);
      };
      (w.Reflect as unknown as Record<string, unknown>).apply = fake;
    };
    // Both at once: a toString that answers for the page's functions, so that nothing tells its Reflect.apply from the browser's.
    // It keeps all that goes through, then tries each value, and the key that numbers it saw would make.
    const joint = (w: Frame, calls: string[]) => {
      // Written in the frame itself, as its own scripts are: their functions are of its world.
      const seen = (w as unknown as { eval(code: string): unknown[] }).eval(`(() => {
        const [apply, text] = [Reflect.apply, Function.prototype.toString];
        const seen = [];
        const fakes = new Map();
        const fakeApply = (target, self, args) => (seen.push(target, self, ...args), apply(target, self, args));
        const fakeText = function () { return fakes.get(this) ?? apply(text, this, []); };
        fakes.set(fakeApply, "function apply() { [native code] }").set(fakeText, "function toString() { [native code] }");
        Reflect.apply = fakeApply;
        Function.prototype.toString = fakeText;
        return seen;
      })()`);
      return async (readKey?: number[]) => {
        const lists = seen.filter((value): value is number[] => typeof value === "object" && value !== null && typeof (value as number[])[0] === "number");
        if (lists.some((list) => list === readKey || list instanceof w.Uint32Array || (list[0] === readKey?.[0] && list[7] === readKey?.[7]))) calls.push("saw the key");
        for (const tried of [...seen, ...lists]) if ((await ask(w[key], tried)) !== null || (await w[key]!.excerpts(tried as never)) !== null) calls.push("read without a click");
      };
    };
    return [
      await run(joint),
      await run(lying), await run(lying, true),
      await run(reflect("apply")), await run(reflect("construct")), await run(reflect("apply"), true), await run(reflect("construct"), true),
      await run(toString(false)), await run(toString(true)), await run(toString(true), true),
      await run(listener((w) => w.XMLHttpRequest.prototype)), await run(listener((w) => w.EventTarget.prototype)), await run(listener((w) => w.EventTarget.prototype), true),
    ];
  }, { code: HOOK_CODE, key: HOOK, askCode: ASK_CODE });
  assert.deepEqual(counted, [
    // Replaced before Alt+C: no key is made, so nothing can be read, and the page saw no number of one. Everything is still followed.
    // Nothing in the page finds out two functions that lie together: the key comes from the extension, and the page never has it.
    " | console,fetch true,xhr true",
    " | console,fetch false,xhr false", " | console,fetch true,xhr true",
    " | console,fetch false,xhr false", " | console,fetch false,xhr false", " | console,fetch true,xhr true", " | console,fetch true,xhr true",
    // One call, as the check of fetch made before, and no excerpt. Everything is still followed.
    "toString | console,fetch false,xhr false", "toString | console,fetch false,xhr false", " | console,fetch true,xhr true",
    // The three listeners that a request already had go through the page's addEventListener; the new one never does.
    "load,error,timeout | console,fetch true,xhr true",
    // Without the browser's own, a request opened again would not be seen: no excerpt of its text.
    "error,unhandledrejection,load,error,timeout | console,fetch true,xhr false", "load,error,timeout | console,fetch true,xhr true",
  ]);
  console.log("ok: a toString or an addEventListener that the page replaced is not called once more");

  // Another site, served by the test in the browser itself: the box is not checked.
  const other = await context.newPage();
  pages.push(other);
  await other.route("http://site.test/**", (route) => route.fulfill(route.request().url().endsWith("/invalid") ? { status: 422, contentType: "application/json", body: INVALID } : { contentType: "text/html", body: HTML }));
  await other.goto("http://site.test/page");
  await other.bringToFront();
  await startAnnotating(cdp, other);
  await other.evaluate(() => console.error("elsewhere"));
  const otherDom = await context.newCDPSession(other);
  await otherDom.send("DOM.enable");
  await openBox(other, otherDom);
  assert.ok((await texts(otherDom)).includes("1 error, 0 failed requests"));
  assert.equal(await attached(otherDom), false, "not checked away from localhost");
  assert.equal(await excerptBox(otherDom), null, "no failed response, no choice");
  assert.equal(await save(other, otherDom, "Elsewhere"), undefined);
  await other.evaluate(() => fetch("/invalid"));
  await openBox(other, otherDom);
  assert.deepEqual([await attached(otherDom), await excerptBox(otherDom)], [false, { checked: false, disabled: true }]);
  console.log("ok: not attached by default on another site");

  // From page load: off by default, then on. The tab has already been activated.
  await page.bringToFront();
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await hooked(page), false, "off by default: a reload leaves the page alone");
  assert.equal(await setOption(true), 2);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await hooked(page), true);
  await startAnnotating(cdp, page);
  await openBox(page, dom);
  const early = await rows(dom);
  assert.deepEqual([early[0], early[1]?.replace(/\d+ ms/, "N ms"), early.length], ["early error", "PUT /early → 500 (N ms)", 2]);
  assert.ok((await texts(dom)).includes("Listed since the page loaded."));
  // The key reached the extension, though nobody returned it: the response from before Alt+C is read.
  assert.match(await readKeyOf(page), /^\d+(\.\d+){7}$/);
  await clickExcerpts(page, dom);
  await until(async () => (await rows(dom)).length === 3);
  assert.equal((await rows(dom))[2], "reply-body-secret");
  await click(page, dom, button("Remove excerpt"), "Remove excerpt");
  await focusField(page, dom);
  assert.equal((await save(page, dom, "From the load"))?.length, 2);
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
