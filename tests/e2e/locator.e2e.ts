// Test on the dedicated Chrome (CDP 127.0.0.1:9223): how a recorded step names its element. Playwright itself runs
// each locator of the generated test, which must find this element and no other. No extension, no local program.
// Run: npm run e2e locator

import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, type Locator as Found } from "playwright-core";
import type { Locator } from "../../src/core/steps.ts";

const PAGE = `
  <style>.icon::before { content: "★" }</style>
  <button><img alt="Delete"> Paris</button> <button data-testid="second"><img alt="Delete"> Paris</button>
  <button>Save <span hidden>draft</span> file</button> <button>Save <span hidden>draft</span> file</button>
  <button class="icon">Star</button> <button class="icon">Star all</button>
  <a href="#a">Inbox<span style="display:inline-block">3</span></a> <button>Save<br>changes</button>
  <input type="submit"> <input type="submit" value="Send"> <input type="reset">
  <label>Show <select><option>10</option><option>25</option></select> entries</label>
  <label>City <select><option>Paris</option><option>Lyon</option></select></label>
  <label>City of birth <input></label> <label><textarea>typed-text</textarea> Notes</label>
  <label for="mail">Email</label> <input id="mail"> <label>Email for backup <input></label>
  <button aria-label="Close">x</button> <button>Close the tab</button> <input placeholder="Find">
  <select size="3" id="town" aria-label="Town"><option id="chosen-lyon">Lyon</option><option id="chosen-nice">Nice</option></select>
  <div role="listbox" aria-label="Color"><div role="option" id="chosen-red" data-testid="chosen-red"><b>Red</b></div></div>`;

const bundle = await build({ entryPoints: ["extension/src/overlay/locator.ts"], bundle: true, write: false, format: "iife", globalName: "steps" });
const browser = await chromium.connectOverCDP(process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223");
const page = await browser.contexts()[0]!.newPage();
try {
  await page.setContent(PAGE);
  await page.evaluate(`${bundle.outputFiles[0]!.text}; window.steps = steps;`);
  const all = await page.locator("button, a, input, select, textarea, [role=listbox]").elementHandles();
  const kinds = new Set<string>();
  for (const element of all) {
    const { name, locator, html } = await element.evaluate((node) => ({
      ...(window as unknown as { steps: { describeTarget(node: Node): { name: string; locator: Locator | null } } }).steps.describeTarget(node),
      html: (node as Element).outerHTML,
    }));
    const said = `${html} → ${name} ${JSON.stringify(locator)}`;
    assert.ok(locator, said);
    const exact = "exact" in locator ? { exact: true } : {};
    const found: Found =
      locator.by === "role" ? page.getByRole(locator.role, { name: locator.name, ...exact })
      : locator.by === "label" ? page.getByLabel(locator.name, exact)
      : locator.by === "testid" ? page.getByTestId(locator.value)
      : page.locator(locator.selector);
    assert.equal(await found.count(), 1, said);
    assert.ok(await found.evaluate((node, wanted) => node === wanted, element), said);
    assert.ok(!said.split(" → ")[1]!.includes("typed-text"), said);
    kinds.add(locator.by);
  }
  assert.deepEqual([...kinds].sort(), ["css", "label", "role", "testid"], "each way is tried");
  console.log(`ok: ${all.length} elements found again by Playwright`);

  // The choice in a list, native or made by the page, leaves no trace.
  for (const selector of ["#chosen-lyon", "#chosen-red", "#chosen-red b"]) {
    const told = await page.locator(selector).evaluate((node) => {
      const { steps } = window as unknown as { steps: { actedOn(node: Node): Element; describeTarget(node: Element): unknown } };
      return JSON.stringify(steps.describeTarget(steps.actedOn(node)));
    });
    assert.ok(!/chosen|lyon|red|nth/i.test(told), told);
  }
  console.log("ok: what is chosen in a list is not told");
  console.log("locator test passed");
} finally {
  await page.close();
  await browser.close();
}
