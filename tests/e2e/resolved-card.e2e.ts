// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the card of a note Claude resolved. The diff is text, a
// long one is cut, the capture "after" comes once the page is reloaded, and a request to undo goes to the
// session that made the fix, whose refusal shows in the card. Needs the local program.
// Then "Compare on the page", in two Chromes of its own: one image pixel per CSS px, then two.
// Run: npm run build && node tests/e2e/resolved-card.e2e.ts

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { ulid } from "ulid";
import { LOCAL_SCOPE } from "../../src/core/model.ts";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { ownChrome } from "./own-chrome.ts";
import { assertTyping, button, classes, click, flat, isVisible, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const [RED, GREEN] = ["rgb(230, 0, 0)", "rgb(0, 200, 0)"];
let color = RED;
// The page fades everything: the overlay must still be gone from the capture. The password must be covered in it.
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Carte</title><style>* { transition: all 1s }</style><body style="margin:40px">
    <div id="carte" style="width:${color === RED ? 420 : 300}px;height:120px;background:${color}"><input type="password" value="x" style="margin:40px;background:#f0f"></div>
    <p id="texte" style="margin-top:300px">Un texte sans changement</p>`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const root = await mkdtemp(join(tmpdir(), "markspot-card-"));
const cwd = join(root, `boutique-${process.pid}`);
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());
const session = new Client({ name: "resolved-card", version: "1.0.0" });
let page: Page | undefined;
let dom!: CDPSession;
let restoreLang: (() => Promise<void>) | undefined;

const cls = (name: string) => (n: FlatNode) => classes(n).includes(name);
const shown = async (name: string) => (await flat(dom)).some(cls(name));
const texts = async () => (await flat(dom)).map(textOf).filter(Boolean);
const attribute = (n: FlatNode, name: string) => n.attributes?.[n.attributes.indexOf(name) + 1] ?? "";
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await session.callTool({ name, arguments: args }, { timeout: 60_000 });
  assert.ok(!result.isError, JSON.stringify(result.content));
  return result;
};
const open = async () => (await store.list({ urlPrefix: url, state: "open" }));
async function annotate(selector: string, comment: string) {
  const box = (await page!.locator(selector).boundingBox())!;
  await page!.mouse.click(box.x + box.width - 5, box.y + 5);
  await until(() => shown("composer"));
  await assertTyping(page!, "the field takes the typing");
  await page!.keyboard.type(comment);
  await page!.keyboard.press("Enter");
  await until(async () => (await open()).some((t) => t.annotation.comment === comment));
  return (await open()).find((t) => t.annotation.comment === comment)!.annotation;
}
const pin = (seq: number) => (n: FlatNode, text: string) => cls("pin")(n) && text === String(seq);
async function openCard(seq: number) {
  await click(page!, dom, pin(seq), `pin ${seq}`);
  await until(() => shown("card"));
  await page!.waitForTimeout(700);
}
const close = () => click(page!, dom, button("Fermer"), "Fermer");
const afterKeys = () => inExtension<string[]>(CDP_URL, `chrome.storage.local.getKeys().then((keys) => keys.filter((k) => k.startsWith("after:")))`);

try {
  const HOSTILE = `<img src=x onerror="document.title='pris'">`;
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src/Carte.html"), `${HOSTILE}\n`);
  await writeFile(join(cwd, "src/longue.css"), "x");
  await session.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("dist/cli.js"), "mcp"], cwd, env: { ...(process.env as Record<string, string>), MARKSPOT_CHANNEL: "", MARKSPOT_BYPASS: "0" } }));

  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const card = await annotate("#carte", "Mets la carte en vert");
  const plain = await annotate("#texte", "Texte trop petit");

  const added = Array.from({ length: 230 }, (_, i) => `+ligne ${i}`);
  await call("markspot_resolve_annotation", {
    id: card.id,
    reply: "Carte en vert.",
    changes: [
      { path: "src/Carte.html", diff: `--- /home/ada/Carte.html\n+++ /home/ada/Carte.html\n@@ -1 +1 @@\n-<b>avant</b>\n+${HOSTILE}` },
      { path: "src/longue.css", diff: ["--- /dev/null", "+++ b/src/longue.css", "@@ -0,0 +1,230 @@", ...added].join("\n") },
    ],
  });
  await call("markspot_resolve_annotation", { id: plain.id, reply: "Texte agrandi." });
  await until(async () => (await flat(dom)).filter((n) => cls("pin")(n) && classes(n).includes("resolved")).length === 2);

  // Before the reload, the page may still show the old code: no capture "after".
  await openCard(card.seq);
  assert.equal(await shown("compare"), false, "a capture was taken before the reload");
  assert.deepEqual(await afterKeys(), []);
  assert.ok(await shown("preview"), "the capture before is still there");
  const nodes = await flat(dom);
  const lines = nodes.map(textOf);
  assert.ok(lines.includes(`+${HOSTILE}\n`), "the diff shows its HTML as text");
  assert.equal(nodes.filter((n) => n.nodeName === "IMG").length, 0, "the diff created an element");
  assert.equal(await page.title(), "Carte", "the diff ran a script");
  assert.ok(lines.includes("src/Carte.html") && lines.includes("+1 −1") && lines.includes("+230 −0"), lines.join("|"));
  assert.ok(!lines.join().includes("/home/ada"), "the headers of the diff are gone");
  // 231 lines, header of the hunk included: the 200 first show.
  assert.ok(lines.includes("+ligne 198\n") && !lines.includes("+ligne 199\n"));
  assert.ok(lines.includes("31 lignes cachées"));
  assert.ok(lines.includes("Annuler ce changement"));
  await close();
  await openCard(plain.seq);
  assert.ok((await texts()).includes("Texte agrandi."), "a note without changes keeps its card");
  assert.equal((await shown("changes")) || (await texts()).includes("Annuler ce changement"), false);
  await close();
  console.log("ok: the diff is text, cut at 200 lines; a note without changes keeps its card");

  color = GREEN;
  await page.reload({ waitUntil: "load" });
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await until(async () => (await afterKeys()).length === 2);
  assert.equal((await afterKeys()).length, 2, "opening Markspot on the reloaded page takes the captures");
  const pixels = await inExtension<Record<string, number>>(CDP_URL, `(async () => {
    const key = (await chrome.storage.local.getKeys()).find((k) => k.startsWith("after:${card.id}"));
    const png = (await chrome.storage.local.get(key))[key];
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    const count = { width: image.width, green: 0, magenta: 0, dark: 0, other: 0 };
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      count[r < 20 && g > 180 && b < 20 ? "green" : r > 180 && g < 90 && b > 180 ? "magenta" : r < 40 && g < 40 && b < 60 ? "dark" : "other"]++;
    }
    return count;
  })()`);
  assert.equal(pixels.magenta, 0, "the password is covered");
  assert.ok(pixels.dark! > 500, "by a dark rectangle");
  assert.ok(pixels.green! > 20 * pixels.other!, `the new page, without the pin on it: ${JSON.stringify(pixels)}`);
  const ratio = await page.evaluate(() => devicePixelRatio);
  assert.ok(Math.abs(pixels.width! - 300 * ratio) <= 2, "the element at its new size");

  await openCard(card.seq);
  assert.ok(await shown("compare"), "no slider after the reload");
  const clip = async () => attribute((await flat(dom)).find(cls("compare-after"))!, "style");
  assert.match(await clip(), /50%/);
  const slider = (await flat(dom)).find(cls("compare-slider"))!;
  assert.equal(attribute(slider, "aria-label"), "Comparer avant et après la correction");
  await dom.send("DOM.focus", { nodeId: slider.nodeId });
  await page.keyboard.press("End");
  assert.match(await clip(), /100%/, "the slider shows the image before");
  await page.keyboard.press("Home");
  assert.match(await clip(), /\s0(?:%|px)?\)/, "then the image after");
  // The reply form takes the place of the comparison, the files and the undo, then gives it back.
  const visible = async () => {
    const nodes = await flat(dom);
    return Promise.all(["compare", "changes", "card-undo"].map((name) => isVisible(dom, nodes.find(cls(name))!)));
  };
  assert.deepEqual(await visible(), [true, true, true]);
  await click(page, dom, button("Répondre"), "Répondre");
  await until(async () => (await texts()).includes("Renvoyer à Claude"));
  assert.deepEqual(await visible(), [false, false, false], "only the reply form shows");
  await click(page, dom, button("Annuler"), "Annuler");
  assert.deepEqual(await visible(), [true, true, true]);
  console.log("ok: before and after, once the page is reloaded");

  // The request goes to the session that made the fix, which listens.
  const waiting = call("markspot_wait_for_annotations", { after_seq: 9999, timeout_seconds: 30 });
  await until(async () => (await store.listeners(url)).length === 1);
  await click(page, dom, button("Annuler ce changement"), "Annuler ce changement");
  await until(async () => (await texts()).some((text) => text.startsWith("1 note envoyée à boutique-")));
  const sent = (await waiting).structuredContent as { dispatch_id?: string; annotations: { id: string; comment: string }[] };
  assert.ok(sent.dispatch_id);
  const [undo] = await open();
  assert.equal(undo!.annotation.undoes?.id, card.id);
  assert.deepEqual(sent.annotations.map((a) => a.id), [undo!.annotation.id]);
  assert.equal(sent.annotations[0]!.comment, `Annule le changement fait pour la note ${card.seq}.`);
  assert.ok((await texts()).includes(`Annulation demandée dans la note ${undo!.annotation.seq} : en attente de Claude`));
  assert.ok(!(await texts()).includes("Annuler ce changement"), "one request at a time");
  assert.equal((await flat(dom)).filter(cls("pin")).length, 2, "the request has no pin of its own");

  // A changed text would not change what Claude is told: the request cannot be edited.
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  assert.ok(await shown("menu-item"));
  assert.ok(!(await texts()).includes("Modifier"), "the request can be edited");
  await click(page, dom, cls("menu-toggle"), "menu toggle");

  // The file changed since: Claude is told to refuse, and the card says why without being opened again.
  await writeFile(join(cwd, "src/Carte.html"), "modifié à la main");
  const read = JSON.stringify((await call("markspot_get_annotation", { id: undo!.annotation.id })).content);
  assert.match(read, /Refused by Markspot.*src\/Carte\.html.*was modified since the fix/);
  const why = "Rien n'est annulé : src/Carte.html a été modifié depuis.";
  await call("markspot_resolve_annotation", { id: undo!.annotation.id, reply: why });
  await until(async () => (await texts()).includes(why));
  const end = await texts();
  assert.ok(end.includes(why) && end.includes("Changement non annulé"), end.join("|"));
  assert.ok(end.includes("Annuler ce changement"), "the person can ask again");
  // The request itself takes no reply: with another text, Claude would still be told to undo the same fix.
  assert.ok(end.includes("Répondre"), "the fix does");
  await click(page, dom, cls("menu-toggle"), "menu toggle");
  await click(page, dom, (n) => cls("menu-go")(n) && attribute(n, "aria-label").includes(String(undo!.annotation.seq)), "the request in the menu");
  await until(async () => (await texts()).includes(`Note ${undo!.annotation.seq}`));
  const request = await texts();
  assert.ok(request.includes(undo!.annotation.comment) && !(await shown("card-undo")), request.join("|"));
  assert.ok(!request.includes("Répondre"), "a request to undo can be answered");
  if (await shown("menu-item")) await click(page, dom, cls("menu-toggle"), "menu toggle");
  await openCard(card.seq);
  console.log("ok: the request to undo reaches the session, and its refusal shows in the card");

  // Reopened and fixed again from another window: the open card follows, it does not keep the first diff.
  const host = await openHostStore(await loadConfig());
  await host.reopen(card.id, (await host.get(card.id))!.resolution!.resolvedAt);
  // Seen on its own first: written together, the two changes would reach the card as one.
  await until(async () => !(await texts()).includes(`+${HOSTILE}\n`));
  assert.ok(!(await texts()).includes(`+${HOSTILE}\n`), "the reopened card keeps the diff");
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  await call("markspot_resolve_annotation", { id: card.id, reply: "Refait.", changes: [{ path: "src/longue.css", diff: "@@ -1 +1 @@\n-x\n+second essai" }] });
  await until(async () => (await texts()).includes("+second essai\n"));
  const again = await texts();
  assert.ok(again.includes("+second essai\n") && again.includes("Refait."), again.join("|"));
  assert.ok(!again.includes(`+${HOSTILE}\n`) && !again.includes(why), "nothing of the first fix is left");
  assert.equal((await flat(dom)).filter(cls("card")).length, 1);
  console.log("ok: the card follows a note fixed again");

  // Deleted, a note leaves no capture behind.
  await store.clear({ state: "all", urlPrefix: url });
  await until(async () => (await afterKeys()).length === 0);
  assert.deepEqual(await afterKeys(), []);
  console.log("resolved card test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await store.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await session.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(root, { recursive: true, force: true });
}

/**
 * The capture "before" over the page. The element changes its colors after the note, not its place: at 100 %, the
 * window must be pixel for pixel the one of the note, and at 0 % the page of now. The scale is an argument of Chrome:
 * with Emulation, the page says 2 but captureVisibleTab still gives one pixel per CSS px.
 */
async function comparedOnPage(ratio: number): Promise<void> {
  const html = `<!doctype html><title>Page</title><style>
    body { margin: 0; height: 3000px; background: #fff }
    div { position: absolute; background: repeating-linear-gradient(90deg, #06c 0 7px, #fc0 7px 11px); border: 1px solid #000 }
    div.new { background: repeating-linear-gradient(0deg, #0a4 0 5px, #fff 5px 13px) }
    #net { left: 33.4px; top: 320.3px; width: 301.6px; height: 90.2px }
    #haut { left: 500.7px; top: 900.6px; width: 260.3px; height: 400.7px }
    </style><div id="net"></div><div id="haut"></div><script>addEventListener("click", (e) => { if (e.target.localName === "div") document.title = "clicked"; })</script>`;
  const pages = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise<void>((done) => pages.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(pages.address() as AddressInfo).port}/`;
  const home = await mkdtemp(join(tmpdir(), "markspot-page-"));
  let own: Awaited<ReturnType<typeof ownChrome>> | undefined;
  try {
    own = await ownChrome(home, "extension", undefined, [`--force-device-scale-factor=${ratio}`]);
    const { agent, browser: chrome, cdp: control } = own;
    const opening = chrome.contexts()[0]!.waitForEvent("page", (p) => p.url().startsWith(address));
    await control.send("Target.createTarget", { url: address, ...WINDOW });
    const tab = await opening;
    await tab.waitForLoadState("load");
    await tab.bringToFront();
    assert.equal(await tab.evaluate(() => devicePixelRatio), ratio);
    // The page as it will be once fixed, before Markspot is on it.
    const whole = { x: 0, y: 0, width: 1200, height: 700 };
    await tab.evaluate(() => document.getElementById("net")!.classList.add("new"));
    const alone = await tab.screenshot({ clip: whole, scale: "device" });
    await tab.evaluate(() => document.getElementById("net")!.classList.remove("new"));
    await startAnnotating(control, tab);
    const tree = await chrome.contexts()[0]!.newCDPSession(tab);
    await tree.send("DOM.enable");

    const node = async (name: string) => (await flat(tree)).find(cls(name));
    const there = async (name: string) => { const n = await node(name); return n ? isVisible(tree, n) : false; };
    const says = async (text: string) => (await flat(tree)).some((n) => textOf(n).includes(text));
    const styleOf = async () => attribute((await node("page-before"))!, "style");
    const scroll = async (y: number) => { await tab.evaluate((top) => scrollTo(0, top), y); await tab.waitForTimeout(200); };
    const repaint = async (id: string, fixed: boolean) => { await tab.evaluate(([name, on]) => document.getElementById(name)!.classList.toggle("new", on), [id, fixed] as const); };
    /** The window around the element, 4 px more on each side: a capture one pixel off shows. */
    const around = async (id: string) => {
      const box = (await tab.locator(`#${id}`).boundingBox())!;
      const [x, y] = [Math.floor(box.x) - 4, Math.max(0, Math.floor(box.y) - 4)];
      return { x, y, width: Math.ceil(box.x + box.width) + 4 - x, height: Math.min(await tab.evaluate(() => innerHeight), Math.ceil(box.y + box.height) + 4) - y };
    };
    type Clip = Awaited<ReturnType<typeof around>>;
    const photo = (clip: Clip) => tab.screenshot({ clip, scale: "device" });
    /** The same without Markspot, hidden as #shoot does, or transparent as #shootAfter does. */
    const bare = async (clip: Clip, [name, off, on] = ["visibility", "hidden", "visible"]) => {
      const set = (value: string) => tab.evaluate(([key, to]) => (document.querySelector("markspot-overlay") as HTMLElement).style.setProperty(key!, to!, "important"), [name, value]);
      await set(off!);
      const image = await photo(clip);
      await set(on!);
      const slider = await node("page-compare") && (await flat(tree)).findLast(cls("compare-slider"));
      if (slider) await tree.send("DOM.focus", { nodeId: slider.nodeId }); // what is hidden loses the focus
      return image;
    };
    const noteOn = async (id: string, y: number) => {
      const box = (await tab.locator(`#${id}`).boundingBox())!;
      await tab.mouse.click(box.x + 40, y);
      await until(() => there("composer"));
      await assertTyping(tab, "the field takes the typing");
      await tab.keyboard.type(`Note sur ${id}`);
      await tab.keyboard.press("Enter");
      const find = async () => (await agent.list({ urlPrefix: address, state: "open" })).find((n) => n.annotation.comment === `Note sur ${id}`);
      await until(async () => Boolean(await find()));
      return (await find())!.annotation;
    };
    const by = { kind: "agent", id: "claude-code", name: "Claude" } as const;
    const fixNote = async (id: Parameters<typeof agent.resolve>[0], text: string) => {
      await agent.resolve(id, text, by);
      await until(async () => (await flat(tree)).some((n) => cls("pin")(n) && classes(n).includes("resolved")));
    };
    const openIt = async (seq: number) => {
      await click(tab, tree, pin(seq), `pin ${seq}`);
      await until(() => there("compare-page"));
      assert.ok(await there("compare-page"), "no button in the card");
    };
    const compare = async () => {
      await click(tab, tree, button("Compare on the page"), "Compare on the page");
      await until(() => there("page-compare"));
      assert.ok(await there("page-compare"), "the comparison does not open");
    };
    const same = (a: Buffer, b: Buffer, what: string) => assert.ok(a.equals(b), `${what} (scale ${ratio})`);
    const differ = (a: Buffer, b: Buffer, what: string) => assert.ok(!a.equals(b), `${what} (scale ${ratio})`);

    // Two notes: one whole, one cut by the top of the window.
    const net = await around("net");
    const before = await bare(net);
    const first = await noteOn("net", 340);
    await scroll(1000);
    const second = await noteOn("haut", 200);
    assert.ok(second.mark.rect.height < second.mark.rectInAnchor.height - 90, "the second element is cut");
    await scroll(0);
    await repaint("net", true);
    await fixNote(first.id, "Fait.");
    const now = await bare(net);
    differ(before, now, "the fix does not show");

    // Slider.
    await openIt(first.seq);
    await compare();
    assert.deepEqual([await there("card"), await there("pins"), await there("bar")], [false, false, false], "the card would cover the element");
    assert.match(await styleOf(), /inset\(0(?:px)? 50%/);
    await tab.keyboard.press("ArrowRight");
    assert.match(await styleOf(), /inset\(0(?:px)? 49%/, "the slider does not have the focus");
    await tab.keyboard.press("ArrowLeft");
    const half = Math.round((33.4 + 302 / 2));
    const left = { ...net, width: half - 6 - net.x };
    const right = { ...net, x: half + 8, width: net.x + net.width - half - 8 };
    const sides = await Promise.all([left, right].map((clip) => bare(clip)));
    same(await photo(right), sides[1]!, "the right half is not the page");
    differ(await photo(left), sides[0]!, "the left half is the page");
    await tab.keyboard.press("End");
    same(await photo(net), before, "the capture is not on its element");
    await tab.keyboard.press("Home");
    same(await photo(net), now, "at 0, something hides the page");

    // It follows the element.
    await tab.keyboard.press("End");
    await scroll(117);
    const scrolled = await around("net");
    const over = await photo(scrolled);
    await repaint("net", false);
    same(over, await bare(scrolled), "the capture does not follow its element");
    await repaint("net", true);
    differ(over, await bare(scrolled), "the capture is not there after the scroll");
    await scroll(0);

    // Transparency.
    await click(tab, tree, button("Transparency"), "Transparency");
    same(await photo(net), before, "opaque, the capture alone shows");
    await tab.keyboard.press("Home");
    same(await photo(net), now, "transparent, the page alone shows");
    for (let i = 0; i < 3; i++) await tab.keyboard.press("PageUp");
    const mixed = await photo(net);
    differ(mixed, before, "no transparency");
    differ(mixed, now, "nothing of the capture");
    assert.match(await styleOf(), /opacity: 0\.\d/);
    assert.doesNotMatch(await styleOf(), /inset/, "the slider still cuts the capture");
    await click(tab, tree, button("Slider"), "Slider");
    assert.doesNotMatch(await styleOf(), /opacity/, "the capture is still transparent");
    await tab.keyboard.press("End");

    // Out of every capture that Markspot takes, bar included.
    differ(await photo(whole), alone, "nothing to hide");
    same(await bare(whole), alone, "the comparison shows in the capture of a note");
    same(await bare(whole, ["opacity", "0", "1"]), alone, "the comparison shows in the capture after the fix");

    // The page gets no click and no new note starts. Escape, then "Close", give the card and the mode back.
    await tab.mouse.click(net.x + 50, net.y + 50);
    assert.equal(await tab.title(), "Page", "the click reached the page");
    assert.equal(await there("composer"), false);
    const focused = () => tree.send("Runtime.evaluate", { expression: "document.activeElement?.localName", returnByValue: true }).then((r) => r.result.value as string);
    for (const leave of [() => tab.keyboard.press("Escape"), () => click(tab, tree, button("Close"), "Close")]) {
      if (!(await there("page-compare"))) await compare();
      const at = attribute((await node("card"))!, "style");
      await leave();
      await until(() => there("card"));
      assert.deepEqual([await there("card"), await there("pins"), await there("bar")], [true, true, true], "the card and the mode are not back");
      assert.equal((await node("page-before")) ?? (await node("page-compare")), undefined, "the comparison stays");
      await tab.waitForTimeout(200);
      assert.equal(attribute((await node("card"))!, "style"), at, "the card moved");
      assert.equal(await focused(), "markspot-overlay");
    }
    await tab.keyboard.press("Enter"); // the focus is back on the button
    await until(() => there("page-compare"));
    assert.ok(await there("page-compare"), "the focus is not back on the button");

    // The window is narrower: the capture may no longer line up, and the bar says it.
    assert.equal(await says("may not line up"), false);
    const { windowId, bounds } = await tree.send("Browser.getWindowForTarget");
    await tree.send("Browser.setWindowBounds", { windowId, bounds: { width: bounds.width! - 200 } });
    await until(() => says("may not line up"));
    assert.ok(await says("may not line up"), "no warning");
    await tree.send("Browser.setWindowBounds", { windowId, bounds: { width: bounds.width! } });
    await until(async () => !(await says("may not line up")));
    assert.equal(await says("may not line up"), false, "the warning stays");

    // Another density at the same width, as on another screen: twice, since the bar must keep watching.
    const width = await tab.evaluate(() => innerWidth);
    await tab.evaluate(() => addEventListener("resize", (e) => e.stopImmediatePropagation(), true)); // a real change of screen may send none
    for (let i = 0; i < 2; i++) {
      await tree.send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 3, mobile: false });
      await until(() => says("may not line up"));
      assert.deepEqual(await tab.evaluate(() => [innerWidth, devicePixelRatio]), [width, 3]);
      assert.ok(await says("may not line up"), "no warning for another density");
      await tree.send("Emulation.clearDeviceMetricsOverride");
      await until(async () => !(await says("may not line up")));
      assert.deepEqual(await tab.evaluate(() => [innerWidth, devicePixelRatio]), [width, ratio]);
      assert.equal(await says("may not line up"), false, "the warning for another density stays");
    }

    // The element goes away during the comparison, then before the click, then before the card opens.
    const display = (value: string) => tab.evaluate((to) => { document.getElementById("net")!.style.display = to; }, value);
    await display("none");
    await scroll(10);
    assert.ok(await says("no longer on the page"), "the bar does not say it");
    assert.equal(await there("page-before"), false, "the capture covers something else");
    await scroll(0);
    const off = async () => attribute((await flat(tree)).find((n) => button("Compare on the page")(n, textOf(n)))!, "disabled") === "" && (await says("no longer on the page"));
    await tab.keyboard.press("Escape");
    assert.ok(await off(), "back in the card, the button is on");
    await click(tab, tree, button("Close"), "Close");
    await openIt(first.seq);
    assert.ok(await off(), "the button is on without its element");
    await click(tab, tree, button("Close"), "Close");
    await display("");
    await openIt(first.seq);
    assert.equal(await says("no longer on the page"), false);
    await display("none");
    await click(tab, tree, button("Compare on the page"), "Compare on the page");
    assert.ok((await off()) && !(await there("page-compare")), "the click does not look at the page again");
    await click(tab, tree, button("Close"), "Close");
    await tab.evaluate(() => document.getElementById("net")!.remove());
    await openIt(first.seq);
    assert.ok(await off(), "the button is on without its element");
    await click(tab, tree, button("Close"), "Close");

    // Cut by the window when the note was taken: the capture goes on the part it shows.
    await agent.clear({ state: "resolved", urlPrefix: address });
    await until(async () => (await flat(tree)).filter(cls("pin")).length === 1);
    await scroll(1000);
    const old = await bare(whole);
    await repaint("haut", true);
    await fixNote(second.id, "Fait.");
    await scroll(880); // its top and its pin are in the window
    await openIt(second.seq);
    await compare();
    await scroll(1000);
    await tab.keyboard.press("End");
    const haut = { x: 480, y: 120, width: 300, height: 200 }; // under the bar
    differ(await bare(haut), await photo(haut), "nothing on the cut element");
    const cut = await photo(haut);
    await repaint("haut", false);
    same(cut, await bare(haut), "the capture of a cut element is not on its part");
    same(old, await bare(whole), "the page is not as in the note");
    await repaint("haut", true);
    await scroll(880);
    await tab.keyboard.press("Escape");

    // After a reply, "Before" is the capture of the reply, taken elsewhere in the window.
    await click(tab, tree, button("Reply"), "Reply");
    await until(() => says("Send back to Claude"));
    await assertTyping(tab, "the field takes the typing");
    await tab.keyboard.type("Encore");
    await tab.keyboard.press("Enter");
    await until(async () => (await agent.list({ urlPrefix: address, state: "open" })).length === 1);
    const thread = (await agent.list({ urlPrefix: address, state: "open" }))[0]!;
    assert.ok(thread.turns?.at(-1)?.captures?.zone, "the reply has no capture");
    await repaint("haut", false);
    await fixNote(second.id, "Refait.");
    await openIt(second.seq);
    await compare();
    await tab.keyboard.press("End");
    const replied = await photo(haut);
    differ(replied, await bare(haut), "nothing of the reply's capture");
    await repaint("haut", true);
    same(replied, await bare(haut), "the reply's capture is not on its element");

    // Reopened elsewhere meanwhile: the card that comes back is the one of an open note.
    const host = await openHostStore({ dataDir: own.dataDir, scope: LOCAL_SCOPE, dispatchKey: own.dispatchKey });
    await host.reopen(second.id, (await host.get(second.id))!.resolution!.resolvedAt);
    await until(async () => !(await flat(tree)).some((n) => cls("pin")(n) && classes(n).includes("resolved")));
    assert.ok(await there("page-compare"), "the comparison closes by itself");
    await tab.keyboard.press("Escape");
    await until(() => says("Mark resolved"));
    assert.ok((await says("Mark resolved")) && !(await says("Compare on the page")), "the card is not up to date");

    // A note without the size of its window, as an agent prepares it: no scale, so no comparison.
    const { viewport: _, seq: __, schemaVersion: ___, ...rest } = second;
    const agentNote = await agent.create({ ...rest, id: ulid() as typeof second.id }, { zone: (await agent.capture(second.id, "zone"))!, context: (await agent.capture(second.id, "context"))! });
    await fixNote(agentNote.annotation.id, "Fait.");
    await click(tab, tree, button("Close"), "Close");
    await tab.evaluate(() => scrollTo(0, 880));
    await click(tab, tree, (n, text) => cls("pin")(n) && classes(n).includes("resolved") && text !== String(second.seq), "the pin of the agent's note");
    await until(() => there("compare-page"));
    assert.ok(await says("does not say the size of its window"), "no reason in the card");
    await click(tab, tree, button("Compare on the page"), "Compare on the page");
    assert.equal(await there("page-compare"), false);

    // The note goes away: the comparison goes with it.
    await agent.clear({ state: "resolved", urlPrefix: address });
    await until(async () => (await flat(tree)).filter(cls("pin")).length === 1);
    await fixNote(second.id, "Encore refait.");
    await openIt(second.seq);
    await compare();
    await agent.clear({ state: "all", urlPrefix: address });
    await until(async () => !(await node("page-compare")));
    assert.deepEqual([await node("page-before"), await node("page-compare"), await node("card")], [undefined, undefined, undefined]);
    assert.ok(await there("bar"), "the mode is not back");
    console.log(`ok: compared on the page, scale ${ratio}`);
  } finally {
    await own?.browser.close().catch(() => undefined);
    own?.chrome.kill();
    pages.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

// Each one closes its Chrome, even when the other fails.
for (const end of await Promise.allSettled([1, 2].map(comparedOnPage))) if (end.status === "rejected") throw end.reason;
console.log("comparison on the page passed");
