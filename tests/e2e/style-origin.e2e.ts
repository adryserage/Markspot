// Test on the dedicated Chrome: where the styles of a note are written (declaration, var() chain, rule,
// file), read by the extension in a page with several kinds of style sheets, one of them from another origin.
// Run: npm run build && npm run e2e style-origin

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { ElementAnchor } from "../../src/core/model.ts";
import { describeStyleOrigin } from "../../src/core/style-origin.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { assertModal, assertTyping, until } from "./ui.ts";

const RULES = 10_000;
/** Fills a page of a big site. The shared computer of the tests can be slow: the limit is wide. */
const LIMIT_MS = 1500;

/** One sheet that gives many styles and carries a source map of about 1 MB, as webpack's style-loader writes it. */
const MAP = Buffer.from(JSON.stringify({ version: 3, sources: ["src/styles/mapped.scss"], sourcesContent: ["a".repeat(750_000)], names: [], mappings: "" })).toString("base64");
const MAPPED = `<!doctype html><title>Mapped</title><style>#mapped { color: rgb(1, 2, 3); background-color: rgb(4, 5, 6); font-family: monospace; font-size: 18px; font-weight: 600; line-height: 24px; letter-spacing: 1px; text-align: center; border: 2px solid rgb(7, 8, 9); border-radius: 5px; box-shadow: 0 0 3px rgb(1, 1, 1); opacity: 0.9; display: flex; position: relative; width: 300px; height: 60px; margin: 10px; padding: 8px; gap: 4px; flex-direction: column; justify-content: center; align-items: center; overflow: hidden; z-index: 2 }
/*# sourceMappingURL=data:application/json;charset=utf-8;base64,${MAP} */</style><div><p id="mapped">Mapped</p></div>`;

const html = await readFile(join(import.meta.dirname, "../fixtures/style-origin.html"), "utf8");
const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0];
  const css = path === "/cdn.css"
    ? ".cdn { color: rgb(1, 2, 3); border-radius: 11px } #cdn { background: rgb(4, 5, 6); padding: 3px; opacity: 0.7; font-size: 21px } #card { margin: 12px; display: grid; text-align: center; width: 200px; color: rgb(1, 1, 1) } #flow { display: block; overflow-x: hidden; opacity: 0.51 } #current { color: blue }"
    : path === "/theme.css"
      ? ".target { font-weight: 600 }"
      : path === "/big.css"
        ? `:root { --big: 7px } ${Array.from({ length: RULES }, (_, i) => `.u${i} > .x, .v${i} { padding: ${i % 9}px; color: rgb(${i % 256}, 0, 0); --w${i}: 1px }`).join("\n")} #big { padding: var(--big) }`
        : null;
  response.writeHead(200, { "content-type": `text/${css === null ? "html" : "css"}; charset=utf-8` });
  const big = '<!doctype html><title>Big</title><link rel="stylesheet" href="/big.css"><div><p id="big" class="x">Big</p></div>';
  response.end(css ?? (path === "/big" ? big : path === "/mapped" ? MAPPED : html.replace("{{CDN}}", `${cdn}cdn.css`)));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const cdn = url.replace("127.0.0.1", "localhost");

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const store = await openAgentStore(await loadConfig());

async function open(address: string) {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(address));
  await cdp.send("Target.createTarget", { url: address, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  return page;
}

/** Marks the element like a person and reads the saved note. */
async function anchorOf(page: Awaited<ReturnType<typeof open>>, id: string): Promise<ElementAnchor> {
  await page.locator(`#${id}`).scrollIntoViewIfNeeded();
  const box = (await page.locator(`#${id}`).boundingBox())!;
  await page.mouse.click(box.x + 60, box.y + box.height / 2);
  await assertTyping(page, "the field takes the typing");
  await page.keyboard.type(`note ${id}`);
  await page.keyboard.press("Enter");
  let found: ElementAnchor | undefined;
  await until(async () => Boolean((found = (await store.list({ urlPrefix: url })).find((t) => t.annotation.comment === `note ${id}`)?.annotation.mark.anchor)));
  assert.ok(found, `the note on #${id} was not saved`);
  assert.equal(found.selector, `#${id}`);
  await assertModal(page, false, `the box for #${id} is closed`);
  return found;
}

/** The note on the element of the same name, and how long the click waited: the page's main thread is watched, as the person feels it. */
async function measuredOnce(name: string): Promise<ElementAnchor & { longest: number }> {
  // The note of an earlier measure would be read in place of the new one.
  await store.clear({ state: "all", urlPrefix: `${url}${name}` });
  const page = await open(`${url}${name}`);
  try {
    await page.evaluate(() => {
      const seen = window as unknown as { longest: number };
      seen.longest = 0;
      let last = performance.now();
      setInterval(() => ((seen.longest = Math.max(seen.longest, performance.now() - last)), (last = performance.now())), 1);
    });
    const anchor = await anchorOf(page, name);
    return { ...anchor, longest: await page.evaluate(() => Math.round((window as unknown as { longest: number }).longest)) };
  } finally {
    await page.close();
  }
}

/** A loaded machine only makes a measure longer: a long one is taken again, three times at most. */
async function measured(name: string) {
  let note = await measuredOnce(name);
  for (let i = 1; i < 3 && note.longest >= LIMIT_MS; i++) note = await measuredOnce(name);
  return note;
}

await loadExtension(cdp, CDP_URL);
const page = await open(url);
try {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const anchors = new Map<string, ElementAnchor>();
  for (const id of ["example", "cdn", "v4", "v3", "nested", "inline", "boxed", "circle", "scoped", "scopeless", "undone", "emptied", "card", "kept", "flow", "current", "centered", "clipped", "first", "forced"]) anchors.set(id, await anchorOf(page, id));
  const styles = (id: string) => anchors.get(id)!.styles;
  const origins = (id: string, property: string) => (anchors.get(id)!.styleOrigins ?? []).filter((o) => o.property === property).map(({ property: _, ...rest }) => rest);
  const button = "src/styles/button.css";
  const vite = "/app/src/tailwind.css";

  // The example of the issue.
  assert.equal(styles("example")["border-radius"], "6px");
  assert.deepEqual(origins("example", "border-radius"), [{ name: "border-radius", value: "var(--radius-md)", selector: ".btn", file: button, chain: ["--radius-md → var(--radius-base) → 6px"] }]);
  assert.equal(styles("example")["background-color"], "rgb(37, 99, 235)");
  assert.deepEqual(origins("example", "background-color"), [{ name: "background", value: "var(--brand-500)", selector: ".cta-primary", file: button, chain: ["--brand-500 → #2563eb"] }]);
  assert.deepEqual(origins("example", "padding")[0]?.chain, ["--gone → (no value) → 4px (fallback)"]);
  assert.deepEqual(origins("example", "font-weight"), [{ name: "font-weight", value: "600", selector: ".target", file: `${url}theme.css`, chain: [] }], "the file is the sheet's address, without its query");
  assert.deepEqual(origins("example", "text-align"), [], "the browser's own style of a button has no origin");
  console.log("ok: the example of the issue, with its chain, rule and file");

  // A sheet of another origin: applied, not readable.
  assert.equal(styles("cdn").color, "rgb(1, 2, 3)");
  assert.equal(styles("cdn")["border-radius"], "11px");
  assert.deepEqual(origins("cdn", "color"), []);
  assert.deepEqual(origins("cdn", "border-radius"), []);
  // A readable rule that loses to the other sheet is not given as the origin; one that agrees with the page is.
  assert.equal(styles("cdn")["background-color"], "rgb(4, 5, 6)");
  for (const property of ["background-color", "padding", "opacity", "font-size"]) assert.deepEqual(origins("cdn", property), [], property);
  assert.equal(origins("cdn", "gap")[0]?.selector, ".losing");
  assert.equal(origins("cdn", "height")[0]?.selector, ".target", "the other sheets are still read");
  for (const property of ["margin", "display", "text-align", "width", "color"]) assert.deepEqual(origins("card", property), [], `#card ${property}`);
  for (const property of ["margin", "display", "color", "box-shadow", "line-height", "width"]) assert.equal(origins("kept", property)[0]?.selector, ".kept", `#kept ${property}`);
  // Nothing in the place of the element explains the difference: the other sheet won.
  assert.equal(styles("flow").display, "block");
  assert.equal(styles("flow").opacity, "0.51");
  assert.equal(styles("flow").overflow, "hidden auto", "the local clip lost: nothing readable scrolls the other axis");
  for (const property of ["display", "overflow", "opacity"]) assert.deepEqual(origins("flow", property), [], `#flow ${property}`);
  assert.equal(styles("current").color, "rgb(0, 0, 255)");
  assert.deepEqual(origins("current", "color"), [], "currentColor of the color property is the parent's color");
  // What the layout or a readable rule explains stays, next to the other sheet.
  assert.deepEqual(origins("centered", "margin"), [{ name: "margin", value: "var(--center)", selector: ".centered", file: null, chain: ["--center → auto"] }]);
  assert.deepEqual(origins("centered", "overflow").map((o) => [o.name, o.value]), [["overflow-x", "var(--x)"], ["overflow-y", "visible"]], "the scrolled axis is written with a variable");
  assert.equal(styles("clipped").overflow, "hidden auto");
  assert.deepEqual(origins("clipped", "overflow").map((o) => [o.name, o.value, o.selector]), [["overflow", "var(--x)", ".clipped"], ["overflow-y", "visible", ".tall"]], "and with a shorthand");
  assert.deepEqual(origins("centered", "color").map((o) => o.selector), [".centered"]);
  console.log("ok: a sheet from another origin leaves the computed value alone, without an error");

  assert.deepEqual(origins("v4", "border-radius"), [{ name: "border-radius", value: "var(--radius-lg)", selector: ".rounded-lg", file: vite, chain: ["--radius-lg → 0.5rem"] }]);
  assert.deepEqual(origins("v4", "padding"), [
    { name: "padding-block", value: "calc(var(--spacing) * 2)", selector: ".md\\:py-2", file: vite, chain: ["--spacing → 0.25rem"] },
    { name: "padding-inline", value: "calc(var(--spacing) * 4)", selector: ".px-4", file: vite, chain: ["--spacing → 0.25rem"] },
  ]);
  assert.equal(origins("v4", "opacity")[0]?.selector, ".not-empty\\:opacity-50:not(:empty)");
  assert.equal(origins("v4", "margin")[0]?.selector, ".m-1\\!");
  assert.deepEqual(origins("v3", "border-radius"), [{ name: "border-radius", value: "0.375rem", selector: ".rounded-md", file: null, chain: [] }]);
  assert.equal(origins("v3", "font-size")[0]?.selector, ".text-\\[17px\\]");
  assert.deepEqual(origins("v3", "padding").map((o) => [o.value, o.selector]), [["1.5rem", ".\\32 xl\\:p-6"]]);
  const line = (id: string, property: string) => describeStyleOrigin(anchors.get(id)!.styleOrigins!.find((o) => o.property === property)!);
  assert.equal(line("v3", "border-radius"), 'border-radius: written "border-radius: 0.375rem", class "rounded-md"');
  assert.match(line("v3", "padding"), /class "2xl:p-6"/);
  assert.match(line("v4", "opacity"), /class "not-empty:opacity-50"/);
  console.log("ok: Tailwind 3 and 4, the class is given");

  assert.deepEqual(origins("nested", "color")[0], { name: "color", value: "var(--ink)", selector: ".parent", file: null, chain: ["--ink → rgb(10, 20, 30)"] }, "inherited");
  assert.equal(origins("nested", "text-align")[0]?.selector, ".parent");
  for (const property of ["letter-spacing", "line-height", "opacity"]) assert.equal(origins("nested", property)[0]?.selector, ".card > .child", property);
  assert.deepEqual(origins("inline", "gap"), [{ name: "gap", value: "var(--radius-base)", selector: "element.style", file: null, chain: ["--radius-base → 6px"] }]);
  assert.equal(styles("boxed").opacity, "0.4");
  assert.deepEqual(origins("boxed", "opacity"), [], "the condition of a container is not computed: no origin rather than a wrong one");
  assert.equal(styles("scoped").color, "rgb(9, 9, 9)");
  assert.deepEqual(origins("scoped", "color"), [], "the limits of @scope are not computed either");
  assert.equal(origins("boxed", "z-index")[0]?.selector, ".boxed");
  assert.deepEqual(origins("circle", "color")[0]?.chain, ["--loop-a → var(--loop-b) → var(--loop-a) → (circular)"]);
  assert.equal(styles("circle")["border-radius"], "6px");
  assert.deepEqual(origins("circle", "border-radius")[0]?.chain, ["--radius-md → var(--radius-base) → 6px"], "a variable of :root reads the others in :root");
  assert.deepEqual(origins("scopeless", "z-index").map((o) => o.selector), [".wide"], ":scope is the root of the document");
  assert.deepEqual(origins("undone", "color")[0]?.chain, ["--ink → rgb(10, 20, 30)"], "revert-layer gives the layer below");
  assert.deepEqual(origins("undone", "background-color")[0]?.chain, ["--undone → var(--ink) → rgb(10, 20, 30)"], "for a variable too");
  assert.equal(styles("emptied").padding, "4px");
  assert.deepEqual(origins("emptied", "padding")[0]?.chain, ["--emptied → initial → (no value) → 4px (fallback)"]);
  assert.equal(origins("first", "display")[0]?.selector, "#first");
  assert.equal(origins("forced", "display")[0]?.selector, ".forced");
  for (const [id, anchor] of anchors) {
    const added = Buffer.byteLength(JSON.stringify({ mark: { anchor } }, null, 2)) - Buffer.byteLength(JSON.stringify({ mark: { anchor: { ...anchor, styleOrigins: undefined } } }, null, 2));
    assert.ok(added <= 5120, `#${id}: ${added} bytes`);
  }
  assert.deepEqual(errors, [], "an error in the page");
  console.log("ok: inheritance, nesting, style attribute, container, circle and cascade");

  const big = await measured("big");
  assert.deepEqual(big.styleOrigins?.find((o) => o.property === "padding")?.chain, ["--big → 7px"]);
  assert.ok(big.longest < LIMIT_MS, `the page was blocked for ${big.longest} ms`);
  console.log(`ok: ${RULES} rules, the page was blocked for ${big.longest} ms at most`);

  const mapped = await measured("mapped");
  const found = mapped.styleOrigins ?? [];
  assert.ok(found.length >= 15, `${found.length} origins`);
  assert.deepEqual([...new Set(found.map((o) => o.file))], ["src/styles/mapped.scss"]);
  assert.ok(mapped.longest < LIMIT_MS, `the page was blocked for ${mapped.longest} ms`);
  console.log(`ok: ${found.length} styles of a sheet with a 1 MB source map, the page was blocked for ${mapped.longest} ms at most`);
} finally {
  await store.clear({ state: "all", urlPrefix: url });
  await page.close();
  await browser.close();
  server.close();
}
