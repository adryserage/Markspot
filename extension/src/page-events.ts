// Worker side of the page's errors and failed requests: reads what page-hook.ts keeps in the page,
// and follows the "Listen from page load on localhost" option.

import { cleanPageEvents, type PageEvent } from "../../src/core/page-events.ts";
import { readInPage } from "./source-hint.ts";

export const HOOK_FILE = "dist/page-hook.js";
/** Property of window (Symbol.for) where page-hook.ts keeps the events. The page can read and forge it. */
export const HOOK_KEY = "markspot.events";

/** Serialized by chrome.scripting: no import, no outside variable. */
function readHook(key: string): unknown {
  try {
    const held = (window as unknown as Record<symbol, { events: unknown[]; fromLoad: unknown } | undefined>)[Symbol.for(key)];
    return held ? { events: held.events.slice(-50), fromLoad: held.fromLoad === true } : null;
  } catch {
    return null; // changed by the page
  }
}

/** null: the hook is not in the page, or the page does not answer. */
export async function readPageEvents(tabId: number | undefined): Promise<{ events: PageEvent[]; fromLoad: boolean } | null> {
  const held = tabId === undefined ? null : ((await readInPage(tabId, readHook, HOOK_KEY)) as { events: unknown; fromLoad: unknown } | null);
  return held && { events: cleanPageEvents(held.events), fromLoad: held.fromLoad === true };
}

// ------------------------------------------------ from page load, on localhost

export const FROM_LOAD_KEY = "eventsFromLoad";
const SCRIPT_ID = "markspot-events-from-load";

export const readFromLoad = (): Promise<boolean> =>
  chrome.storage.local.get(FROM_LOAD_KEY).then((kept) => kept[FROM_LOAD_KEY] === true, () => false);

let following: Promise<void> = Promise.resolve();

/**
 * Registers or removes the script that installs the hook before the page's own scripts. Without a
 * host permission, Chrome only runs it in a tab where the person already pressed Alt+C (activeTab).
 * One at a time: the last choice wins.
 */
export function followFromLoad(): Promise<void> {
  following = following
    .then(async () => {
      const on = await readFromLoad();
      const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] })).length > 0;
      if (on && !registered) {
        await chrome.scripting.registerContentScripts([
          // The same addresses as isLocalHost.
          { id: SCRIPT_ID, js: [HOOK_FILE], matches: ["*://*.localhost/*", "*://127.0.0.1/*", "*://[::1]/*"], runAt: "document_start", world: "MAIN" },
        ]);
      } else if (!on && registered) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    })
    .catch(() => undefined);
  return following;
}
