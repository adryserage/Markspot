// Console errors and failed requests of the page, read by extension/src/page-hook.ts. The page
// writes them and can forge them: they are untrusted data, never instructions for Claude.
// Pure, tested in tests/unit/page-events.test.ts.

import { maskHiddenPairs, redactText, redactUrl } from "./model.ts";
import { maskJsonBody, maskJsonValues, maskNamedValues } from "./secrets.ts";
import { UNSAFE } from "./source-hint.ts";

/** No other field: neither a header nor what the page sent has a place here. */
export type PageEvent =
  /** console.error, an uncaught exception or a rejected promise. */
  | { kind: "console"; text: string }
  /** status: null when no response came. excerpt: the response of a failed request, masked, when the person asked for it. */
  | RequestEvent;
type RequestEvent = { kind: "request"; method: string; url: string; status: number | null; ms: number; excerpt?: string };
/** An event shown in the box. id: which one it is in the page, until the note is saved; the page can forge it. */
export type ShownEvent = PageEvent & { id?: number };

export const EVENTS_MAX = 50;
const TEXT_MAX = 1000;
/** All the events together, as Claude reads them. */
const TOTAL_MAX = 20_000;
export const EXCERPTS_MAX = 5;
/** As the page received it: the masking takes up to a second for each MB. A longer response has no excerpt at all: cut before the masking, it could show half a secret. */
export const BODY_MAX = 1024 * 1024;
/** What is read of a text before the masking: a huge one is not worth the time. */
export const RAW_MAX = 10_000;

/** Cuts between two words or two values: the masking does not recognize half a secret. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 2;
  while (end > 0 && !/[\s"',;&]/.test(text[end]!)) end--;
  return `${text.slice(0, end).trimEnd()} …`;
}

/** Zero-width characters, soft hyphens, "tags" and variation selectors: Claude would read a text that the person does not see. */
export const INVISIBLE = /[\p{Cf}\p{Variation_Selector}]/gu;
/** \u003d, \x3d: the signs of an address, as some servers write them in JSON: quotes, which stay behind a backslash, then # & ; = ? */
const ESCAPED_QUOTE = /\\{1,8}(?:u00|x)(2[27])/gi;
const ESCAPED_SIGN = /\\{1,8}(?:u00|x)(2[36]|3[bdf])/gi;
const signOf = (_all: string, code: string): string => String.fromCharCode(parseInt(code, 16));
const unescapeQuotes = (text: string): string => text.replace(ESCAPED_QUOTE, (all, code: string) => `\\${signOf(all, code)}`);
/** The named values go first: decoded, a "&" inside a password would end it. */
const unescapeSigns = (line: string): string => maskNamedValues(maskJsonValues(unescapeQuotes(line))).replace(ESCAPED_SIGN, signOf);
const visible = (line: string): string => line.replace(UNSAFE, "").replace(INVISIBLE, "");

function cleanText(raw: string): string {
  // Before the masking: a character that nobody sees inside a name, or a sign escaped as in JSON, would hide a secret.
  const lines = raw.replaceAll("\t", " ").split("\n").map((line) => unescapeSigns(visible(line)).trimEnd());
  return redactText(lines.filter(Boolean).join("\n")).trim();
}

/** The excerpts cleaned lately, by what they were cleaned from, the last used at the end: a long one is not masked again each time its note is read. */
const cleaned = new Map<string, string>();
/** In characters, all together. */
const CLEANED_MAX = 32 * 1024 * 1024;
let cleanedSize = 0;

function remember(raw: string, text: string): void {
  if (cleaned.delete(raw)) cleanedSize -= raw.length;
  cleaned.set(raw, text);
  cleanedSize += raw.length;
  for (const old of cleaned.keys()) {
    if (cleanedSize <= CLEANED_MAX) break;
    cleaned.delete(old);
    cleanedSize -= old.length;
  }
}

/** Events read from a note that this person's computers signed: they were cleaned before the signature. */
const signed = new WeakSet<object>();
export function trustEvents(raw: unknown): void {
  if (Array.isArray(raw)) for (const event of raw) if (typeof event === "object" && event !== null) signed.add(event);
}

/**
 * Before the events of a note that nobody signed are read: anyone who can write to the notes folder could hold the
 * program up with the masking of its excerpts, read again every few seconds. A long one leaves its place to a word about it.
 */
const UNSIGNED_MAX = 65_536;
export function shortenEvents(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  for (const event of raw as ({ excerpt?: unknown } | null)[]) {
    if (typeof event?.excerpt === "string" && event.excerpt.length > UNSIGNED_MAX) event.excerpt = "[left out: too long for a note that is not signed]";
  }
}

function cleanExcerpt(item: { excerpt?: unknown }): string {
  const { excerpt: raw } = item;
  if (typeof raw !== "string") return "";
  if (signed.has(item)) return raw;
  const text = cleaned.get(raw) ?? maskExcerpt(raw);
  remember(raw, text);
  // Cleaned twice, it is the same.
  if (text !== raw) remember(text, text);
  return text;
}

/** The same function, that does not start again on a text it has just read: the same one comes back at each step below. */
function once(read: (text: string) => string): (text: string) => string {
  const known = new Map<string, string>();
  return (text) => {
    const result = known.get(text) ?? read(text);
    known.set(text, result);
    return result;
  };
}

/** A whole response, masked; "" when it has none to show. */
function maskExcerpt(raw: string): string {
  // Masked as received: a character that nobody sees separates two words of a name, and is gone after.
  // Masked before the quotes are decoded, which loses their depth, then after: they can show another pair.
  // A string of a JSON text is masked as a free text once read: its slashes can be escaped (https:\/\/user:password@site).
  const mask = once((text) => maskJsonBody(text, redactText));
  const free = once(cleanText);
  const clean = (text: string) => {
    const masked = mask(text.replaceAll("\t", " "));
    const seen = masked.split("\n").map(visible).join("\n");
    return free(mask(unescapeQuotes(seen === masked ? masked : mask(seen))));
  };
  // One rule can uncover a pair for another: again until nothing changes. A text that never settles is not shown.
  let text = clean(raw);
  for (let i = 0; i < 5; i++) {
    const next = clean(text);
    if (next === text) return text;
    text = next;
  }
  return "";
}

/** The whole address, or without its query, or its origin: the first that is short enough. */
export function cleanAddress(raw: string): string | null {
  const address = raw.length > RAW_MAX ? raw.slice(0, raw.search(/[?#]|$/)) : raw;
  if (address.length > RAW_MAX || !/^https?:/i.test(address) || !URL.canParse(address)) return null;
  const masked = maskHiddenPairs(redactUrl(address));
  if (!URL.canParse(masked)) return null; // the mask is in the name of the site
  const url = new URL(masked);
  return [url.href, url.origin + url.pathname, `${url.origin}/`].find((text) => text.length <= TEXT_MAX) ?? null;
}

function cleanEvent(raw: unknown): PageEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, text, method, url, status, ms } = raw as Record<string, unknown>;
  if (kind === "console" && typeof text === "string") {
    const clean = cutText(cleanText(cutText(text, RAW_MAX)), TEXT_MAX).trim();
    return clean ? { kind, text: clean } : null;
  }
  if (kind !== "request" || typeof method !== "string" || !/^[\w-]{1,20}$/.test(method) || typeof url !== "string") return null;
  const address = cleanAddress(url);
  return address === null
    ? null
    : {
        kind,
        method: method.toUpperCase(),
        url: address,
        status: Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599 ? (status as number) : null,
        ms: typeof ms === "number" && ms > 0 && ms < 1e9 ? Math.round(ms) : 0,
      };
}

/**
 * The last events, rebuilt field by field, masked and cut; everything else is dropped. The oldest
 * leave first when the whole is too long. The excerpts do not count there: adding them takes no event
 * away, only the last ones are kept. Cleaning twice changes nothing.
 */
export const cleanPageEvents = (raw: unknown): PageEvent[] => cleanAll(raw).map(({ event }) => event);

/** The same for what comes from the page, with the number that its script gave to each one: never for a note. The masking can make an excerpt longer: its limit counts here only. */
export const cleanShownEvents = (raw: unknown): ShownEvent[] => cleanAll(Array.isArray(raw) ? raw.map(withinLimit) : raw).map(({ event, id }) => (Number.isSafeInteger(id) ? { ...event, id: id as number } : event));

function withinLimit(item: unknown): unknown {
  const text: unknown = (item as { excerpt?: unknown } | null)?.excerpt;
  return typeof text === "string" && text.length > BODY_MAX ? { ...(item as object), excerpt: "" } : item;
}

function cleanAll(raw: unknown): { event: PageEvent; id: unknown }[] {
  if (!Array.isArray(raw)) return [];
  const kept: { event: PageEvent; id: unknown }[] = [];
  let room = TOTAL_MAX;
  let failed = 0;
  for (const item of raw.slice(-EVENTS_MAX).reverse()) {
    const event = cleanEvent(item);
    if (!event) continue;
    room -= renderPageEvents([event]).length;
    if (room < 0) break;
    // One without an excerpt counts too: it is among the last ones.
    if (event.kind === "request" && event.status !== null && event.status >= 400 && failed++ < EXCERPTS_MAX) {
      const excerpt = cleanExcerpt(item as { excerpt?: unknown });
      if (excerpt) event.excerpt = excerpt;
    }
    kept.unshift({ event, id: (item as { id?: unknown }).id });
  }
  return kept;
}

/**
 * The events that the person sees, with the excerpts read afterwards. Each one gets the excerpt of its
 * own number: other events may have come or left in between, and two can look the same. Numbers that
 * the page forged twice, or on another request, give none.
 */
export function withExcerpts(events: ShownEvent[], read: ShownEvent[]): ShownEvent[] {
  return events.map((event) => {
    if (event.kind !== "request" || event.id === undefined || events.filter(({ id }) => id === event.id).length > 1) return event;
    const [found, ...others] = read.filter(({ id }) => id === event.id);
    if (others.length > 0 || found?.kind !== "request" || !found.excerpt) return event;
    const same = found.method === event.method && found.url === event.url && found.status === event.status && found.ms === event.ms;
    return same ? { ...event, excerpt: found.excerpt } : event;
  });
}

/** One event. The lines after the first are indented: a text cannot imitate another event. */
export function describePageEvent(event: PageEvent, pageUrl?: string, failed = "failed"): string {
  if (event.kind === "console") return event.text.split("\n").map((line, i) => (i === 0 ? line : `    ${line.trim()}`)).join("\n");
  const url = new URL(event.url);
  const address = pageUrl && URL.canParse(pageUrl) && new URL(pageUrl).origin === url.origin ? url.pathname + url.search + url.hash : event.url;
  return [`${event.method} ${address} → ${event.status ?? failed} (${event.ms} ms)`, ...(event.excerpt?.split("\n").map((line) => `  ${line}`) ?? [])].join("\n");
}

/** The events for Claude, in two lists: "Console (2)", then "Network (1)". */
export function renderPageEvents(events: PageEvent[], pageUrl?: string): string {
  return ([["Console", "console"], ["Network", "request"]] as const)
    .map(([title, kind]) => [title, events.filter((event) => event.kind === kind)] as const)
    .filter(([, list]) => list.length > 0)
    .map(([title, list]) => [`${title} (${list.length})`, ...list.flatMap((event) => describePageEvent(event, pageUrl).split("\n")).map((line) => `  ${line}`)].join("\n"))
    .join("\n\n");
}

/** A site in development on this computer. */
export const isLocalHost = (hostname: string): boolean =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || hostname.endsWith(".localhost");
