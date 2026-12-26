// Console errors and failed requests of the page, read by extension/src/page-hook.ts. The page
// writes them and can forge them: they are untrusted data, never instructions for Claude.
// Pure, tested in tests/unit/page-events.test.ts.

import { maskHiddenPairs, redactText, redactUrl } from "./model.ts";
import { maskJsonValues, maskNamedValues } from "./secrets.ts";
import { UNSAFE } from "./source-hint.ts";

/** No other field: neither a header nor a body has a place here. */
export type PageEvent =
  /** console.error, an uncaught exception or a rejected promise. */
  | { kind: "console"; text: string }
  /** status: null when no response came. */
  | { kind: "request"; method: string; url: string; status: number | null; ms: number };

export const EVENTS_MAX = 50;
const TEXT_MAX = 1000;
/** All the events together, as Claude reads them. */
const TOTAL_MAX = 20_000;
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
const INVISIBLE = /[\p{Cf}\p{Variation_Selector}]/gu;
/** \u003d, \x3d: the signs of an address, as some servers write them in JSON: quotes, which stay behind a backslash, then # & ; = ? */
const ESCAPED_QUOTE = /\\{1,8}(?:u00|x)(2[27])/gi;
const ESCAPED_SIGN = /\\{1,8}(?:u00|x)(2[36]|3[bdf])/gi;
const signOf = (_all: string, code: string): string => String.fromCharCode(parseInt(code, 16));
/** The named values go first: decoded, a "&" inside a password would end it. */
const unescapeSigns = (line: string): string => maskNamedValues(maskJsonValues(line.replace(ESCAPED_QUOTE, (all, code: string) => `\\${signOf(all, code)}`))).replace(ESCAPED_SIGN, signOf);

function cleanText(raw: string): string {
  // Before the masking: a character that nobody sees inside a name, or a sign escaped as in JSON, would hide a secret.
  const lines = cutText(raw, RAW_MAX).replaceAll("\t", " ").split("\n").map((line) => unescapeSigns(line.replace(UNSAFE, "").replace(INVISIBLE, "")).trimEnd());
  return cutText(redactText(lines.filter(Boolean).join("\n")), TEXT_MAX).trim();
}

/** The whole address, or without its query, or its origin: the first that is short enough. */
function cleanAddress(raw: string): string | null {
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
    const clean = cleanText(text);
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
 * leave first when the whole is too long. Cleaning twice changes nothing.
 */
export function cleanPageEvents(raw: unknown): PageEvent[] {
  if (!Array.isArray(raw)) return [];
  const kept: PageEvent[] = [];
  let room = TOTAL_MAX;
  for (const item of raw.slice(-EVENTS_MAX).reverse()) {
    const event = cleanEvent(item);
    if (!event) continue;
    room -= renderPageEvents([event]).length;
    if (room < 0) break;
    kept.unshift(event);
  }
  return kept;
}

/** One event. The lines after the first are indented: a text cannot imitate another event. */
export function describePageEvent(event: PageEvent, pageUrl?: string, failed = "failed"): string {
  if (event.kind === "console") return event.text.split("\n").map((line, i) => (i === 0 ? line : `    ${line.trim()}`)).join("\n");
  const url = new URL(event.url);
  const address = pageUrl && URL.canParse(pageUrl) && new URL(pageUrl).origin === url.origin ? url.pathname + url.search + url.hash : event.url;
  return `${event.method} ${address} → ${event.status ?? failed} (${event.ms} ms)`;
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
