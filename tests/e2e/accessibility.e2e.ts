// Test on the dedicated Chrome: the role, the name, the states and the contrast that the extension works
// out for the marked element, and what must never be in the note: secrets, and what is typed in a field.
// Run: npm run build && npm run e2e accessibility

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { ACCESSIBILITY_BUDGET, describeAccessibility, type Accessibility, type Contrast, type NameSource, type Role } from "../../src/core/accessibility.ts";
import type { ElementAnchor } from "../../src/core/model.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { until } from "./ui.ts";

const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const TYPED = "0612345678";
const html = (await readFile(join(import.meta.dirname, "../fixtures/accessibility.html"), "utf8"))
  .replaceAll("{{TOKEN}}", TOKEN)
  .replace("{{START}}", TOKEN.slice(0, 12))
  .replace("{{END}}", TOKEN.slice(12));
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const config = await loadConfig();
const store = await openAgentStore(config);

await loadExtension(cdp, CDP_URL);
const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
await cdp.send("Target.createTarget", { url, ...WINDOW });
const page = await opened;
await page.waitForLoadState("load");
await page.bringToFront();
await page.locator("#phone").fill(TYPED);
await startAnnotating(cdp, page);

/** Marks the element like a person and reads the saved note. */
async function mark(id: string): Promise<ElementAnchor> {
  await page.locator(`#${id}`).scrollIntoViewIfNeeded();
  const box = (await page.locator(`#${id}`).boundingBox())!;
  // The right end: away from the text and the icons, which can be elements of their own.
  await page.mouse.click(box.x + box.width - 8, box.y + box.height - 3);
  await page.waitForTimeout(900);
  await page.keyboard.type(`note ${id}`);
  await page.keyboard.press("Enter");
  let found: ElementAnchor | undefined;
  await until(async () => Boolean((found = (await store.list({ urlPrefix: url })).find((t) => t.annotation.comment === `note ${id}`)?.annotation.mark.anchor)));
  assert.ok(found, `the note on #${id} was not saved`);
  await page.waitForTimeout(300);
  return found;
}

try {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const fields = new Map<string, Accessibility>();
  for (const id of ["icon", "pale", "inherited", "faded", "oklch", "large", "clipped", "gradient", "translucent", "filtered", "before", "outside", "below", "through", "secret", "split", "wrapping", "pointed", "named", "send", "more", "open"]) {
    const { selector, accessibility } = await mark(id);
    assert.equal(selector, `#${id}`);
    assert.ok(accessibility, `#${id} has no accessibility`);
    fields.set(id, accessibility);
    const added = Buffer.byteLength(JSON.stringify({ mark: { anchor: { selector, accessibility } } }, null, 2)) - Buffer.byteLength(JSON.stringify({ mark: { anchor: { selector } } }, null, 2));
    assert.ok(added <= ACCESSIBILITY_BUDGET, `#${id}: ${added} bytes`);
  }
  const of = (id: string) => fields.get(id)!;

  // The two cases of the issue.
  assert.deepEqual(describeAccessibility(of("icon")), [
    "role: button (implicit), name: none",
    "contrast: not calculated, it has no text of its own",
    'inside: navigation "Principal" > list > listitem',
    "contains: graphics-document",
  ]);
  assert.deepEqual(describeAccessibility(of("pale")), ["role: paragraph (implicit), name: none (this role takes none)", "contrast: 2.35:1 (#9aabbc on #ffffff), AA asks for 4.5:1, fails"]);
  console.log("ok: a button without a name, and a text with a low contrast");

  const contrasts: Record<string, Contrast> = {
    inherited: { text: "#ffffff", background: "#000000", ratio: 21, required: 4.5 },
    faded: { text: "#ffffff", background: "#808080", ratio: 3.94, required: 4.5 },
    large: { text: "#9aabbc", background: "#ffffff", ratio: 2.35, required: 3 },
    clipped: { text: "#ffffff", background: "#000000", ratio: 21, required: 4.5 },
    more: { text: "#000000", background: "#ffffff", ratio: 21, required: 4.5 },
    gradient: { reason: "image" },
    translucent: { reason: "translucent" },
    filtered: { reason: "effect" },
    before: { reason: "pseudo" },
    outside: { reason: "outside" },
    below: { reason: "overlap" },
    through: { reason: "overlap" },
  };
  for (const [id, contrast] of Object.entries(contrasts)) assert.deepEqual(of(id).contrast, contrast, id);
  const oklch = of("oklch").contrast;
  assert.ok(oklch && "ratio" in oklch && oklch.ratio > 6.5 && oklch.ratio < 7.5, JSON.stringify(oklch));
  console.log("ok: inherited background, opacity, oklch, and no number when it is not sure");

  const names: Record<string, [Role | null, string | null, NameSource | null]> = {
    secret: ["link", "Key [masqué]", "aria-label"],
    split: ["heading", "Token [masqué]", "text"],
    named: ["button", "Pay for", "aria-labelledby"],
    send: ["button", null, "browser"],
    more: [null, "More", "text"],
    open: ["button", "Menu of the site", "text"],
  };
  for (const [id, expected] of Object.entries(names)) assert.deepEqual([of(id).role, of(id).name, of(id).nameFrom], expected, id);
  assert.deepEqual(of("secret").ancestors, [{ role: "navigation", name: "Copy [masqué]" }]);
  assert.deepEqual(of("wrapping").children, [{ role: "textbox", name: "Phone" }], "the label, without the value");
  assert.deepEqual(of("pointed").ancestors, [{ role: "group", name: null }], "a name made of a value is not kept");
  assert.deepEqual([of("more").states, of("open").states], [["expanded"], ["collapsed"]]);

  // In the whole file of each note, not only in this field.
  const files = await readdir(config.dataDir, { recursive: true });
  const notes = await Promise.all(files.filter((file) => file.endsWith("annotation.json")).map((file) => readFile(join(config.dataDir, file), "utf8")));
  assert.equal(notes.length, fields.size);
  for (const note of notes) for (const hidden of [TOKEN, TOKEN.slice(0, 12), TOKEN.slice(12), TYPED]) assert.ok(!note.includes(hidden), `${hidden} in ${note}`);
  assert.deepEqual(errors, [], "an error in the page");
  console.log("ok: names and states, without a secret nor what was typed");
} finally {
  await store.clear({ state: "all", urlPrefix: url });
  await page.close();
  await browser.close();
  server.close();
}
