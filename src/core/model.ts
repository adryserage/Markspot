// Format of an annotation. Pure: no Node, no Chrome, no file.

import type { FileChange } from "./changes.ts";
import type { SourceHint } from "./source-hint.ts";
import type { StyleOrigin } from "./style-origin.ts";
import type { Stroke } from "./drawing.ts";
import { MASK, maskNamedValues, maskPath, maskSecrets, type MaskReason } from "./secrets.ts";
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
export const COMMENT_MAX = 4000;
export const ANCHOR_TEXT_MAX = 80;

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
  /** One screenshot per <kind>.png file. The extension gives both; Claude Desktop and Claude Code, none, one or two. */
  captures: Partial<Record<CaptureKind, CaptureMeta>>;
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

export interface Thread {
  annotation: Annotation;
  resolution: Resolution | null;
  /**
   * true: the note carries the signature of one of the person's computers (src/store/integrity.ts). Absent or
   * false: written before 0.6.0, or dropped or changed in the notes folder.
   */
  verified?: boolean;
}
/** Is the comment the person's own? No for an agent (Claude Desktop, Claude Code, Codex) and for an unsigned note. */
export const isUsersOwn = (thread: Thread): boolean => thread.verified === true && thread.annotation.author.kind === "user";
export type ThreadState = "open" | "resolved";
export const stateOf = (thread: Thread): ThreadState => (thread.resolution ? "resolved" : "open");

export function pageKeyOf(url: string): PageKey {
  const parsed = new URL(url);
  // Masked as in the note: the /reset/<token> page finds its notes again.
  const masked = maskPath(parsed.pathname);
  const path = masked.length > 1 ? masked.replace(/\/+$/, "") : masked;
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

const SENSITIVE_PARAM = /token|key|code|secret|pass|pwd|session|auth|sig|jwt|otp/i;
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
      if (SENSITIVE_PARAM.test(decodeLoosely(pair.slice(0, cut)))) return `${pair.slice(0, cut)}=${encodeURIComponent(MASK)}`;
      // An address passed in a parameter with a neutral name: ?next=%2Fcb%3Ftoken%3D…
      const value = decodeLoosely(pair.slice(cut + 1));
      const masked = maskNamedValues(maskAddress(value, depth + 1));
      return masked === value ? pair : `${pair.slice(0, cut)}=${encodeURIComponent(masked)}`;
    })
    .join("&");
}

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
