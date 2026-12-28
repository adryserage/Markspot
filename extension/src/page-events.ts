// Worker side of the page's errors and failed requests: reads what page-hook.ts keeps in the page,
// and follows the "Listen from page load on localhost" option.

import { cleanShownEvents, type ShownEvent } from "../../src/core/page-events.ts";
import { readInPage } from "./source-hint.ts";

/** The script of the hook, before those of the page: it makes its key itself and gives it to LOAD_KEY_FILE. */
const LOAD_HOOK_FILE = "dist/page-hook-load.js";
const LOAD_KEY_FILE = "dist/page-key.js";
/** Property of window where page-hook.ts keeps the events, and the function that reads the responses. The page can read it, and forge it before Alt+C. A plain name: finding it runs no function of the page. */
export const HOOK_KEY = "markspot.events";
/** Where the extension's own world, which the page does not see, keeps the key that this function asks for. */
export const READ_KEY = "markspotReadKey";

/** Serialized by chrome.scripting: no import, no outside variable. */
function readHook(key: string): unknown {
  try {
    const held = (window as unknown as Record<string, { events: unknown[]; fromLoad: unknown } | undefined>)[key];
    return held ? { events: held.events.slice(-50), fromLoad: held.fromLoad === true } : null;
  } catch {
    return null; // changed by the page
  }
}

/** The same, once the last failed responses are read. readKey: goes to the frozen object of the hook, by no function of the page. */
async function readHookExcerpts(key: string, readKey: string): Promise<unknown> {
  try {
    const held = (window as unknown as Record<string, { excerpts(readKey: string): Promise<unknown[]>; fromLoad: unknown } | undefined>)[key];
    return held ? { events: (await held.excerpts(readKey)).slice(-50), fromLoad: held.fromLoad === true } : null;
  } catch {
    return null; // changed by the page
  }
}

// Serialized too, for the extension's own world.
const keepKey = (name: string, key: string): void => void ((globalThis as unknown as Record<string, unknown>)[name] = key);
const keptKey = (name: string): unknown => (globalThis as unknown as Record<string, unknown>)[name];

/**
 * Puts the hook in the page, once. The key is made here, in the extension, and Chrome gives it to the hook as the
 * argument of its function: no function of the page makes it or carries it, whatever the page replaced before.
 * hook: page-hook.ts as one function (build.mjs). Only a hook that is new in the page keeps the key and gives it back.
 */
export async function installHook(tabId: number, hook: (readKey: string) => string | undefined): Promise<void> {
  const readKey = crypto.getRandomValues(new Uint32Array(4)).join(".");
  const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: hook, args: [readKey] });
  if (frame?.result === readKey) await chrome.scripting.executeScript({ target: { tabId }, func: keepKey, args: [READ_KEY, readKey] });
}

/** null: the hook is not in the page, or the page does not answer. excerpts: the person asked for the responses; without it, none is read or given. */
export async function readPageEvents(tabId: number | undefined, excerpts = false): Promise<{ events: ShownEvent[]; fromLoad: boolean } | null> {
  if (tabId === undefined) return null;
  const readKey = excerpts ? await readInPage(tabId, keptKey, [READ_KEY], "ISOLATED") : "";
  if (typeof readKey !== "string") return null;
  const held = (await (excerpts ? readInPage(tabId, readHookExcerpts, [HOOK_KEY, readKey]) : readInPage(tabId, readHook, [HOOK_KEY]))) as { events: unknown; fromLoad: unknown } | null;
  if (!held) return null;
  const events = cleanShownEvents(held.events);
  // The page can put one in its events.
  if (!excerpts) for (const event of events) if (event.kind === "request") delete event.excerpt;
  return { events, fromLoad: held.fromLoad === true };
}

// ------------------------------------------------ from page load, on localhost

export const FROM_LOAD_KEY = "eventsFromLoad";
/** The one that receives the key must run first: Chrome runs them in the order of their id, all before any script of the page. */
const SCRIPTS = [
  { id: "markspot-events-before-load", js: [LOAD_KEY_FILE], world: "ISOLATED" },
  { id: "markspot-events-from-load", js: [LOAD_HOOK_FILE], world: "MAIN" },
] as const;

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
      const ids = SCRIPTS.map(({ id }) => id);
      const registered = (await chrome.scripting.getRegisteredContentScripts({ ids })).map(({ id }) => id);
      if (on && registered.length === ids.length) return;
      if (registered.length > 0) await chrome.scripting.unregisterContentScripts({ ids: registered });
      // The same addresses as isLocalHost.
      if (on) await chrome.scripting.registerContentScripts(SCRIPTS.map(({ id, js, world }) => ({ id, js: [...js], world, matches: ["*://*.localhost/*", "*://127.0.0.1/*", "*://[::1]/*"], runAt: "document_start" })));
    })
    .catch(() => undefined);
  return following;
}
