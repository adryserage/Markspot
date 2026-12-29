// End-to-end test of annotating, on the dedicated Chrome (CDP 127.0.0.1:9223).
// Run: node tests/e2e/annotate.e2e.ts   (after npm run build)
// Opens the test page in a new window, turns the mode on through the extension's action
// (same effect as Alt+C, with activeTab), marks the button, writes a note, then checks the storage.

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const FIXTURE_TITLE = "Page d'essai Markspot";
const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");

const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0];
assert.ok(context, "no browser context");

/** Drafts, queued notes and resolutions kept by the browser: the profile may hold older ones. */
async function keptInBrowser(): Promise<string[]> {
  const direct = await connectCdp(CDP_URL);
  try {
    return (await evaluateInExtension(direct, EXTENSION_ID, `chrome.storage.local.getKeys().then((k) => k.filter((x) => /^(draft|ann|res):/.test(x)))`)) as string[];
  } finally {
    direct.close();
  }
}

let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;
try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const keptBefore = await keptInBrowser();
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();

  const targetId = await startAnnotating(cdp, page);

  const button = page.locator("#acheter");
  const box = await button.boundingBox();
  assert.ok(box, "fixture button not visible");
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.waitForTimeout(150);
  await mkdir(ARTIFACTS, { recursive: true });
  await page.screenshot({ path: join(ARTIFACTS, "1-survol.png") });

  // The highlight follows the element and goes away in an empty part of the page and outside the page.
  const dom = await context.newCDPSession(page);
  const highlighted = async (): Promise<boolean> => {
    type DomNode = { attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
    const { root } = (await dom.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: DomNode };
    const find = (node: DomNode): DomNode | undefined => {
      const at = node.attributes?.indexOf("class") ?? -1;
      if (at >= 0 && node.attributes?.[at + 1] === "highlight") return node;
      for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
        const found = find(child);
        if (found) return found;
      }
      return undefined;
    };
    const node = find(root);
    assert.ok(node, "no highlight element in the overlay");
    return !node.attributes?.includes("hidden");
  };
  const main = await page.locator("main").boundingBox();
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(main);
  for (const [where, x, y] of [
    ["the padding of <main>", main.x + 10, main.y + 60],
    ["the empty body", size.width - 40, main.y + main.height / 2],
  ] as const) {
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    assert.equal(await highlighted(), true, "the hovered button is highlighted");
    await page.mouse.move(x, y);
    assert.equal(await highlighted(), false, `the highlight stayed over ${where}`);
    await page.screenshot({ path: join(ARTIFACTS, "1b-vide.png") });
  }
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await dom.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -10, y: -10 });
  await page.waitForTimeout(150);
  assert.equal(await highlighted(), false, "the highlight stayed after the pointer left the page");
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await dom.detach();
  console.log("ok: the highlight disappears over an empty part of the page");

  await page.mouse.down();
  await page.mouse.up();
  await assertTyping(page, "the field takes the typing");
  await page.screenshot({ path: join(ARTIFACTS, "2-boite.png") });

  await page.keyboard.type("Le bouton déborde de sa carte sur cette largeur.");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(ARTIFACTS, "3-pastille.png") });

  // The pin is at the button's top left corner: a click opens the note.
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(ARTIFACTS, "4-note.png") });
  await page.keyboard.press("Escape");

  // A 2nd note on an element with no class or id: short selector, no path from html.
  const second = await page.getByText("52 projets").boundingBox();
  assert.ok(second, "fixture list item not visible");
  await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId });
  await page.waitForTimeout(500);
  await page.mouse.click(second.x + 5, second.y + second.height / 2);
  await assertTyping(page, "the field takes the pasted text");
  // Pasted, over 1 MB: Chrome refuses such a message from the local program in one piece.
  const long = `Deuxième élément de la liste. ${"Un très long texte. ".repeat(60_000)}Fin.`;
  await page.keyboard.insertText(long);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(3000);

  // Escape during the capture of a 3rd note: no draft may remain.
  await page.mouse.click(second.x + 5, second.y + second.height / 2 + 30);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);

  // After Escape, nothing of Markspot covers the page any more: the button's corner returns the button.
  const atPin = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.localName, [box.x + 2, box.y + 2]);
  assert.equal(atPin, "button", "a pin is still covering the page after Escape");
  const direct = await connectCdp(CDP_URL);
  try {
    // The notes go to the native host: they are read from its files, as Claude will do.
    const agentStore = await openAgentStore(await loadConfig());
    const stored = (await agentStore.list({ urlPrefix: url })).map((t) => t.annotation);
    const note = stored.find((n) => n.comment.startsWith("Le bouton"));
    assert.ok(note, "no annotation written by the native host for the fixture page");
    const listNote = stored.find((n) => n.comment.startsWith("Deuxième"));
    assert.ok(listNote, "the list item note was not saved");
    assert.ok(listNote.comment === long, `${listNote.comment.length} characters kept out of ${long.length}`);
    assert.doesNotMatch(listNote.mark.anchor.selector, /^html/, "selector fell back to the full path");
    assert.match(listNote.mark.anchor.selector, /li:nth-of-type\(2\)$/);
    assert.equal(stored.length, 2, "Escape during capture must not save a note");
    const leftovers = (await keptInBrowser()).filter((key) => !keptBefore.includes(key));
    assert.deepEqual(leftovers, [], "a draft or a queued note was left in the browser");
    assert.equal(note.comment, "Le bouton déborde de sa carte sur cette largeur.");
    assert.equal(note.mark.anchor.selector, "#acheter");
    assert.equal(note.mark.anchor.text, "Acheter");
    assert.equal(note.mark.anchor.styles.width, "340px");
    assert.deepEqual(note.mark.anchor.sourceHint, {
      framework: "vue",
      component: "OffreBase",
      file: "/src/components/OffreBase.vue",
      line: null,
      column: null,
    }, "the source hint is read in the page and cleaned");
    assert.ok((await agentStore.capture(note.id, "zone"))?.length, "zone capture missing on disk");
    console.log(`ok: note ${note.seq} written by the host, selector ${note.mark.anchor.selector}`);

    // A tab taken over by an attacker talks to the worker under its page's name: it neither sees nor
    // changes another site's notes. localhost and 127.0.0.1 are two origins.
    const other = await context.newPage();
    try {
      await other.goto(url.replace("127.0.0.1", "localhost"));
      const { targetInfos: tabs } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as { targetInfos: { targetId: string; url: string }[] };
      const otherTab = tabs.find((t) => t.url === other.url());
      assert.ok(otherTab, "no tab target for the other site");
      const session = await context.newCDPSession(other);
      let world: number | undefined;
      session.on("Runtime.executionContextCreated", ({ context: c }) => {
        if (c.origin === `chrome-extension://${EXTENSION_ID}`) world = c.id;
      });
      await session.send("Runtime.enable");
      await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId: otherTab.targetId });
      for (let i = 0; i < 20 && world === undefined; i++) await other.waitForTimeout(100);
      assert.ok(world !== undefined, "no Markspot content script on the other site");
      const forge = async (request: object) => {
        const { result } = await session.send("Runtime.evaluate", {
          expression: `chrome.runtime.sendMessage(${JSON.stringify(request)})`,
          contextId: world!,
          awaitPromise: true,
          returnByValue: true,
        });
        return result.value as { ok: boolean };
      };
      assert.equal((await forge({ type: "list", url: other.url() })).ok, true, "a page must list its own notes");
      for (const request of [
        { type: "list", url },
        { type: "thumbnail", id: note.id },
        { type: "edit", id: note.id, comment: "forgé" },
        { type: "resolve", id: note.id, reply: "forgé" },
        { type: "reopen", id: note.id },
        { type: "reply", id: note.id, turnId: "01JD8000000000000000000001", draftId: null, resolvedAt: "2026-11-12T08:15:00.000Z", text: "forgé" },
      ]) assert.equal((await forge(request)).ok, false, `${request.type} on a note of another site must be refused`);
      const kept = await agentStore.get(note.id);
      assert.equal(kept?.annotation.comment, note.comment);
      assert.equal(kept?.resolution, null);
      assert.deepEqual(kept?.turns, []);
      // Once behind another tab, it does not capture what the other one shows.
      await page.bringToFront();
      const viewport = { width: 100, height: 100, devicePixelRatio: 1, scrollX: 0, scrollY: 0 };
      const rect = { x: 0, y: 0, width: 50, height: 50 };
      assert.equal((await forge({ type: "capture", zone: rect, pageZone: rect, viewport })).ok, false, "a background tab must not capture");
      console.log("ok: a page cannot reach the notes or the image of another site");
    } finally {
      await other.close();
      await page.bringToFront();
    }

    // The export page opens and counts the notes; downloads refused during the test. A note with its comment
    // alone is not a conversation: the folder already holds all of it. (With an answer: see thread.e2e.ts.)
    await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
    try {
      const exportPage = await context.newPage();
      await exportPage.goto(`chrome-extension://${EXTENSION_ID}/dist/export.html`);
      // The waiting text is first the one in the HTML (English), then the one in the chosen language.
      await exportPage.waitForFunction(() => !/^(Lecture|Reading)/.test(document.getElementById("status")?.textContent ?? ""));
      const status = await exportPage.locator("#status").textContent();
      assert.match(status ?? "", /déjà dans le dossier Markspot/);
      await exportPage.screenshot({ path: join(ARTIFACTS, "6-export.png") });
      await exportPage.close();
      await page.bringToFront();
      console.log(`ok: export page says "${status}"`);
    } finally {
      await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
    }

    // Claude resolves the note: the pin turns to "resolved" and the card shows the reply.
    await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId });
    await page.waitForTimeout(500);
    const outcome = await agentStore.resolve(note.id, "Largeur du bouton ramenée à 100 % de la carte.", {
      kind: "agent",
      id: "claude-code",
      name: "Claude",
    });
    assert.equal(outcome.kind, "resolved");
    await page.waitForTimeout(1500);
    const resolvedInWorker = (await evaluateInExtension(
      direct,
      EXTENSION_ID,
      `globalThis.markspot.threads().filter((t) => t.annotation.id === ${JSON.stringify(note.id)} && t.resolution).length`,
    )) as number;
    assert.equal(resolvedInWorker, 1, "the extension did not receive the resolution");
    await page.mouse.click(box.x, box.y);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(ARTIFACTS, "5-resolved.png") });
    await page.keyboard.press("Escape");
    console.log("ok: resolution pushed to the page");

  } finally {
    direct.close();
  }
} finally {
  // Removes all the test page's notes, from the host's files and from the browser's queue
  // (recognized by their title), even after a failure. The previous language comes back first.
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await (await openAgentStore(await loadConfig())).clear({ state: "all", urlPrefix: url });
  const cleanup = await connectCdp(CDP_URL);
  try {
    await evaluateInExtension(
      cleanup,
      EXTENSION_ID,
      `chrome.storage.local.get(null).then((all) => chrome.storage.local.remove(
        Object.entries(all)
          .filter(([k, a]) => k.startsWith("ann:") && a.page.title === ${JSON.stringify(FIXTURE_TITLE)})
          .flatMap(([, a]) => ["ann:" + a.id, "png:" + a.id + ":zone", "png:" + a.id + ":context"])))`,
    );
  } finally {
    cleanup.close();
  }
  await page?.close();
  await browser.close();
  server.close();
}
