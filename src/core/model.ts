// Format d'une annotation. Pur : ni Node, ni Chrome, ni fichier.

import type { SourceHint } from "./source-hint.ts";
import type { Stroke } from "./drawing.ts";
import { MASK, maskNamedValues, maskPath, maskSecrets, type MaskReason } from "./secrets.ts";
// Voir docs/conception.md pour le rôle de chaque champ.

type Brand<T, B extends string> = T & { readonly __brand: B };

export type AnnotationId = Brand<string, "AnnotationId">;
export type ScopeId = Brand<string, "ScopeId">;
export type IsoTime = Brand<string, "IsoTime">;
/** Adresse passée par redactUrl. */
export type PageUrl = Brand<string, "PageUrl">;
/** Origine + chemin : décide quelles annotations une page affiche. Dérivé, jamais stocké. */
export type PageKey = Brand<string, "PageKey">;

export interface Rect { x: number; y: number; width: number; height: number }
/** px CSS depuis le haut du document. */
export type PageRect = Brand<Rect, "PageRect">;
/** px CSS depuis le coin de la fenêtre. */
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
/** Auteur des notes créées par l'outil markspot_create_annotation. */
export const CLAUDE_DESKTOP: Author = { kind: "agent", id: "claude-desktop", name: "Claude Desktop" };

/**
 * D'où vient la note : l'extension, ou un client MCP de ce poste (Claude Desktop) quand
 * l'option « Claude Desktop peut envoyer des notes » est cochée.
 * Version hébergée : { kind: "hub-widget"; trust: "untrusted" }.
 */
export type Source = { kind: "extension"; trust: "owner" } | { kind: "mcp"; trust: "owner" };

export interface ElementAnchor {
  selector: string;
  tag: string;
  role: string | null;
  /** ANCHOR_TEXT_MAX caractères au plus, jamais lu dans un champ de formulaire. */
  text: string;
  attributes: Record<string, string>;
  styles: ComputedStyles;
  /** Fichier source lu dans la page en développement (Vue, Svelte, React). Donnée de la page. */
  sourceHint?: SourceHint | null;
}

export interface Mark {
  kind: "element" | "region";
  anchor: ElementAnchor;
  rect: PageRect;
  /** La zone relative à la boîte de l'ancre, pour replacer la pastille si la page bouge. */
  rectInAnchor: Rect;
  /** Traits dessinés sur le gros plan (déjà incrustés dans zone.png). */
  drawing?: Stroke[];
}

export interface Viewport {
  width: number;
  height: number;
  devicePixelRatio: number;
  scrollX: number;
  scrollY: number;
}

/** rect : la partie de la page que montre l'image, de taille nulle quand elle n'est pas connue. */
export interface CaptureMeta {
  rect: PageRect;
  width: number;
  height: number;
  /** Rectangles pleins peints par l'extension sur ce qui est sensible, en px de l'image. Absent : aucun. */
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
  /** Absent pour une note de Claude Desktop : la fenêtre de son navigateur n'est pas connue. */
  viewport?: Viewport;
  comment: string;
  /** Une capture par fichier <kind>.png. L'extension donne les deux ; Claude Desktop, aucune, une ou deux. */
  captures: Partial<Record<CaptureKind, CaptureMeta>>;
}

export interface Annotation extends NewAnnotation {
  schemaVersion: 1;
  /** Numéro de la pastille, donné par le propriétaire du stockage. */
  seq: number;
  /** Nombre de modifications du commentaire (absent = jamais modifié). */
  revision?: number;
  updatedAt?: IsoTime;
}

export interface Resolution {
  schemaVersion: 1;
  annotationId: AnnotationId;
  resolvedAt: IsoTime;
  author: Author;
  reply: string;
}

export interface Thread {
  annotation: Annotation;
  resolution: Resolution | null;
  /**
   * true : la note porte la signature d'un poste de la personne (src/store/integrity.ts). Absent ou
   * false : écrite avant la 0.6.0, ou déposée ou changée dans le dossier des notes.
   */
  verified?: boolean;
}
/** Le commentaire est-il celui de la personne ? Non pour un agent (Claude Desktop) et pour une note non signée. */
export const isUsersOwn = (thread: Thread): boolean => thread.verified === true && thread.annotation.author.kind === "user";
export type ThreadState = "open" | "resolved";
export const stateOf = (thread: Thread): ThreadState => (thread.resolution ? "resolved" : "open");

export function pageKeyOf(url: string): PageKey {
  const parsed = new URL(url);
  // Masqué comme dans la note : la page /reset/<jeton> retrouve ses notes.
  const masked = maskPath(parsed.pathname);
  const path = masked.length > 1 ? masked.replace(/\/+$/, "") : masked;
  return `${parsed.origin}${path}` as PageKey;
}

/**
 * Deux adresses du même site : même origine. Une page sans origine (file:, about:) n'a pas de
 * site : elle ne partage ses notes qu'avec elle-même.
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
 * Cette adresse est-elle sous ce préfixe ? « https://site.test » prend tout le site, mais ni
 * https://site.test.autre.example ni un autre port ; /app prend /app/x, pas /application.
 */
export function underUrl(prefix: string, url: string): boolean {
  try {
    const base = new URL(prefix).href.replace(/\/$/, "");
    const { href } = new URL(url);
    if (!href.startsWith(base)) return false;
    const next = href[base.length];
    return next === undefined || "/?#".includes(next) || (next === "&" && /[?#]/.test(base));
  } catch {
    return false; // pas une adresse complète : aucun site
  }
}

const SENSITIVE_PARAM = /token|key|code|secret|pass|pwd|session|auth|sig|jwt|otp/i;
/** Plus étroit que pour une adresse : data-key ou data-author aident à retrouver l'élément. */
const SENSITIVE_ATTRIBUTE = /token|secret|passw|pwd|jwt|csrf|nonce|session|signature|api-?key/i;

/** La valeur d'un attribut de la page, masquée si son nom annonce un secret (data-csrf-token) ou si elle en contient un. */
export const redactAttribute = (name: string, value: string): string =>
  SENSITIVE_ATTRIBUTE.test(name) ? MASK : maskNamedValues(maskSecrets(value));

/** Une adresse, complète ou non, trouvée dans la valeur d'un paramètre. Un autre texte ne perd que ses secrets connus. */
function maskAddress(value: string): string {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
    const masked = redactUrl(value);
    return masked === new URL(value).href ? value : masked;
  }
  const [, path = "", mark = "", pairs = ""] = /^([^?#]*)([?#]?)(.*)$/s.exec(value) ?? [];
  return maskPath(path) + mark + (mark && maskPairs(pairs));
}

/** Masque les valeurs sensibles d'une suite nom=valeur&…, sans toucher au reste. */
function maskPairs(pairs: string): string {
  return pairs
    .split("&")
    .map((pair) => {
      const cut = pair.indexOf("=");
      if (cut < 0) return pair;
      let name = pair.slice(0, cut);
      try {
        name = decodeURIComponent(name);
      } catch {
        // nom mal encodé : jugé tel quel
      }
      if (SENSITIVE_PARAM.test(name)) return `${pair.slice(0, cut)}=${encodeURIComponent(MASK)}`;
      // Une adresse passée dans un paramètre au nom neutre : ?next=%2Fcb%3Ftoken%3D…
      try {
        const value = decodeURIComponent(pair.slice(cut + 1));
        const masked = maskNamedValues(maskAddress(value));
        return masked === value ? pair : `${pair.slice(0, cut)}=${encodeURIComponent(masked)}`;
      } catch {
        return pair;
      }
    })
    .join("&");
}

/**
 * Retire l'identifiant et le mot de passe (https://nom:secret@site), et remplace la valeur des
 * paramètres qui ressemblent à un secret, dans la requête et dans le fragment, et les secrets
 * reconnus à leur forme, chemin compris (/reset/<jeton>). Le reste garde son écriture : un
 * préfixe d'adresse (markspot listen --url) correspond encore après le masquage.
 */
export function redactUrl(raw: string): PageUrl {
  const url = new URL(raw);
  url.username = "";
  url.password = "";
  const masked = (pairs: string) => maskPairs(maskSecrets(pairs, encodeURIComponent(MASK)));
  const path = maskPath(url.pathname);
  if (path !== url.pathname) url.pathname = path;
  if (url.search) url.search = masked(url.search.slice(1));
  if (url.hash) url.hash = masked(maskPath(url.hash.slice(1)));
  return url.toString() as PageUrl;
}
