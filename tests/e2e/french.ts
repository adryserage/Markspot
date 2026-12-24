// The end-to-end tests read the interface in French: the extension's language switches to
// "fr" for the test, then takes back its previous value (or "auto" if there was none).

import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";

/** Call after the extension reloads, before injecting the overlay. Returns the function that restores the state. */
export async function useFrench(cdpUrl: string, extensionId: string): Promise<() => Promise<void>> {
  const cdp = await connectCdp(cdpUrl);
  let before: { old: unknown } | null;
  try {
    before = (await evaluateInExtension(
      cdp,
      extensionId,
      `chrome.storage.local.get("lang").then(async (s) => { await chrome.storage.local.set({ lang: "fr" }); return { old: s.lang ?? null }; })`,
    )) as { old: unknown } | null;
  } finally {
    cdp.close();
  }
  if (!before) throw new Error("the extension service worker is not running: cannot set the language");
  const old = before.old;
  return async () => {
    const again = await connectCdp(cdpUrl);
    try {
      await evaluateInExtension(
        again,
        extensionId,
        old === null ? `chrome.storage.local.remove("lang")` : `chrome.storage.local.set({ lang: ${JSON.stringify(old)} })`,
      );
    } finally {
      again.close();
    }
  };
}
