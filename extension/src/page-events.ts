// Worker side of the page's errors and failed requests: reads what page-hook.ts keeps in the page,
// and follows the "Listen from page load on localhost" option.

import { EXCERPTS_MAX, cleanPageEvents, cleanShownEvents, type PageEvent, type ShownEvent } from "../../src/core/page-events.ts";
import { EXISTS, READS, readToken } from "./read-grant.ts";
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

/** The same, once the responses that the grants name are read. The key itself never comes back to the page: a grant is for one reading of one event. */
async function readHookExcerpts(key: string, reading: number, grants: number[][]): Promise<unknown> {
  try {
    const held = (window as unknown as Record<string, { excerpts(reading: number, grants: number[][]): Promise<unknown[]>; fromLoad: unknown } | undefined>)[key];
    return held ? { events: (await held.excerpts(reading, grants)).slice(-50), fromLoad: held.fromLoad === true } : null;
  } catch {
    return null; // changed by the page
  }
}

// Serialized too, for the extension's own world.
const keepKey = (name: string, key: string): void => void ((globalThis as unknown as Record<string, unknown>)[name] = key);
/** The key, and the number of a new reading: one more each time, so that no reading comes twice. */
const nextReading = (name: string): unknown => {
  const kept = globalThis as unknown as Record<string, unknown>;
  const reading = (typeof kept[`${name}Reading`] === "number" ? (kept[`${name}Reading`] as number) : 0) + 1;
  kept[`${name}Reading`] = reading;
  return { key: kept[name], reading };
};

/**
 * What lets the hook read, once, the responses of these events and of no other: for each one that the hook really
 * kept (its proof, which the page cannot write for an event that it made up or that is still to come), among those
 * of the box. The last ones first, as many as there are responses held.
 */
export function grantsFor(readKey: number[], events: unknown, ids: readonly number[], reading: number): number[][] {
  const grants: number[][] = [];
  for (const event of Array.isArray(events) ? events.toReversed() : []) {
    if (grants.length >= EXCERPTS_MAX) break;
    const { kind, status, id, proof } = (event ?? {}) as Record<string, unknown>;
    if (kind !== "request" || typeof status !== "number" || status < 400 || typeof id !== "number" || id !== id >>> 0 || !ids.includes(id) || grants.some(([granted]) => granted === id)) continue;
    if (!Array.isArray(proof) || proof.length !== 4 || readToken(readKey, EXISTS, id, 0).some((part, i) => part !== proof[i])) continue;
    grants.push([id, ...readToken(readKey, READS, id, reading)]);
  }
  return grants;
}

/**
 * Puts the hook in the page, once. The key is made here, in the extension, and Chrome gives it to the hook as the
 * argument of its function: no function of the page makes it or carries it, whatever the page replaced before.
 * hook: page-hook.ts as one function (build.mjs). Only a hook that is new in the page keeps the key and gives it back.
 */
export async function installHook(tabId: number, hook: (readKey: number[]) => number[] | undefined): Promise<void> {
  const readKey = [...crypto.getRandomValues(new Uint32Array(8))];
  const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: hook, args: [readKey] });
  // Kept as a text, as the script of the page load gives it (page-key.ts).
  if (Array.isArray(frame?.result) && frame.result.join(".") === readKey.join(".")) await chrome.scripting.executeScript({ target: { tabId }, func: keepKey, args: [READ_KEY, readKey.join(".")] });
}

/**
 * null: the hook is not in the page, or the page does not answer. excerpts: the numbers of the events of the box,
 * when the person asked for their responses; without it, none is read or given. Each asking lets the hook read
 * these responses once: what the page hears of it opens no later response.
 */
export async function readPageEvents(tabId: number | undefined, excerpts?: readonly number[]): Promise<{ events: ShownEvent[]; fromLoad: boolean } | null> {
  if (tabId === undefined) return null;
  let held = (await readInPage(tabId, readHook, [HOOK_KEY])) as { events: unknown; fromLoad: unknown } | null;
  if (excerpts) {
    const kept = (await readInPage(tabId, nextReading, [READ_KEY], "ISOLATED")) as { key?: unknown; reading: number } | null;
    const readKey = typeof kept?.key === "string" ? kept.key.split(".").map(Number) : [];
    if (!held || readKey.length !== 8 || !readKey.every((part) => part === part >>> 0)) return null;
    const grants = grantsFor(readKey, held.events, excerpts, kept!.reading);
    // Nothing to ask: the events as they are, without an excerpt.
    if (grants.length > 0) held = (await readInPage(tabId, readHookExcerpts, [HOOK_KEY, kept!.reading, grants])) as typeof held;
  }
  if (!held) return null;
  const events = cleanShownEvents(held.events);
  // The page can put one in its events.
  if (!excerpts) for (const event of events) if (event.kind === "request") delete event.excerpt;
  return { events, fromLoad: held.fromLoad === true };
}

/** The failed requests kept in the page, with the time each one started. */
export async function readFailures(tabId: number): Promise<{ at: number; event: PageEvent }[]> {
  const held = (await readInPage(tabId, readHook, [HOOK_KEY])) as { events?: unknown } | null;
  if (!Array.isArray(held?.events)) return [];
  return held.events.flatMap((raw: { at?: unknown } | null) => {
    const [event] = cleanPageEvents([raw]);
    return event?.kind === "request" && typeof raw?.at === "number" ? [{ at: raw.at, event }] : [];
  });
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
