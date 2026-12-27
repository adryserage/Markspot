// Works out what assistive technologies get from an element: the browser's own tree needs the "debugger"
// permission. What a person typed or chose in a field is never read. Runs in the page.

import {
  MAX_NEIGHBORS,
  cleanAccessibility,
  contrastOf,
  implicitRole,
  isSolid,
  isTelling,
  layOn,
  namedByText,
  parseColor,
  pixelsOf,
  requiredRatio,
  writtenRole,
  type Accessibility,
  type Color,
  type Contrast,
  type NameSource,
  type Neighbor,
  type Reason,
  type Role,
  type State,
} from "../../../src/core/accessibility.ts";
import { splitList } from "../../../src/core/style-origin.ts";
import { redactAttribute } from "../../../src/core/model.ts";
import { shadowOf } from "./masks.ts";
import { MAX_CHARS, MAX_NODES, inField, isField, isNativeField, maskedTexts, outerOf, withoutEnd } from "./page-text.ts";

// ---------------------------------------------------------------- role

const SECTIONS = "article, aside, nav, section, [role=article], [role=complementary], [role=navigation], [role=region]";

/** Did its author name it? A name that comes from its text does not count. */
const isNamed = (element: Element) => ["aria-label", "title"].some((name) => element.getAttribute(name)?.trim()) || references(element).length > 0;

export function roleOf(element: Element): { role: Role | null; implicit: boolean } {
  const tag = element.localName;
  const focusable = ((element as HTMLElement).tabIndex >= 0 || element.hasAttribute("tabindex")) && !element.matches(":disabled");
  const written = writtenRole(element.getAttribute("role"), !focusable && !element.hasAttribute("aria-label") && !element.hasAttribute("aria-labelledby"));
  if (written) return { role: written, implicit: false };
  const outer = element.parentElement;
  const table = /^(?:t[dhr]|thead|tbody|tfoot)$/.test(tag) ? element.closest("table") : null;
  const scope = element.getAttribute("scope");
  const input = tag === "input" ? (element as HTMLInputElement) : null;
  const select = tag === "select" ? (element as HTMLSelectElement) : null;
  const role = implicitRole({
    tag,
    type: input?.type ?? "",
    href: element.hasAttribute("href") || element.hasAttribute("xlink:href"),
    emptyAlt: element.getAttribute("alt")?.trim() === "" && !focusable,
    list: Boolean(input?.list),
    listbox: select !== null && (select.multiple || select.size > 1),
    named: isNamed(element),
    inSection: Boolean(outer?.closest(SECTIONS)),
    inMain: Boolean(outer?.closest("main, [role=main]")),
    inList: tag === "li" && outer !== null && roleOf(outer).role === "list",
    table: table && roleOf(table).role,
    rowHeader: tag === "th" && (/^row/i.test(scope ?? "") || (!scope && Boolean(outer?.querySelector(":scope > td")))),
  });
  return { role, implicit: true };
}

// ---------------------------------------------------------------- name

/** Nothing in them is shown as text. */
const SILENT = new Set(["script", "style", "noscript", "template", "iframe", "object", "video", "audio", "canvas", "title", "desc", "defs", "symbol", "metadata", "meter", "progress"]);
/** The inputs whose value is a label written by the page: nobody types it. */
const LABEL_INPUTS = new Set(["submit", "reset", "button"]);
const VALUELESS_INPUTS = new Set([...LABEL_INPUTS, "checkbox", "radio", "image", "hidden"]);

function references(element: Element): Element[] {
  const root = element.getRootNode() as Document | ShadowRoot;
  const ids = element.getAttribute("aria-labelledby")?.slice(0, MAX_CHARS).split(/\s+/) ?? [];
  return ids.flatMap((id) => (id && root.getElementById?.(id)) || []);
}

/** The text of an attribute without its secrets, "" when there is none. */
function attribute(element: Element, name: string): string {
  const value = element.getAttribute(name) ?? "";
  return redactAttribute(name, value.length > MAX_CHARS ? withoutEnd(value.slice(0, MAX_CHARS)) : value).trim();
}
/** The first children of an element, without a copy of a long list. */
function* firstOf<T>(list: Iterable<T>): Generator<T> {
  let left = MAX_NODES;
  for (const one of list) {
    if (left-- <= 0) return;
    yield one;
  }
}
function childNamed(element: Element, tag: string): Element | undefined {
  for (const child of firstOf(element.children)) if (child.localName === tag) return child;
  return undefined;
}

/** text: null when what makes the name is in a field. */
interface Reading { text: string | null }

/** The text of these elements, as a screen reader puts it together. inside: without their own aria-label. named: the field they name, not a part of its own name. */
function readText(elements: Iterable<Element>, { inside = false, named }: { inside?: boolean; named?: Element } = {}): Reading {
  /** Texts of the page, and texts of attributes already masked. */
  const pieces: Array<Text | string> = [];
  let [nodes, chars, withheld] = [0, 0, false];
  const isFull = () => nodes >= MAX_NODES || chars >= MAX_CHARS;
  const add = (piece: Text | string) => {
    pieces.push(piece);
    chars += piece.length;
  };

  /** hidden: aria-labelledby can point to an element that is not shown, all of it then counts. follow: a reference is not followed from another one. */
  function visit(element: Element, hidden: boolean, follow: boolean) {
    if (element === named || SILENT.has(element.localName)) return;
    const style = getComputedStyle(element);
    if (!hidden && (style.display === "none" || element.getAttribute("aria-hidden") === "true")) return;
    const shown = hidden || style.visibility === "visible";
    if (isField(element)) {
      const type = element.localName === "input" ? (element as HTMLInputElement).type : "";
      if (!shown) return;
      if (LABEL_INPUTS.has(type)) add(` ${attribute(element, "value")} `);
      else if (!VALUELESS_INPUTS.has(type)) withheld = true;
      return;
    }
    const gap = /^(?:inline|contents)/.test(style.display) ? "" : " ";
    add(gap);
    // A hidden element gives no name, but something inside it can be shown again.
    if (!shown || !visitName(element, follow)) visitInside(element, hidden, follow, shown);
    add(gap);
  }

  /** The name that its attributes or its <title> give to an element inside, if any. */
  function visitName(element: Element, follow: boolean): boolean {
    const targets = follow ? references(element) : [];
    if (targets.length > 0) {
      for (const target of targets) visitReference(target);
      return true;
    }
    const label = attribute(element, "aria-label") || (element.localName === "img" ? attribute(element, "alt") || attribute(element, "title") : "");
    if (label) add(label);
    const title = !label && element.localName === "svg" ? childNamed(element, "title") : undefined;
    if (title) visitInside(title, true, false, true);
    return Boolean(label || title);
  }

  function visitInside(element: Element, hidden: boolean, follow: boolean, shown: boolean) {
    const slotted = element.localName === "slot" ? (element as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
    for (const node of slotted.length > 0 ? slotted : (shadowOf(element) ?? element).childNodes) {
      if (isFull()) return;
      nodes++;
      if (node.nodeType === Node.ELEMENT_NODE) visit(node as Element, hidden, follow);
      else if (shown && node.nodeType === Node.TEXT_NODE) add(node as Text);
    }
  }

  function visitReference(target: Element) {
    if (isFull()) return;
    nodes++;
    add(" ");
    // A part of a field is what a person chose: a <span> in an <option>.
    const outer = outerOf(target);
    if (outer && inField(outer)) withheld = true;
    else visit(target, !target.checkVisibility({ visibilityProperty: true }) || target.closest("[aria-hidden=true]") !== null, false);
    add(" ");
  }

  for (const element of elements) {
    if (isFull()) break;
    if (!inside) visitReference(element);
    else if (inField(element)) withheld = true;
    else visitInside(element, false, true, true);
  }

  const masked = maskedTexts(pieces.filter((piece) => typeof piece !== "string"));
  const joined = pieces.map((piece) => (typeof piece === "string" ? piece : masked.get(piece)!)).join("");
  const text = (isFull() ? withoutEnd(joined) : joined).trim();
  return { text: text || (withheld ? null : "") };
}

const LABELABLE = new Set(["input", "textarea", "select", "button", "meter", "progress", "output"]);

/** What gives its name to an element without aria-label: a tag of its own, or an attribute. */
function nativeName(element: Element): [from: NameSource, reading: Reading] | null {
  const tag = element.localName;
  const type = tag === "input" ? (element as HTMLInputElement).type : "";
  if (LABELABLE.has(tag)) {
    const reading = readText((element as HTMLInputElement).labels ?? [], { named: element });
    if (reading.text !== "") return ["label", reading];
  }
  if (LABEL_INPUTS.has(type)) {
    if (attribute(element, "value")) return ["value", { text: attribute(element, "value") }];
    // "Submit", in the language of the browser.
    if (type !== "button" && !element.hasAttribute("value")) return ["browser", { text: null }];
  }
  if (tag === "img" || tag === "area" || type === "image") {
    if (attribute(element, "alt")) return ["alt", { text: attribute(element, "alt") }];
    if (type === "image" && !attribute(element, "title")) return ["browser", { text: null }];
  }
  const [from, title] = ({ fieldset: ["legend", "legend"], table: ["caption", "caption"], figure: ["figcaption", "figcaption"], svg: ["svg-title", "title"] } as const)[tag] ?? [];
  const child = title && childNamed(element, title);
  const reading = child && from ? readText([child], { inside: true }) : null;
  return reading && from && reading.text !== "" ? [from, reading] : null;
}

/** The accessible name and what gives it. name: null with a source when it is not kept, or not known. */
export function nameOf(element: Element): { name: string | null; nameFrom: NameSource | null } {
  const pointed = references(element);
  const reading = pointed.length > 0 ? readText(pointed) : null;
  if (reading && reading.text !== "") return { name: reading.text, nameFrom: "aria-labelledby" };
  const label = attribute(element, "aria-label");
  if (label) return { name: label, nameFrom: "aria-label" };
  const native = nativeName(element);
  if (native) return { name: native[1].text, nameFrom: native[0] };
  if ((namedByText(roleOf(element).role) || element.localName === "summary") && element.localName !== "input") {
    const { text } = readText([element], { inside: true });
    if (text !== "") return { name: text, nameFrom: "text" };
  }
  for (const from of ["title", "placeholder"] as const) {
    if (from === "placeholder" && !["input", "textarea"].includes(element.localName)) continue;
    if (attribute(element, from)) return { name: attribute(element, from), nameFrom: from };
  }
  return { name: null, nameFrom: null };
}

// ---------------------------------------------------------------- states and neighbors

function statesOf(element: Element): State[] {
  const states: State[] = [];
  const says = (name: string, value: string) => element.getAttribute(name)?.trim().toLowerCase() === value;
  if (element.matches(":disabled") || says("aria-disabled", "true")) states.push("disabled");
  const details = element.localName === "summary" ? element.parentElement : element;
  if (details?.localName === "details") states.push(details.hasAttribute("open") ? "expanded" : "collapsed");
  else if (says("aria-expanded", "true")) states.push("expanded");
  else if (says("aria-expanded", "false")) states.push("collapsed");
  const box = element.matches("input[type=checkbox], input[type=radio]") ? (element as HTMLInputElement) : null;
  if (box?.indeterminate ? box.type === "checkbox" : says("aria-checked", "mixed") && !box) states.push("partly checked");
  else if (box ? box.checked : says("aria-checked", "true")) states.push("checked");
  else if (box || says("aria-checked", "false")) states.push("not checked");
  return states;
}

function neighbor(element: Element): Neighbor[] {
  const { role } = roleOf(element);
  return isTelling(role) ? [{ role, name: nameOf(element).name }] : [];
}

function ancestorsOf(element: Element): Neighbor[] {
  const found: Neighbor[] = [];
  for (let at = outerOf(element); at && at.localName !== "body" && at.localName !== "html" && found.length < MAX_NEIGHBORS; at = outerOf(at)) found.unshift(...neighbor(at));
  return found;
}

function childrenOf(element: Element): Neighbor[] {
  const found: Neighbor[] = [];
  for (const child of firstOf(element.children)) {
    if (found.length >= MAX_NEIGHBORS) break;
    if (child.getAttribute("aria-hidden") !== "true" && child.checkVisibility({ visibilityProperty: true })) found.push(...neighbor(child));
  }
  return found;
}

// ---------------------------------------------------------------- contrast

const SVG = "http://www.w3.org/2000/svg";
const HOST = "markspot-overlay";
const MAX_LINES = 5;
/** Reading a box is quick: this is a few hundredths of a second. */
const MAX_BOXES = 20_000;
/** They paint something of their own. */
const PICTURES = new Set(["img", "video", "canvas", "iframe", "embed", "object"]);

/** The browser reads the forms that parseColor does not (oklch, lab, color-mix): no pixel is drawn. */
function colorReader(): (text: string) => Color | null {
  let brush: CanvasRenderingContext2D | null | undefined;
  return (text) => {
    const read = parseColor(text);
    if (read) return read;
    brush ??= document.createElement("canvas").getContext("2d");
    if (!brush) return null;
    brush.fillStyle = "#010203";
    brush.fillStyle = `color(from ${text} srgb r g b / alpha)`;
    return brush.fillStyle === "#010203" ? null : parseColor(String(brush.fillStyle));
  };
}

interface Shown { holder: Element; rects: DOMRect[] }

/** The element that holds the text, with the box of each line: the marked element, or the only one inside it that has a text. */
function textIn(element: Element): Shown | Reason {
  const shown = (holder: Element, nodes: Node[]): Shown | null => {
    if (!holder.checkVisibility({ visibilityProperty: true })) return null;
    const rects = nodes.flatMap((node) => {
      const range = holder.ownerDocument.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
    });
    return rects.length > 0 ? { holder, rects } : null;
  };
  const written = (holder: Element) => [...firstOf(holder.childNodes)].filter((node) => node.nodeType === Node.TEXT_NODE && /\S/.test((node as Text).data));

  if (isNativeField(element)) {
    const { type } = element as HTMLInputElement;
    if (!LABEL_INPUTS.has(type)) return "field";
    return attribute(element, "value") || (type !== "button" && !element.hasAttribute("value")) ? { holder: element, rects: [element.getBoundingClientRect()] } : "none";
  }
  const own = written(element);
  if (own.length > 0) return shown(element, own) ?? "hidden";
  let read = 0;
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT, (node) =>
    read++ >= MAX_NODES ? NodeFilter.FILTER_ACCEPT :
    SILENT.has((node as Element).localName) || isNativeField(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  let found: Shown | null = null;
  let missing: Reason = shadowOf(element) ? "shadow" : "none";
  while (walker.nextNode()) {
    if (read > MAX_NODES) return "size";
    const holder = walker.currentNode as Element;
    if (shadowOf(holder)) missing = "shadow";
    const nodes = written(holder);
    if (nodes.length === 0) continue;
    const one = shown(holder, nodes);
    if (one && found) return "several";
    found = one ?? found;
    if (missing === "none") missing = "hidden";
  }
  return found ?? missing;
}

/** The part of a box that a parent with overflow leaves visible. */
function cut(rect: DOMRect, by: DOMRect): DOMRect {
  const [left, top] = [Math.max(rect.left, by.left), Math.max(rect.top, by.top)];
  return new DOMRect(left, top, Math.max(0, Math.min(rect.right, by.right) - left), Math.max(0, Math.min(rect.bottom, by.bottom) - top));
}
const isSeen = (rect: DOMRect) => rect.width > 1 && rect.height > 1;
const touches = (a: DOMRect, b: DOMRect) => isSeen(cut(a, b));

function measure(element: Element): Contrast {
  const text = textIn(element);
  if (typeof text === "string") return { reason: text };
  const { holder } = text;
  if (holder.getRootNode() !== holder.ownerDocument) return { reason: "shadow" };
  if (holder.namespaceURI === SVG) return { reason: "color" }; // painted by fill, not by color
  const read = colorReader();
  const own = getComputedStyle(holder);
  const ink = read(own.getPropertyValue("-webkit-text-fill-color") || own.color);
  if (!ink) return { reason: "color" };

  const isPainted = (style: CSSStyleDeclaration) => style.backgroundImage !== "none" || read(style.backgroundColor)?.[3] !== 0;
  /** A wide shadow inside the box covers the background; a thin one is a border. */
  const isShaded = (style: CSSStyleDeclaration) => splitList(style.boxShadow).some((shadow) => /\binset\b/.test(shadow) && (shadow.match(/-?[\d.]+(?=px)/g) ?? []).some((n) => Math.abs(Number(n)) > 3));
  /** The size of the borders, the outline and the shadows of a pseudo-element is not measured: any of them can be behind the text. */
  const isDrawn = (style: CSSStyleDeclaration) =>
    isPainted(style) || style.boxShadow !== "none" || style.backdropFilter !== "none" || style.borderImageSource !== "none" ||
    ["border-top", "border-right", "border-bottom", "border-left", "outline"].some((line) => {
      const value = (what: string) => style.getPropertyValue(`${line}-${what}`);
      return value("style") !== "none" && parseFloat(value("width")) > 0 && read(value("color"))?.[3] !== 0;
    });
  const paintsAround = (layer: Element) =>
    ["::before", "::after"].some((pseudo) => {
      const style = getComputedStyle(layer, pseudo);
      return style.content !== "none" && style.content !== "normal" && style.display !== "none" && style.opacity !== "0" && (isDrawn(style) || style.content.includes("url("));
    });
  const html = holder.ownerDocument.documentElement;
  // The background of the page is that of <html>, or else that of <body>: it fills the window, whatever their boxes.
  const page = isPainted(getComputedStyle(html)) ? html : holder.ownerDocument.body;

  // The line box is higher than the letters.
  const size = parseFloat(own.fontSize);
  let rects = text.rects.slice(0, 100).map(({ x, y, width, height }) => {
    const inset = Math.min(height, size) * 0.2;
    return new DOMRect(x, y + inset, width, height - 2 * inset);
  });
  let pixels = pixelsOf(ink);
  let ground: Element | null = null;
  let seen = ink[3];
  for (let layer: Element | null = holder; layer; layer = layer.parentElement) {
    const style = getComputedStyle(layer);
    if (style.display === "contents") continue;
    const opacity = Number(style.opacity);
    if (style.filter !== "none" || style.mixBlendMode !== "normal" || style.maskImage !== "none" || (layer === html && opacity < 1)) return { reason: "effect" };
    const box = layer.getBoundingClientRect();
    if (layer !== html && layer !== page && (style.overflowX !== "visible" || style.overflowY !== "visible")) rects = rects.map((rect) => cut(rect, box)).filter(isSeen);
    let color: Color = [0, 0, 0, 0];
    if (!isSolid(pixels)) {
      ground = null;
      if (shadowOf(layer)) return { reason: "shadow" };
      if (style.backdropFilter !== "none" || isShaded(style)) return { reason: "effect" };
      if (style.backgroundClip.includes("text")) return { reason: "clip" };
      if (paintsAround(layer)) return { reason: "pseudo" };
      if (layer !== page) {
        if (style.backgroundImage !== "none") return { reason: "image" };
        const own = read(style.backgroundColor);
        if (!own) return { reason: "color" };
        if (own[3] > 0 && own[3] < 1) return { reason: "translucent" };
        // An inline element has a box for each line.
        const boxes = [...layer.getClientRects()];
        if (own[3] === 1 && !rects.every((r) => boxes.some((b) => r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1))) return { reason: "outside" };
        color = own;
        if (own[3] === 1) ground = layer;
      }
    }
    pixels = layOn(pixels, color, opacity);
    seen *= opacity;
  }
  rects = rects.map((rect) => cut(rect, new DOMRect(0, 0, innerWidth, innerHeight))).filter(isSeen).slice(0, MAX_LINES);
  if (seen === 0 || rects.length === 0) return { reason: "hidden" };

  if (!isSolid(pixels)) {
    ground = null;
    const style = getComputedStyle(page);
    if (style.backgroundImage !== "none") return { reason: "image" };
    const color = read(style.backgroundColor);
    if (!color) return { reason: "color" };
    if (color[3] > 0 && color[3] < 1) return { reason: "translucent" };
    const scheme = getComputedStyle(html).colorScheme;
    const asked = scheme === "normal" ? (holder.ownerDocument.querySelector('meta[name="color-scheme" i]')?.getAttribute("content") ?? "") : scheme;
    if (color[3] === 0 && /dark/i.test(asked) && !(/light/i.test(asked) && matchMedia("(prefers-color-scheme: light)").matches)) return { reason: "scheme" };
    pixels = layOn(pixels, color);
  }

  // Something else at the same place: under the text, or over it.
  /** Does the border of this element, thick enough, go under the text? */
  const isEdged = (other: Element, style: CSSStyleDeclaration) => {
    const box = other.getBoundingClientRect();
    const [top, right, bottom, left] = ["top", "right", "bottom", "left"].map((side) => (style.getPropertyValue(`border-${side}-style`) === "none" || read(style.getPropertyValue(`border-${side}-color`))?.[3] === 0 ? 0 : parseFloat(style.getPropertyValue(`border-${side}-width`)))) as [number, number, number, number];
    const edges = [new DOMRect(box.x, box.y, box.width, top), new DOMRect(box.x, box.bottom - bottom, box.width, bottom), new DOMRect(box.x, box.y, left, box.height), new DOMRect(box.right - right, box.y, right, box.height)];
    return edges.some((edge) => rects.some((rect) => touches(rect, edge)));
  };
  const isForeign = (other: Element) => {
    if (other.localName === HOST || other.contains(holder)) return false;
    if (!other.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    if (PICTURES.has(other.localName) || other.namespaceURI === SVG || shadowOf(other) !== null) return true;
    const style = getComputedStyle(other);
    return isPainted(style) || isShaded(style) || style.backdropFilter !== "none" || isEdged(other, style) || paintsAround(other);
  };
  for (const { left, right, top, height } of rects) {
    for (const x of [left + 1, (left + right) / 2, right - 1]) {
      for (const other of holder.ownerDocument.elementsFromPoint(x, top + height / 2)) {
        if (other === ground) break;
        if (isForeign(other)) return { reason: "overlap" };
      }
    }
  }
  // elementsFromPoint does not give the elements that let the clicks through, such as a decoration: they are
  // looked for in the whole page. One that is under the background counts too: which one is over is not known.
  let left = MAX_BOXES;
  const walker = holder.ownerDocument.createTreeWalker(html, NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    if (left-- <= 0) return { reason: "size" };
    const other = walker.currentNode as Element;
    const box = other.getBoundingClientRect();
    if (rects.some((rect) => touches(rect, box)) && getComputedStyle(other).pointerEvents === "none" && isForeign(other)) return { reason: "overlap" };
  }
  return contrastOf(pixels, requiredRatio(size, Number(own.fontWeight)));
}

/** Undefined when it cannot be worked out, whatever the reason: the note is saved without it. */
export function accessibilityOf(element: Element): Accessibility | undefined {
  try {
    return cleanAccessibility({ ...roleOf(element), ...nameOf(element), states: statesOf(element), contrast: measure(element), ancestors: ancestorsOf(element), children: childrenOf(element) });
  } catch {
    return undefined;
  }
}
