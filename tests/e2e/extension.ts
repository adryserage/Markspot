// Charge l'extension construite dans le Chrome d'essai, puis active le mode sur une page.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { EXTENSION_ID } from "./extension-id.ts";

/** La fenêtre des essais : à 800×600 (défaut de Chrome sans affichage), les panneaux couvrent la page. */
export const WINDOW = { newWindow: true, width: 1280, height: 900 };

/**
 * loadUnpacked relance le service worker, mais l'ancien répond encore un instant. Il est marqué
 * avant : seul un worker sans la marque est le nouveau.
 */
export async function loadExtension(cdp: CDPSession, cdpUrl: string): Promise<void> {
  const direct = await connectCdp(cdpUrl);
  try {
    await evaluateInExtension(direct, EXTENSION_ID, "void (globalThis.beforeReload = true)").catch(() => null);
    await cdp.send("Extensions.loadUnpacked", { path: resolve("extension") });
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

/** Au premier chargement, l'extension ouvre sa page « Installation » : elle prendrait la place de la page d'essai. */
async function closeSetupPage(cdp: CDPSession): Promise<void> {
  await new Promise((r) => setTimeout(r, 500));
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  for (const t of targetInfos) {
    if (t.type === "page" && t.url === `chrome-extension://${EXTENSION_ID}/dist/setup.html`) await cdp.send("Target.closeTarget", { targetId: t.targetId });
  }
}

/** Même effet qu'Alt+C. triggerAction veut la cible « tab » qui porte la page, pas la cible « page ». */
export async function startAnnotating(cdp: CDPSession, page: Page): Promise<string> {
  const { targetInfos } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as {
    targetInfos: { targetId: string; url: string }[];
  };
  const tab = targetInfos.find((t) => t.url === page.url());
  assert.ok(tab, `no tab target for ${page.url()}`);
  // Juste après un rechargement, Chrome livre parfois le clic avant d'accorder activeTab : l'injection
  // est refusée (badge « ! ») et le mode reste éteint. Recliquer tant que l'overlay est absent.
  for (let left = 4; ; left--) {
    await cdp.send("Extensions.triggerAction", { id: EXTENSION_ID, targetId: tab.targetId });
    const shown = page.waitForFunction(() => document.querySelector("markspot-overlay") !== null, null, { timeout: 5000 });
    if (left === 1) await shown;
    if (await shown.then(() => true, () => false)) break;
  }
  await page.waitForTimeout(500);
  return tab.targetId;
}
