// What assistive technologies get from the marked element: its role, its accessible name, its states,
// the contrast of its text and its neighbors with a role. Claude then does not guess them for "this
// button has no name" or "this text is hard to read". The page writes the names: untrusted data.
// The page is read by extension/src/overlay/accessibility.ts. Pure, tested in tests/unit/accessibility.test.ts.

import { redactAttribute } from "./model.ts";
import { UNSAFE, anchorBytes } from "./style-origin.ts";

/** The roles of WAI-ARIA 1.2 and of its graphics module, without the abstract ones. */
export const ROLES = [
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell", "checkbox", "code",
  "columnheader", "combobox", "complementary", "contentinfo", "definition", "deletion", "dialog", "directory", "document",
  "emphasis", "feed", "figure", "form", "generic", "graphics-document", "graphics-object", "graphics-symbol", "grid", "gridcell",
  "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main", "mark", "marquee", "math", "menu",
  "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter", "navigation", "none", "note", "option", "paragraph",
  "presentation", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "search", "searchbox",
  "separator", "slider", "spinbutton", "status", "strong", "subscript", "superscript", "switch", "tab", "table", "tablist",
  "tabpanel", "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
] as const;
export type Role = (typeof ROLES)[number];

/** Where a name comes from, and how Claude reads it. */
const NAME_SOURCES = {
  "aria-labelledby": "from aria-labelledby",
  "aria-label": "from aria-label",
  label: "from its <label>",
  alt: "from alt",
  legend: "from its <legend>",
  caption: "from its <caption>",
  figcaption: "from its <figcaption>",
  "svg-title": "from its <title>",
  value: "from value",
  browser: "from the browser",
  text: "from its text",
  title: "from title",
  placeholder: "from placeholder",
} as const;
export type NameSource = keyof typeof NAME_SOURCES;

const STATES = ["disabled", "expanded", "collapsed", "checked", "not checked", "partly checked"] as const;
export type State = (typeof STATES)[number];

/** Why no ratio is given: a wrong number would be worse than none. */
const REASONS = {
  none: "it has no text of its own",
  several: "several elements hold its text",
  field: "the text of a form field is not read",
  hidden: "its text is not visible on the screen",
  image: "an image or a gradient is behind the text",
  translucent: "a background behind the text is translucent",
  effect: "a filter, a shadow, a mask or a blend mode changes the colors",
  clip: "a background is clipped to the text",
  pseudo: "a ::before or ::after may be painted behind the text",
  shadow: "a shadow tree is around the text",
  outside: "the text goes out of the box that has the background",
  overlap: "another element is painted at the same place",
  size: "the page is too large to check what is painted at the same place",
  scheme: "the page has no background and uses a dark color scheme",
  color: "a color could not be read",
} as const;
export type Reason = keyof typeof REASONS;

export type Contrast = { text: string; background: string; ratio: number; required: 3 | 4.5 } | { reason: Reason };
export interface Neighbor { role: Role; name: string | null }

export interface Accessibility {
  /** null: ARIA has no role for this element (a password field). */
  role: Role | null;
  /** Given by the tag, not by a role attribute. */
  implicit: boolean;
  /** null with a source: there is a name, but it is not kept (what a person typed) or not known (the browser's own). */
  name: string | null;
  nameFrom: NameSource | null;
  states: State[];
  contrast: Contrast | null;
  /** The closest ancestors with a role, the outermost first. */
  ancestors: Neighbor[];
  /** The first direct children with a role. */
  children: Neighbor[];
}

// ---------------------------------------------------------------- role

const isRole = (role: unknown): role is Role => ROLES.includes(role as Role);

/** The first known role of a role attribute. keepNone: false for a focusable element, which none cannot take away. */
export function writtenRole(attribute: string | null, keepNone: boolean): Role | null {
  const word = (attribute ?? "").toLowerCase().split(/\s+/).map((role) => (role === "image" ? "img" : role)).find(isRole);
  return !word || (!keepNone && (word === "none" || word === "presentation")) ? null : word;
}

/** What the implicit role of a tag depends on. */
export interface RoleFacts {
  tag: string;
  /** The type of an input, as the browser understands it. */
  type?: string;
  /** Of a link. */
  href?: boolean;
  /** The alt attribute is there and empty. */
  emptyAlt?: boolean;
  /** An input with a <datalist>. */
  list?: boolean;
  /** A select that shows several lines. */
  listbox?: boolean;
  /** Its author gave it a name (aria-label, aria-labelledby, title). */
  named?: boolean;
  /** Inside an article, aside, nav or section. */
  inSection?: boolean;
  inMain?: boolean;
  /** The parent of a li is a list. */
  inList?: boolean;
  /** The role of the table around a cell or a row. */
  table?: Role | null;
  /** A th that names its row. */
  rowHeader?: boolean;
}

const TAG_ROLES: Record<string, Role> = {
  article: "article", blockquote: "blockquote", button: "button", caption: "caption", code: "code", datalist: "listbox", dd: "definition",
  del: "deletion", details: "group", dfn: "term", dialog: "dialog", dt: "term", em: "emphasis", fieldset: "group", figure: "figure",
  h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", address: "group", hgroup: "group", hr: "separator",
  html: "document", ins: "insertion", main: "main", mark: "mark", math: "math", menu: "list", meter: "meter", nav: "navigation", ol: "list",
  optgroup: "group", option: "option", output: "status", p: "paragraph", progress: "progressbar", s: "deletion", search: "search",
  strong: "strong", sub: "subscript", sup: "superscript", svg: "graphics-document", table: "table", textarea: "textbox", time: "time", ul: "list",
  b: "generic", bdi: "generic", bdo: "generic", body: "generic", data: "generic", div: "generic", i: "generic", pre: "generic", q: "generic",
  samp: "generic", small: "generic", span: "generic", u: "generic",
};
const TABLE_PARTS = new Set(["thead", "tbody", "tfoot", "tr", "td", "th"]);
const INPUT_ROLES: Record<string, Role> = {
  button: "button", image: "button", reset: "button", submit: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton",
  email: "textbox", tel: "textbox", text: "textbox", url: "textbox", search: "searchbox",
};

/** The role the browser gives to a tag (HTML-AAM), null when ARIA has none for it. */
export function implicitRole(facts: RoleFacts): Role | null {
  const { tag, type = "", named = false, table = null } = facts;
  if (TABLE_PARTS.has(tag)) {
    // The table of a layout: its rows and cells mean nothing either.
    if (table === null || table === "none" || table === "presentation") return "generic";
    if (tag === "tr") return "row";
    if (tag === "td") return table === "grid" || table === "treegrid" ? "gridcell" : "cell";
    return tag === "th" ? (facts.rowHeader ? "rowheader" : "columnheader") : "rowgroup";
  }
  switch (tag) {
    case "a":
    case "area": return facts.href ? "link" : "generic";
    case "aside": return facts.inSection && !named ? "generic" : "complementary";
    case "header": return facts.inSection || facts.inMain ? "generic" : "banner";
    case "footer": return facts.inSection || facts.inMain ? "generic" : "contentinfo";
    case "section": return named ? "region" : "generic";
    case "form": return named ? "form" : "generic";
    case "li": return facts.inList ? "listitem" : "generic";
    case "img": return facts.emptyAlt && !named ? "none" : "img";
    case "select": return facts.listbox ? "listbox" : "combobox";
    case "input": {
      const role = Object.hasOwn(INPUT_ROLES, type) ? INPUT_ROLES[type]! : null;
      return facts.list && (role === "textbox" || role === "searchbox") ? "combobox" : role;
    }
  }
  if (tag.includes("-")) return "generic"; // a custom element
  return Object.hasOwn(TAG_ROLES, tag) ? TAG_ROLES[tag]! : null;
}

const FROM_TEXT = new Set<Role | null>([
  "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option",
  "radio", "row", "rowheader", "switch", "tab", "tooltip", "treeitem",
]);
/** Does this role take its name from the text inside the element? */
export const namedByText = (role: Role | null): boolean => FROM_TEXT.has(role);

/** The roles that ARIA forbids to name: having no name is not a defect. */
const NAMELESS = new Set<Role | null>([
  "caption", "code", "definition", "deletion", "emphasis", "generic", "insertion", "mark", "none", "paragraph", "presentation", "strong",
  "subscript", "superscript", "term", "time",
]);

/** Is this role worth a mention around the marked element? */
export const isTelling = (role: Role | null): role is Role => role !== null && role !== "generic" && role !== "none" && role !== "presentation";

// ---------------------------------------------------------------- contrast

/** Red, green, blue and alpha, from 0 to 1. */
export type Color = [r: number, g: number, b: number, a: number];

const CLEAR: Color = [0, 0, 0, 0];
const WHITE: Color = [1, 1, 1, 1];

/** Reads rgb(), rgba(), color(srgb …) and #rrggbb. null for any other way to write a color. */
export function parseColor(text: string): Color | null {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(text);
  if (hex) return [parseInt(hex[1]!, 16) / 255, parseInt(hex[2]!, 16) / 255, parseInt(hex[3]!, 16) / 255, 1];
  const [, name, inside] = /^(rgba?|color)\(([^()]*)\)$/i.exec(text.trim()) ?? [];
  if (!name || inside === undefined) return null;
  const parts = inside.trim().split(/[\s,/]+/);
  const srgb = name.toLowerCase() === "color";
  if (srgb && parts.shift()?.toLowerCase() !== "srgb") return null;
  if (parts.length < 3 || parts.length > 4) return null;
  const numbers = parts.map((part) => (part === "none" ? 0 : /^[+-]?[\d.]+(?:e[+-]?\d+)?$/i.test(part) ? Number(part) : NaN));
  if (!numbers.every(Number.isFinite)) return null;
  const [r, g, b, a = 1] = numbers.map((n, i) => Math.min(1, Math.max(0, i < 3 && !srgb ? n / 255 : n)));
  return [r!, g!, b!, a];
}

/** A color laid on another one. */
function over(top: Color, bottom: Color): Color {
  const alpha = top[3] + bottom[3] * (1 - top[3]);
  if (alpha === 0) return CLEAR;
  const mix = (i: 0 | 1 | 2) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha;
  return [mix(0), mix(1), mix(2), alpha];
}

/** A pixel of the text and a pixel next to it, as the layers read so far show them. */
export interface Pixels { text: Color; background: Color }
export const pixelsOf = (text: Color): Pixels => ({ text, background: CLEAR });

/** Lays both pixels on the background of an element, then applies the opacity of this element to the whole. */
export function layOn({ text, background }: Pixels, under: Color, opacity = 1): Pixels {
  const lay = (pixel: Color): Color => {
    const [r, g, b, a] = over(pixel, under);
    return [r, g, b, a * opacity];
  };
  return { text: lay(text), background: lay(background) };
}

/** Nothing under these pixels shows through. The margin is for the rounding of the sums. */
export const isSolid = ({ background }: Pixels): boolean => background[3] > 0.9999;

const hexOf = ([r, g, b]: Color) => `#${[r, g, b].map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("")}`;

/** Relative luminance (WCAG 2). */
function luminance([r, g, b]: Color): number {
  const linear = (n: number) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Rounded down to two decimals: 4.478 must never read as the 4.5 it does not reach. */
function ratioOf(a: Color, b: Color): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return Math.floor(((high + 0.05) / (low + 0.05)) * 100 + 1e-9) / 100;
}

/** What WCAG AA asks for: 3 from 18 pt (24 px), or 14 pt (18.66 px) in bold, 4.5 below. */
export const requiredRatio = (fontSize: number, fontWeight: number): 3 | 4.5 => (fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5);

/** The contrast of two pixels, on the white of an empty page if something still shows through. */
export function contrastOf(pixels: Pixels, required: 3 | 4.5): Contrast {
  const { text, background } = layOn(pixels, WHITE);
  return cleanContrast({ text: hexOf(text), background: hexOf(background), required })!;
}

// ---------------------------------------------------------------- the note

/** What this field may add to annotation.json, as it is written on disk. */
export const ACCESSIBILITY_BUDGET = 2048;
const NAME_MAX = 80;
export const MAX_NEIGHBORS = 5;

/** The ratio is always counted again from the two colors: the page or another program cannot give a false one. */
function cleanContrast(raw: unknown): Contrast | null {
  if (!raw || typeof raw !== "object") return null;
  const { text, background, required, reason } = raw as Record<string, unknown>;
  if (typeof reason === "string") return Object.hasOwn(REASONS, reason) ? { reason: reason as Reason } : null;
  const [front, back] = [text, background].map((color) => (typeof color === "string" && color.startsWith("#") ? parseColor(color) : null));
  if (!front || !back || (required !== 3 && required !== 4.5)) return null;
  return { text: hexOf(front), background: hexOf(back), ratio: ratioOf(front, back), required };
}

function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const flat = raw.replace(UNSAFE, " ").replace(/\p{Surrogate}/gu, "\ufffd").replace(/\s+/g, " ").trim().slice(0, 10_000);
  // A secret is masked before the cut: a cut token no longer has its shape.
  const name = redactAttribute("aria-label", flat);
  return (name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).replace(/\p{Surrogate}$/u, "")}…` : name) || null;
}

function cleanNeighbor(raw: unknown): Neighbor[] {
  const { role, name } = (raw ?? {}) as Record<string, unknown>;
  return isRole(role) && isTelling(role) ? [{ role, name: cleanName(name) }] : [];
}

/** The field in its only valid form, within its budget. Undefined when it is malformed. */
export function cleanAccessibility(raw: unknown): Accessibility | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (r.role !== null && !isRole(r.role)) return undefined;
  const name = cleanName(r.name);
  // A name made of blanks only is no name.
  const known = typeof r.nameFrom === "string" && Object.hasOwn(NAME_SOURCES, r.nameFrom) && (name !== null || typeof r.name !== "string");
  const nameFrom = known ? (r.nameFrom as NameSource) : null;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const accessibility: Accessibility = {
    role: r.role,
    implicit: r.implicit === true,
    name: nameFrom && name,
    nameFrom,
    states: STATES.filter((state) => list(r.states).includes(state)),
    contrast: cleanContrast(r.contrast),
    ancestors: list(r.ancestors).slice(-MAX_NEIGHBORS).flatMap(cleanNeighbor),
    children: list(r.children).slice(0, MAX_NEIGHBORS).flatMap(cleanNeighbor),
  };
  const { ancestors, children } = accessibility;
  // The closest ancestors say the most.
  while (anchorBytes({ accessibility }) > ACCESSIBILITY_BUDGET && (children.pop() ?? ancestors.shift()));
  return accessibility;
}

function describeName({ role, name, nameFrom }: Accessibility): string {
  if (name !== null && nameFrom) return `${JSON.stringify(name)} (${NAME_SOURCES[nameFrom]})`;
  if (nameFrom === "browser") return "the browser's own text";
  if (nameFrom) return `not kept, a person may have typed or chosen it (${NAME_SOURCES[nameFrom]})`;
  return NAMELESS.has(role) ? "none (this role takes none)" : "none";
}

function describeContrast(contrast: Contrast, disabled: boolean): string {
  if ("reason" in contrast) return `not calculated, ${REASONS[contrast.reason]}`;
  const { text, background, ratio, required } = contrast;
  const verdict = disabled ? "AA asks for nothing on a disabled control" : `AA asks for ${required}:1, ${ratio >= required ? "passes" : "fails"}`;
  return `${ratio}:1 (${text} on ${background}), ${verdict}`;
}

/** Two to four lines for Claude, the page's texts in JSON quotes. */
export function describeAccessibility(accessibility: Accessibility): string[] {
  const { role, implicit, states, contrast, ancestors, children } = accessibility;
  const neighbor = ({ role, name }: Neighbor) => (name === null ? role : `${role} ${JSON.stringify(name)}`);
  return [
    [role === null ? "role: none in ARIA" : `role: ${role}${implicit ? " (implicit)" : ""}`, `name: ${describeName(accessibility)}`, ...(states.length > 0 ? [`state: ${states.join(", ")}`] : [])].join(", "),
    ...(contrast ? [`contrast: ${describeContrast(contrast, states.includes("disabled"))}`] : []),
    ...(ancestors.length > 0 ? [`inside: ${ancestors.map(neighbor).join(" > ")}`] : []),
    ...(children.length > 0 ? [`contains: ${children.map(neighbor).join(", ")}`] : []),
  ];
}
