// Loads the built extension in the test Chrome, then turns the mode on for a page.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { BrowserContext, CDPSession, Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { until } from "./ui.ts";

/** The tests' window: at 800×600 (Chrome's default without a display), the panels cover the page. */
export const WINDOW = { newWindow: true, width: 1280, height: 900 };

/**
 * loadUnpacked restarts the service worker, but the old one still answers for a moment. It is marked
 * beforehand: only a worker without the mark is the new one.
 */
export async function loadExtension(cdp: CDPSession, cdpUrl: string, folder = "extension"): Promise<void> {
  const direct = await connectCdp(cdpUrl);
  try {
    await evaluateInExtension(direct, EXTENSION_ID, "void (globalThis.beforeReload = true)").catch(() => null);
    await cdp.send("Extensions.loadUnpacked", { path: resolve(folder) });
    for (let i = 0; i < 60; i++) {
      const fresh = await evaluateInExtension(direct, EXTENSION_ID, "!globalThis.beforeReload && Boolean(globalThis.markspot)").catch(() => false);
      if (fresh) return closeSetupPage(cdp);
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.fail("the reloaded extension service worker did not start");
  } finally {
    direct.close();
  }
}

/** Runs an expression in the extension's service worker. */
export async function inExtension<T>(cdpUrl: string, expression: string): Promise<T> {
  const direct = await connectCdp(cdpUrl);
  try {
    return (await evaluateInExtension(direct, EXTENSION_ID, expression)) as T;
  } finally {
    direct.close();
  }
}

/** On first load, the extension opens its "Setup" page: it would take the test page's place. */
async function closeSetupPage(cdp: CDPSession): Promise<void> {
  await new Promise((r) => setTimeout(r, 500));
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  for (const t of targetInfos) {
    if (t.type === "page" && t.url === `chrome-extension://${EXTENSION_ID}/dist/setup.html`) await cdp.send("Target.closeTarget", { targetId: t.targetId });
  }
}

/** Much more than a key takes on a busy computer: past it, Chrome will not answer. */
const KEY_LIMIT_MS = 5000;

/**
 * Opens this address in a new window, loaded and in front. The page says itself that it is loaded: Playwright can miss
 * the event of a page that loads while it attaches to it, and waitForLoadState then waits for nothing (#131).
 * watch: listens to the page while it loads.
 */
export async function openTab(cdp: CDPSession, context: BrowserContext, url: string, watch: (page: Page) => void = () => {}): Promise<Page> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  const page = await opened;
  watch(page);
  const loaded = () => page.evaluate(() => document.readyState === "complete");
  await until(loaded);
  assert.ok(await loaded(), `${url} is not loaded`);
  await page.bringToFront();
  // Enter or Escape in the comment field takes its frame away as the key goes up. When the frame leaves first, Chrome
  // never answers for the key, and press() would wait for good (#131). The key did its work: the test goes on and checks it.
  const press = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = (...args) => Promise.race([press(...args), new Promise<void>((resolve) => setTimeout(resolve, KEY_LIMIT_MS))]);
  return page;
}

/** Same effect as Alt+C. triggerAction wants the "tab" target that holds the page, not the "page" target. */
export async function startAnnotating(cdp: CDPSession, page: Page): Promise<string> {
  const { targetInfos } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as {
    targetInfos: { targetId: string; url: string }[];
  };
  const tab = targetInfos.find((t) => t.url === page.url());
  assert.ok(tab, `no tab target for ${page.url()}`);
  // Just after a reload, Chrome sometimes delivers the click before granting activeTab: the injection
  // is refused ("!" badge) and the mode stays off. Click again as long as the overlay is missing.
  // Asked from here: a page that forbids scripts runs no timer, and waitForFunction would look only once. Another click then turns the mode off.
  const shown = () => page.evaluate(() => document.querySelector("markspot-overlay") !== null);
  let left = 4;
  do {
    await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId: tab.targetId });
    await until(shown);
  } while (--left > 0 && !(await shown()));
  assert.ok(await shown(), "the overlay did not come");
  await page.waitForTimeout(500);
  return tab.targetId;
}
