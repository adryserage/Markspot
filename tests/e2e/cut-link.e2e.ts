// The connection to the local program is cut, and notes are removed or resolved meanwhile: the open page finds
// the right list by itself. In its own Chrome, with a program that the test cuts (tests/fixtures/cut-host.ts).
// Run: npm run build && node tests/e2e/cut-link.e2e.ts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ulid } from "ulid";
import { LOCAL_SCOPE, type AnnotationId } from "../../src/core/model.ts";
import { openHostStore } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, startAnnotating, WINDOW } from "./extension.ts";
import { ownChrome } from "./own-chrome.ts";
import { assertTyping, classes, click, flat, textOf, until } from "./ui.ts";

const root = await mkdtemp(join(tmpdir(), "markspot-cut-link-"));
const { url, server } = await serveFixtures();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = async (line: string) => (await readFile(join(root, "host.log"), "utf8")).split("\n").filter((l) => l === line).length;
const put = (name: string) => writeFile(join(root, name), "");
const restore = () => rm(join(root, "cut"));
let own: Awaited<ReturnType<typeof ownChrome>> | undefined;
try {
  own = await ownChrome(root, "extension", resolve("tests/fixtures/cut-host.ts"));
  const { browser, cdp, cdpUrl, agent, dataDir } = own;
  const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE });
  const ids: AnnotationId[] = [];
  for (const y of [100, 200, 300, 400, 500, 600]) {
    const note = sampleNote(ulid());
    const rect = { x: 300, y, width: 40, height: 20 };
    const mark = { ...note.mark, rect, anchor: { ...note.mark.anchor, selector: "#nowhere" } };
    const { annotation } = await store.create({ ...note, page: { ...note.page, url }, mark } as unknown as typeof note, { zone: PNG, context: PNG });
    ids.push(annotation.id);
  }
  const [muted, refused, removed, resolved, , slowed] = ids as [AnnotationId, AnnotationId, AnnotationId, AnnotationId, AnnotationId, AnnotationId];

  const context = browser.contexts()[0]!;
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  await page.evaluate(() => void document.body.setAttribute("data-same-page", ""));

  /** The pins of the page, "✓" after the number of a resolved note. */
  const pins = async () => (await flat(dom)).filter((n) => classes(n).includes("pin")).map((n) => textOf(n) + (classes(n).includes("resolved") ? "✓" : "")).join(" ");
  const card = async () => (await flat(dom)).some((n) => classes(n).includes("card"));
  const become = async (expected: string, what: string) => {
    await until(async () => (await pins()) === expected);
    assert.equal(await pins(), expected, what);
  };
  const remove = async (id: AnnotationId) => assert.deepEqual(await store.clearNotes([id], { includeOpen: true }), [id]);
  const cut = async () => {
    const before = await log("cut");
    await put("cut");
    await until(async () => (await log("cut")) > before);
    assert.equal(await log("cut"), before + 1, "the connection is cut");
  };
  const stopWorker = async () => {
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.includes(EXTENSION_ID));
    assert.ok(worker, "the extension runs");
    await cdp.send("Target.closeTarget", { targetId: worker.targetId });
  };
  await become("1 2 3 4 5 6", "the notes show on the page");

  for (const { how, id, before, after, syncs } of [
    { how: "mute", id: muted, before: "1 2 3 4 5 6", after: "2 3 4 5 6", syncs: 2 },
    { how: "refuse", id: refused, before: "2 3 4 5 6", after: "3 4 5 6", syncs: 2 },
    { how: "slow", id: slowed, before: "3 4 5 6", after: "3 4 5", syncs: 1 },
  ]) {
    await cut();
    await remove(id);
    await put(how);
    const asked = await log("sync");
    await restore();
    await until(async () => !existsSync(join(root, how)));
    assert.ok(!existsSync(join(root, how)), `the first request for the list met: ${how}`);
    const starts = await log("start");
    await sleep(5_000);
    assert.equal(await pins(), before, "no pin leaves before the list is read, and it is not asked again at once");
    for (let left = 3; left > 0 && (await pins()) !== after; left--) await until(async () => (await pins()) === after);
    assert.equal(await pins(), after, "the list takes the pin away");
    assert.equal(await log("sync"), asked + syncs, "a slow list is not asked again, a lost one is");
    assert.equal(await log("start"), starts, "on the same connection");
    console.log(`ok: a first request for the list (${how}) ends with the right pins`);
  }

  // More than a minute, and Chrome stops the extension. Stopped by hand: a debugger attached to it may keep it alive.
  await click(page, dom, (n, text) => classes(n).includes("pin") && text === "3", "pin 3");
  await until(card);
  assert.ok(await card(), "the card of the note is open");
  await cut();
  await remove(removed);
  assert.equal((await agent.resolve(resolved, "Done.", { kind: "agent", id: "claude-code", name: "Claude Code" })).kind, "resolved");
  await sleep(62_000);
  assert.equal(await pins(), "3 4 5", "nothing changes during the cut");
  await inExtension(cdpUrl, "void (globalThis.beforeStop = true)");
  await stopWorker();
  // Longer than a reply waits for the list: a page that read it now would lose every pin.
  await sleep(5_000);
  assert.equal(await pins(), "3 4 5", "nor when the extension stops while the program is away");
  assert.ok(await card(), "and the card stays open");
  await restore();
  await become("4✓ 5", "the removed note leaves, the resolved one says so, the other stays");
  assert.equal(await card(), false, "the card of the removed note is closed");
  assert.equal(await inExtension(cdpUrl, "Boolean(globalThis.beforeStop)"), false, "the extension did stop");
  assert.ok(await page.evaluate(() => document.body.hasAttribute("data-same-page")), "the page was not loaded again");
  console.log("ok: after more than a minute, the page finds the right list without a reload");

  // The computer changes while a queued note is on its way: the sync of the connection before must not ask on the new one.
  await cut();
  const box = (await page.locator("h1").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, "the field takes the typing");
  await page.keyboard.type("Queued");
  await page.keyboard.press("Enter");
  const pinCount = async () => (await pins()).split(" ").length;
  await until(async () => (await pinCount()) === 3);
  assert.equal(await pinCount(), 3, "the note waits in the queue");
  await put("stall");
  await restore();
  await until(async () => !existsSync(join(root, "stall")));
  assert.ok(!existsSync(join(root, "stall")), "the queued note is on its way");
  const [starts, syncs] = [await log("start"), await log("sync")];
  const setupOpened = context.waitForEvent("page", (p) => p.url().endsWith("/dist/setup.html"));
  await cdp.send("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/dist/setup.html` });
  const setup = await setupOpened;
  await setup.waitForLoadState("load");
  // Back to this computer, already the chosen one: the same path as any change.
  await setup.evaluate("chrome.runtime.sendMessage({ type: 'disconnectRemote' })");
  await until(async () => (await agent.list({ urlPrefix: url })).some((t) => t.annotation.comment === "Queued"));
  await sleep(1_000);
  assert.ok((await agent.list({ urlPrefix: url })).some((t) => t.annotation.comment === "Queued"), "the queued note arrives");
  assert.equal(await log("start"), starts + 1, "on one new connection");
  assert.equal(await log("sync"), syncs + 1, "which asks for the list once");
  await become("4✓ 5 7", "and the page shows it");
  console.log("ok: a sync cut by a change of computer does not ask on the new connection");

  // The extension starts again without the program: it has no list, and a copy must not take the pins away.
  await setup.close();
  await page.bringToFront();
  await cut();
  await stopWorker();
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "the notes menu");
  /** The states the menu shows, in the order of the notes. */
  const states = async () => (await flat(dom)).filter((n) => classes(n).includes("state")).map(textOf).join(", ");
  await until(async () => (await states()) === "Resolved, Open, Open");
  assert.equal(await states(), "Resolved, Open, Open", "the states before the copy");
  await click(page, dom, (n) => (n.attributes ?? []).includes("Copy note 5 for Claude"), "copy note 5");
  await until(async () => (await states()) !== "Resolved, Open, Open");
  assert.equal(await states(), "Resolved, Copied, Open", "the copied note says so, the others keep their state");
  assert.equal(await pins(), "4✓ 5 7", "and no pin leaves");
  console.log("ok: a copy without the program keeps every pin");
} finally {
  await own?.browser.close().catch(() => undefined);
  own?.chrome.kill();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
