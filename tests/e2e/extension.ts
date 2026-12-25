// Loads the built extension in the test Chrome, then turns the mode on for a page.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { EXTENSION_ID } from "./extension-id.ts";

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

/** Same effect as Alt+C. triggerAction wants the "tab" target that holds the page, not the "page" target. */
export async function startAnnotating(cdp: CDPSession, page: Page): Promise<string> {
  const { targetInfos } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as {
    targetInfos: { targetId: string; url: string }[];
  };
  const tab = targetInfos.find((t) => t.url === page.url());
  assert.ok(tab, `no tab target for ${page.url()}`);
  // Just after a reload, Chrome sometimes delivers the click before granting activeTab: the injection
  // is refused ("!" badge) and the mode stays off. Click again as long as the overlay is missing.
  for (let left = 4; ; left--) {
    await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId: tab.targetId });
    const shown = page.waitForFunction(() => document.querySelector("markspot-overlay") !== null, null, { timeout: 5000 });
    if (left === 1) await shown;
    if (await shown.then(() => true, () => false)) break;
  }
  await page.waitForTimeout(500);
  return tab.targetId;
}
