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
import { assertTyping, until } from "./ui.ts";

const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const TYPED = "0612345678";
/** No known shape: only the word before says that it is a secret. */
const NAMED = "hunter2zebra";
const html = (await readFile(join(import.meta.dirname, "../fixtures/accessibility.html"), "utf8"))
  .replaceAll("{{TOKEN}}", TOKEN)
  .replaceAll("{{NAMED}}", NAMED)
  .replaceAll("{{START}}", TOKEN.slice(0, 12))
  .replaceAll("{{END}}", TOKEN.slice(12));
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
await page.locator("#rich").fill(`Rich ${TYPED}`);
await page.locator("#author").fill(TYPED);
// One huge text, that ends its reading in the middle of a secret, and as many references as an attribute can hold.
await page.evaluate((token) => {
  const long = document.getElementById("long")!;
  long.textContent = `${" ".repeat(9_980)}${token} ${"a ".repeat(2_000_000)}`;
  const button = document.createElement("button");
  button.id = "referring";
  button.className = "box";
  button.setAttribute("aria-labelledby", "long ".repeat(200_000));
  long.before(button);
}, TOKEN);
await startAnnotating(cdp, page);

/** Marks the element like a person and reads the saved note. */
async function mark(id: string, target = `#${id}`): Promise<ElementAnchor> {
  await page.locator(target).scrollIntoViewIfNeeded();
  const box = (await page.locator(target).boundingBox())!;
  // The right end: away from the text and the icons, which can be elements of their own.
  await page.mouse.click(box.x + box.width - 8, box.y + box.height - 3);
  await assertTyping(page, `the field of #${id}`);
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
  const texts = new Map<string, string>();
  for (const id of ["icon", "pale", "inherited", "faded", "oklch", "large", "clipped", "gradient", "translucent", "filtered", "before", "outside", "below", "through", "secret", "split", "wrapping", "pointed", "named", "send", "more", "open", "halves", "half", "parted", "filled", "boxless", "quiet", "edged", "shaded", "nested", "chosen", "combo", "rich", "around", "ghost", "revived", "meters", "unnamed", "signup", "long", "referring"]) {
    const { selector, accessibility, text } = await mark(id);
    texts.set(id, text);
    assert.equal(selector, `#${id}`);
    assert.ok(accessibility, `#${id} has no accessibility`);
    fields.set(id, accessibility);
    const added = Buffer.byteLength(JSON.stringify({ mark: { anchor: { selector, accessibility } } }, null, 2)) - Buffer.byteLength(JSON.stringify({ mark: { anchor: { selector } } }, null, 2));
    assert.ok(added <= ACCESSIBILITY_BUDGET, `#${id}: ${added} bytes`);
  }
  const of = (id: string) => fields.get(id)!;

  // Without an id, the selector could be made of the aria-label.
  const labelled = await mark("labelled", "button[aria-label^=Password]");
  assert.ok(labelled.accessibility, "the button without an id has no accessibility");
  fields.set("labelled", labelled.accessibility);
  assert.ok(!labelled.selector.includes("aria-label"), labelled.selector);
  assert.equal(await page.locator(labelled.selector).getAttribute("aria-label"), `Password: ${NAMED}`, "the selector still finds the button");
  // A tab, a line break: CSS.escape writes them as a code, that hid the secret from the check.
  for (const [id, start] of [["tabbed", "Token"], ["broken", "Secret"]] as const) {
    const { selector, accessibility } = await mark(id, `button[aria-label^="${start}"]`);
    assert.ok(accessibility, `${id} has no accessibility`);
    fields.set(id, accessibility);
    assert.ok(!selector.includes("aria-label"), selector);
    assert.equal(await page.locator(selector).count(), 1, selector);
  }
  assert.deepEqual([of("labelled").name, labelled.attributes["aria-label"]], ["Password: [masqué]", "Password: [masqué]"]);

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
    edged: { reason: "pseudo" },
    shaded: { reason: "pseudo" },
    nested: { reason: "overlap" },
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
    halves: ["heading", "Token [masqué]", "text"],
    half: ["link", "[masqué]", "text"],
    chosen: ["button", null, "aria-labelledby"],
    combo: ["combobox", null, null],
    ghost: ["button", null, null],
    revived: ["button", "Yes", "text"],
    long: ["heading", "…", "text"],
    referring: ["button", "…", "aria-labelledby"],
  };
  for (const [id, expected] of Object.entries(names)) assert.deepEqual([of(id).role, of(id).name, of(id).nameFrom], expected, id);
  assert.deepEqual(of("secret").ancestors, [{ role: "navigation", name: "Copy [masqué]" }]);
  assert.deepEqual(of("wrapping").children, [{ role: "textbox", name: "Phone" }], "the label, without the value");
  assert.deepEqual(of("pointed").ancestors, [{ role: "group", name: null }], "a name made of a value is not kept");
  assert.deepEqual([of("more").states, of("open").states], [["expanded"], ["collapsed"]]);

  assert.deepEqual(of("halves").children, [{ role: "link", name: "[masqué]" }, { role: "link", name: "[masqué]" }], "no half of the token");
  const masked = [{ role: "link", name: "[masqué]" }, { role: "link", name: "[masqué]" }];
  assert.deepEqual(of("parted").children, masked, "what is typed between the two halves does not hide the token");
  assert.deepEqual(of("filled").children.filter(({ role }) => role === "link"), masked, "nor does a field with a block of its own");
  assert.deepEqual(of("boxless").children, masked, "a half without a box of its own is a half all the same");
  assert.deepEqual([of("parted").name, of("boxless").name], ["Token [masqué]", "Token [masqué]"]);
  assert.deepEqual(of("quiet").children, [{ role: "textbox", name: "Mobile" }]);
  assert.deepEqual(of("chosen").ancestors, [{ role: "group", name: null }], "a part of an option is a choice");
  assert.deepEqual(of("meters").children, [{ role: "meter", name: "Disk" }, { role: "progressbar", name: "Copy" }]);
  assert.deepEqual(of("unnamed").ancestors, []);
  assert.deepEqual(of("signup").ancestors, [{ role: "form", name: "Sign up" }]);
  assert.deepEqual(["split", "half", "rich", "around", "combo", "parted", "boxless", "quiet"].map((id) => texts.get(id)), ["Token [masqué]", "[masqué]", "", "Written by", "", "Token [masqué]", "Token [masqué]", "Mobile"], "the visible text follows the same rules");

  // In the whole file of each note, not only in this field.
  const files = await readdir(config.dataDir, { recursive: true });
  const notes = await Promise.all(files.filter((file) => file.endsWith("annotation.json")).map((file) => readFile(join(config.dataDir, file), "utf8")));
  assert.equal(notes.length, fields.size);
  for (const note of notes) for (const hidden of [TOKEN, TOKEN.slice(0, 12), TOKEN.slice(12), "ghp_", TYPED, "Turquoise", NAMED]) assert.ok(!note.includes(hidden), `${hidden} in ${note}`);
  assert.deepEqual(errors, [], "an error in the page");
  console.log("ok: names and states, without a secret nor what was typed");
} finally {
  await store.clear({ state: "all", urlPrefix: url });
  await page.close();
  await browser.close();
  server.close();
}
