// Format of an annotation. Pure: no Node, no Chrome, no file.

import type { Accessibility } from "./accessibility.ts";
import type { PageEvent } from "./page-events.ts";
import type { FileChange } from "./changes.ts";
import type { SourceHint } from "./source-hint.ts";
import type { ScreenStyles } from "./screens.ts";
import type { StyleOrigin } from "./style-origin.ts";
import type { Stroke } from "./drawing.ts";
import type { Step } from "./steps.ts";
import { MASK, maskBearer, maskNamedValues, maskPath, maskSecrets, type MaskReason } from "./secrets.ts";
// See docs/conception.md for the role of each field.

type Brand<T, B extends string> = T & { readonly __brand: B };

export type AnnotationId = Brand<string, "AnnotationId">;
export type ScopeId = Brand<string, "ScopeId">;
export type IsoTime = Brand<string, "IsoTime">;
/** Address passed through redactUrl. */
type PageUrl = Brand<string, "PageUrl">;
/** Origin + path: decides which annotations a page shows. Derived, never stored. */
type PageKey = Brand<string, "PageKey">;

export interface Rect { x: number; y: number; width: number; height: number }
/** CSS px from the top of the document. */
export type PageRect = Brand<Rect, "PageRect">;
/** CSS px from the corner of the window. */
export type ViewportRect = Brand<Rect, "ViewportRect">;

export const LOCAL_SCOPE = "local" as ScopeId;
export const ANCHOR_TEXT_MAX = 80;
/** Attributes of the marked element that a note keeps, and the cuts of their names, of their values and of the styles. */
export const ATTRIBUTES_MAX = 40;
export const ATTRIBUTE_NAME_MAX = 60;
export const VALUE_MAX = 200;

/** What to fix first, in this order. */
export const PRIORITIES = ["blocker", "normal", "polish"] as const;
export type Priority = (typeof PRIORITIES)[number];
/** A note without a priority is normal: an older one, or one whose priority was not chosen. */
export const priorityOf = ({ priority }: { priority?: Priority }): Priority => priority ?? "normal";
/** The field to write in a note: "normal" is never written. */
export const priorityField = (priority: Priority | undefined): { priority?: Priority } => (priority && priority !== "normal" ? { priority } : {});

export const STYLE_PROPS = [
  "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align",
  "color", "background-color", "border", "border-radius", "box-shadow", "opacity",
  "display", "position", "width", "height", "margin", "padding", "gap",
  "flex-direction", "justify-content", "align-items", "overflow", "z-index",
] as const;
export type ComputedStyles = Record<(typeof STYLE_PROPS)[number], string>;

export type Author =
  | { kind: "user"; id: string; name: string }
  | { kind: "agent"; id: string; name: string };

export const LOCAL_USER: Author = { kind: "user", id: "local", name: "local" };
/** Author of the notes created by the markspot_create_annotation tool. */
export const CLAUDE_DESKTOP: Author = { kind: "agent", id: "claude-desktop", name: "Claude Desktop" };
/** The same, when the MCP client is a Claude Code session. */
export const CLAUDE_CODE: Author = { kind: "agent", id: "claude-code", name: "Claude Code" };
/** Codex, as the author of a note it prepared or of a reply. */
export const CODEX: Author = { kind: "agent", id: "codex", name: "Codex" };

/**
 * Where the note comes from: the extension, or an MCP client on this computer (Claude Desktop, Claude Code) when
 * the "Claude Desktop and Claude Code can send notes" option is checked.
 * Hosted version: { kind: "hub-widget"; trust: "untrusted" }.
 */
type Source = { kind: "extension"; trust: "owner" } | { kind: "mcp"; trust: "owner" };

export interface ElementAnchor {
  selector: string;
  tag: string;
  role: string | null;
  /** ANCHOR_TEXT_MAX characters at most, never read from a form field. */
  text: string;
  attributes: Record<string, string>;
  styles: ComputedStyles;
  /** Source file read in the page in development (Vue, Svelte, React). Page data. */
  sourceHint?: SourceHint | null;
  /** Where the styles are written: declaration, var() chain, selector, file. Page data. */
  styleOrigins?: StyleOrigin[];
  /** What changes at other screen sizes, when the person asked for it. Page data. */
  screens?: ScreenStyles[];
  /** Role, name, states, contrast and neighbors, worked out in the page. Page data. */
  accessibility?: Accessibility;
}

export interface Mark {
  kind: "element" | "region";
  anchor: ElementAnchor;
  rect: PageRect;
  /** The area relative to the anchor's box, to put the pin back in place if the page moves. */
  rectInAnchor: Rect;
  /** Strokes drawn on the close-up (already merged into zone.png). */
  drawing?: Stroke[];
}

export interface Viewport {
  width: number;
  height: number;
  devicePixelRatio: number;
  scrollX: number;
  scrollY: number;
}

/** rect: the part of the page that the image shows, of zero size when it is not known. */
export interface CaptureMeta {
  rect: PageRect;
  width: number;
  height: number;
  /** Solid rectangles painted by the extension over what is sensitive, in image px. Absent: none. */
  redactions?: Redaction[];
}
export interface Redaction { rect: Rect; reason: MaskReason }
export const CAPTURE_KINDS = ["zone", "context"] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export interface NewAnnotation {
  id: AnnotationId;
  scope: ScopeId;
  createdAt: IsoTime;
  author: Author;
  source: Source;
  page: { url: PageUrl; title: string };
  mark: Mark;
  /** Absent for a note from Claude Desktop or Claude Code: its browser's window is not known. */
  viewport?: Viewport;
  comment: string;
  /** Absent: normal (priorityOf). */
  priority?: Priority;
  /** One screenshot per <kind>.png file. The extension gives both; Claude Desktop and Claude Code, none, one or two. */
  captures: Partial<Record<CaptureKind, CaptureMeta>>;
  /** Console errors and failed requests that the person attached. Page data. */
  events?: PageEvent[];
  /** How to get to the problem, as the person recorded it. No typed value. Names and addresses are page data. */
  steps?: Step[];
  /** The person asks to undo this fix: a note, and the resolution whose diff was on screen. Such a request cannot be edited. */
  undoes?: { id: AnnotationId; resolvedAt: IsoTime };
}

export interface Annotation extends NewAnnotation {
  schemaVersion: 1;
  /** Number of the pin, given by the owner of the storage. */
  seq: number;
  /** Number of edits of the comment (absent = never edited). */
  revision?: number;
  updatedAt?: IsoTime;
}

/** The session that fixed a note, as "Send to" knows it. dir: fingerprint of its folder. */
export interface ProjectRef { name: string; host: string; dir: string }

export interface Resolution {
  schemaVersion: 1;
  annotationId: AnnotationId;
  resolvedAt: IsoTime;
  author: Author;
  reply: string;
  /** The files Claude changed, and its project. Kept only with a valid signature (signResolution). */
  changes?: FileChange[];
  project?: ProjectRef;
}

/** A message after the original comment, one file each: an answer from Claude, then a reply from the person, and so on. */
export interface Turn {
  schemaVersion: 1;
  /** ULID: names the screenshots of the message, and lets a replayed reply be recognized. */
  id: string;
  annotationId: AnnotationId;
  /** Place in the thread, from 1: the name of the file. */
  n: number;
  at: IsoTime;
  author: Author;
  text: string;
  /** What the element looked like when the person replied. */
  captures?: Partial<Record<CaptureKind, CaptureMeta>>;
  /** As in Thread. */
  verified?: boolean;
}

export interface Thread {
  annotation: Annotation;
  resolution: Resolution | null;
  /**
   * The messages after the comment, oldest first, without the copy of the answer still in resolution: the thread
   * reads comment, turns, resolution. Absent: from a local program that does not know threads.
   */
  turns?: Turn[];
  /** The oldest messages left out because the thread did not fit in a frame to the extension. */
  omittedTurns?: number;
  /** A file of the thread is there but could not be read: a message is missing, and it may be the last one. */
  incompleteTurns?: true;
  /**
   * true: the note carries the signature of one of the person's computers (src/store/integrity.ts). Absent or
   * false: written before 0.6.0, or dropped or changed in the notes folder.
   */
  verified?: boolean;
}
/** Is the comment the person's own? No for an agent (Claude Desktop, Claude Code, Codex) and for an unsigned note. */
export const isUsersOwn = (thread: Thread): boolean => thread.verified === true && thread.annotation.author.kind === "user";
/** Is every message the person's own, or Claude's as this person's computers wrote it, with none missing? What a session that acts without asking needs. */
export const isWhollyTrusted = (thread: Thread): boolean =>
  isUsersOwn(thread) && !thread.incompleteTurns && (thread.turns ?? []).every((turn, i) => turn.verified === true && turn.n === i + 1);
/** The comment, the thread, and Claude's answer still in place. What the person says when resolving by hand is not a message. */
export const messageCount = ({ turns = [], resolution }: Thread): number => 1 + turns.length + (resolution?.author.kind === "agent" ? 1 : 0);
/** Id of the author the extension shows for an unsigned message of a person: it is still the last word of the thread. */
export const UNSIGNED_ID = "unsigned";
/** The person's last message starts with "?": Claude answers it and changes no file. */
export function isQuestion({ annotation, turns = [] }: Pick<Thread, "annotation" | "turns">): boolean {
  const last = turns.findLast(({ author }) => author.kind === "user" || author.id === UNSIGNED_ID)?.text ?? annotation.comment;
  return last.trimStart().startsWith("?");
}
export type ThreadState = "open" | "resolved";
export const stateOf = (thread: Thread): ThreadState => (thread.resolution ? "resolved" : "open");

export function pageKeyOf(url: string): PageKey {
  const parsed = new URL(url);
  // Masked as in the note: the /reset/<token> page finds its notes again.
  const masked = maskPath(parsed.pathname);
  const path = masked.length > 1 ? masked.replace(/(?<!\/)\/+$/, "") : masked;
  return `${parsed.origin}${path}` as PageKey;
}

/**
 * Two addresses of the same site: same origin. A page without an origin (file:, about:) has no
 * site: it shares its notes only with itself.
 */
export function sameSite(a: string | undefined, b: string | undefined): boolean {
  try {
    const [first, second] = [new URL(a ?? ""), new URL(b ?? "")];
    if (first.origin !== second.origin || first.protocol !== second.protocol) return false;
    return first.origin !== "null" || first.pathname === second.pathname;
  } catch {
    return false;
  }
}

/**
 * Is this address under this prefix? "https://site.test" takes the whole site, but neither
 * https://site.test.other.example nor another port; /app takes /app/x, not /application.
 */
export function underUrl(prefix: string, url: string): boolean {
  try {
    const base = new URL(prefix).href.replace(/\/$/, "");
    const { href } = new URL(url);
    if (!href.startsWith(base)) return false;
    const next = href[base.length];
    return next === undefined || "/?#".includes(next) || (next === "&" && /[?#]/.test(base));
  } catch {
    return false; // not a complete address: no site
  }
}

const SENSITIVE_PARAM = /token|key|code|secret|pass|pwd|session|auth|sig|jwt|otp|credential/i;
/** pin as a word of its own (pin, user_pin, userPin, userPIN, PIN): neither shipping, SHIPPING, spinner nor pinned. */
const PIN_PARAM = /(?<![A-Za-z])pin(?![a-z])|(?<![A-Z])PIN(?![A-Z])|(?<![A-Z])Pin(?![a-z])/;
/** Does the name of a parameter announce a secret? Read as the server reads it: %63ode is code, even encoded twice. */
function isSensitiveParam(raw: string): boolean {
  let name = raw;
  for (let i = 0, next = decodeLoosely(name); i < MAX_NESTING && next !== name; i++, next = decodeLoosely(name)) name = next;
  return SENSITIVE_PARAM.test(name) || PIN_PARAM.test(name);
}
/** Narrower than for an address: data-key or data-author help to find the element again. */
const SENSITIVE_ATTRIBUTE = /token|secret|passw|pwd|jwt|csrf|nonce|session|signature|api-?key/i;

/** The value of an attribute from the page, masked if its name announces a secret (data-csrf-token) or if it contains one. */
export const redactAttribute = (name: string, value: string): string =>
  SENSITIVE_ATTRIBUTE.test(name) ? MASK : maskNamedValues(maskSecrets(value));

/** Addresses inside addresses: beyond this, the value is masked without being read. */
const MAX_NESTING = 10;

/** An address, complete or not, found in the value of a parameter. Any other text loses only its known secrets. */
function maskAddress(value: string, depth: number): string {
  if (depth > MAX_NESTING) return MASK;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) && URL.canParse(value)) {
    const masked = redactAt(value, depth);
    return masked === new URL(value).href ? value : masked;
  }
  const [, path = "", mark = "", pairs = ""] = /^([^?#]*)([?#]?)(.*)$/s.exec(value) ?? [];
  return maskPath(path) + mark + (mark && maskPairs(pairs, depth));
}

/** decodeURIComponent that leaves a badly encoded part as it is, instead of giving up on the whole text. */
const decodeLoosely = (text: string): string =>
  text.replace(/(?:%[\da-f]{2})+/gi, (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part.replace(/%[0-7][\da-f]/gi, (ascii) => decodeURIComponent(ascii));
    }
  });

/** Masks the sensitive values of a name=value&… sequence, without touching the rest. */
function maskPairs(pairs: string, depth: number): string {
  return pairs
    .split("&")
    .map((pair) => {
      const cut = pair.indexOf("=");
      if (cut < 0) return pair;
      if (isSensitiveParam(pair.slice(0, cut))) return `${pair.slice(0, cut)}=${encodeURIComponent(MASK)}`;
      // A pair behind a ";", found before the decoding: a "&" that was encoded belongs to its value.
      const raw = maskHiddenPairs(pair.slice(cut + 1));
      // An address passed in a parameter with a neutral name: ?next=%2Fcb%3Ftoken%3D…
      const value = decodeLoosely(raw);
      const masked = maskNamedValues(maskAddress(value, depth + 1));
      return `${pair.slice(0, cut)}=${masked === value ? raw : encodeURIComponent(masked)}`;
    })
    .join("&");
}

/** A separator of parameters that maskPairs does not split on: ";", or encoded, even twice, or as in JSON (\u0026). */
const ENCODED_MARK = "%(?:25)*(?:3f|26|23|3b|3d)";
const PAIR_START = new RegExp(`(?:[?&;#]|%(?:25)*(?:3f|26|23|3b)|\\\\u0026)((?:(?!${ENCODED_MARK})[\\w.[\\]%-]){1,200})(?:=|%((?:25)*)3d)`, "gi");
/**
 * The value of a pair, by the number of times its "=" was encoded. It ends at a space or at a "&"
 * encoded as often or less: one encoded more is part of the value (password=ab%26cd). Between
 * quotes, it can hold spaces, and quotes behind a backslash; the quotes themselves can be behind one, as in JSON.
 */
const PAIR_VALUES = Array.from({ length: MAX_NESTING + 1 }, (_, level) =>
  new RegExp(`(\\\\{0,8}["'\`])[^\\n]{0,1000}?(?<!\\\\)\\1(?!\\w)|(["'\`])[^\\n]{0,1000}?\\2(?!\\w)|(?:${level === 0 ? "" : `(?!%(?:25){0,${level - 1}}26)`}[^\\s&])+`, "iy"));
export function maskHiddenPairs(address: string): string {
  let [masked, done] = ["", 0];
  for (const start of address.matchAll(PAIR_START)) {
    const from = start.index + start[0].length;
    if (from < done || !isSensitiveParam(start[1]!)) continue;
    const value = PAIR_VALUES[start[2] === undefined ? 0 : Math.min(start[2].length / 2 + 1, MAX_NESTING)]!;
    value.lastIndex = from;
    if (!value.test(address)) continue;
    masked += address.slice(done, from) + encodeURIComponent(MASK);
    done = value.lastIndex;
  }
  return masked + address.slice(done);
}

/** A Slack token (xoxb-…) of 15 characters is the shortest of the known shapes. */
const SHORTEST_SECRET = 15;
/** A path of a text, without what follows it: "/reset/<token>:48:21)" or "/reset/<token>.". */
function maskTextPath(piece: string): string {
  // Most words: shorter than any known secret, and without a path, which could hold a one-time page.
  if (piece.length < SHORTEST_SECRET && !piece.includes("/")) return piece;
  const end = /(?::\d{1,9}){0,2}[).,;:]{0,5}$/.exec(piece)!.index;
  return maskAddress(piece.slice(0, end), 0) + piece.slice(end);
}

/**
 * A free text (message, stack) without its secrets: known shapes, named values, bearer tokens and,
 * in what looks like an address or a query, the same as redactUrl.
 */
export const redactText = (text: string): string =>
  maskNamedValues(
    maskHiddenPairs(
      // encodeURIComponent refuses half of a surrogate pair.
      // First of all: a value between quotes would be cut at its first space.
      maskBearer(maskHiddenPairs(maskSecrets(text.replace(/\p{Surrogate}/gu, "\ufffd"))))
        // An address followed by ":" or "." does not always parse: its password goes first.
        .replace(/(:\/\/|(?<![\w/.-])\/\/)[^\s/?#"`<>]*@/g, "$1")
        // A quote ends a path but not a query, where it can be part of a value.
        .replace(/(?:[^\s"'`<>([{?#][^\s"'`<>?#]*)?[?#]\S*|[^\s"'`<>([{?#][^\s"'`<>?#]*/g, (piece) =>
          /[?#]/.test(piece) ? maskAddress(piece, 0) : piece.includes("=") && piece.includes("&") ? maskPairs(piece, 0) : maskTextPath(piece),
        ),
    ),
  );

/**
 * Removes the user name and the password (https://name:secret@site), and replaces the value of
 * parameters that look like a secret, in the query and in the fragment, and the secrets
 * recognized by their shape, path included (/reset/<token>). The rest keeps its spelling: an
 * address prefix (markspot listen --url) still matches after masking.
 */
export const redactUrl = (raw: string): PageUrl => redactAt(raw, 0);

function redactAt(raw: string, depth: number): PageUrl {
  const url = new URL(raw);
  url.username = "";
  url.password = "";
  const masked = (pairs: string) => maskPairs(maskSecrets(pairs, encodeURIComponent(MASK)), depth);
  const path = maskPath(url.pathname);
  if (path !== url.pathname) url.pathname = path;
  // With the mark: assigned without it, "##x" would lose a "#".
  if (url.search) url.search = `?${masked(url.search.slice(1))}`;
  if (url.hash) url.hash = `#${masked(maskPath(url.hash.slice(1)))}`;
  return url.toString() as PageUrl;
}

/** The first max characters. Never half an emoji at the end: alone, that half is not valid text for the program that reads it. */
export const cutText = (text: string, max: number): string => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
