// A local program from before steps and priorities keeps a note without them: the page says so. In its own
// Chrome, with a stand-in for that program (tests/fixtures/old-host.ts).
// Run: npm run build && node tests/e2e/old-host.e2e.ts

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serveFixtures } from "../fixtures/serve.ts";
import { startAnnotating, WINDOW } from "./extension.ts";
import { ownChrome } from "./own-chrome.ts";
import { assertTyping, button, classes, click, flat, isVisible, textOf, until } from "./ui.ts";

const root = await mkdtemp(join(tmpdir(), "markspot-old-host-"));
const { url, server } = await serveFixtures();
let own: Awaited<ReturnType<typeof ownChrome>> | undefined;
try {
  own = await ownChrome(root, "extension", resolve("tests/fixtures/old-host.ts"));
  const { browser, cdp, agent } = own;
  const context = browser.contexts()[0]!;
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  const page = await opened;
  page.setDefaultTimeout(10_000);
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");

  const texts = async () => (await flat(dom)).map(textOf);
  const warnings = async () => (await texts()).filter((text) => text.includes("was saved without"));
  // The first Alt+C waits for the program, slow to start behind its stand-in: a click before the mode is on goes to the page.
  const covered = () => page.evaluate(() => document.elementFromPoint(100, 300)?.tagName === "MARKSPOT-OVERLAY");
  await until(covered);
  assert.ok(await covered(), "annotation mode is on");
  const find = async (comment: string) => (await agent.list({ urlPrefix: url })).find((t) => t.annotation.comment === comment);
  async function write(comment: string, priority?: string): Promise<number> {
    const box = (await page.locator("h1").boundingBox())!;
    await page.mouse.click(box.x + 10, box.y + box.height / 2);
    await assertTyping(page, `field ready for: ${comment}`);
    await page.keyboard.type(comment);
    if (priority) {
      const nodes = await flat(dom);
      // The menu has spans with the same text: the box's one has a list beside it.
      const labels = nodes.filter((n) => n.nodeName === "SPAN" && textOf(n) === "Priority").map((n) => n.parentId);
      await dom.send("DOM.focus", { nodeId: nodes.find((n) => n.nodeName === "SELECT" && labels.includes(n.parentId))!.nodeId });
      await page.keyboard.type(priority);
    }
    await page.keyboard.press("Enter");
    await until(async () => Boolean(await find(comment)));
    const note = await find(comment);
    assert.ok(note, `note saved: ${comment}`);
    assert.equal(note.annotation.steps, undefined, "this program keeps no steps");
    await page.waitForTimeout(500);
    return note.annotation.seq;
  }
  async function record(): Promise<void> {
    // A warning opens the menu, and stays in it.
    const item = (await flat(dom)).find((n) => button("Record the steps")(n, textOf(n)));
    if (!item || !(await isVisible(dom, item))) await click(page, dom, (n) => classes(n).includes("menu-toggle"), "the notes menu");
    await click(page, dom, button("Record the steps"), "Record the steps");
    await page.click("h2");
    await click(page, dom, button("Stop"), "Stop");
    await until(async () => (await texts()).includes("2 steps recorded. Now mark what is wrong."));
  }

  await write("Plain note");
  assert.deepEqual(await warnings(), [], "nothing is lost: no warning");

  await record();
  const seq = await write("Note with steps");
  const lost = `Note ${seq} was saved without its steps: the local program does not know them. Update markspot, then record them again.`;
  await until(async () => (await warnings()).length > 0);
  assert.deepEqual(await warnings(), [lost]);
  console.log("ok: steps dropped by an older local program are announced");

  await record();
  const both = await write("Note with steps and priority", "Bl");
  const expected = `Note ${both} was saved without its priority: the local program does not know priorities. Update markspot, then set it again. Note ${both} was saved without its steps: the local program does not know them. Update markspot, then record them again.`;
  await until(async () => (await warnings()).includes(expected));
  assert.deepEqual(await warnings(), [expected]);
  console.log("ok: a lost priority and lost steps are announced together");
} finally {
  await own?.browser.close().catch(() => undefined);
  own?.chrome.kill();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
