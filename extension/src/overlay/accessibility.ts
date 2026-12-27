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
import { redactAttribute } from "../../../src/core/model.ts";
import { MASK } from "../../../src/core/secrets.ts";
import { shadowOf } from "./masks.ts";
import { pageSecrets } from "./page-text.ts";

/** Beyond this, the end of a text is not read. */
const MAX_NODES = 1000;
const MAX_CHARS = 10_000;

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

/** Never read: they hold what a person typed or chose. */
const FIELDS = new Set(["input", "textarea", "select", "option", "optgroup", "datalist"]);
const FIELD_ROLES = new Set<Role | null>(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider"]);
/** Nothing in them is shown as text. */
const SILENT = new Set(["script", "style", "noscript", "template", "iframe", "object", "video", "audio", "canvas", "title", "desc", "defs", "symbol", "metadata", "meter", "progress"]);
/** The inputs whose value is a label written by the page: nobody types it. */
const LABEL_INPUTS = new Set(["submit", "reset", "button"]);
const VALUELESS_INPUTS = new Set([...LABEL_INPUTS, "checkbox", "radio", "image", "hidden"]);

const isEditable = (element: Element) => (element as HTMLElement).isContentEditable === true;
const isField = (element: Element) => FIELDS.has(element.localName) || isEditable(element) || FIELD_ROLES.has(writtenRole(element.getAttribute("role"), true));

function references(element: Element): Element[] {
  const root = element.getRootNode() as Document | ShadowRoot;
  const ids = element.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
  return ids.flatMap((id) => (id && root.getElementById?.(id)) || []);
}

/** The text of an attribute without its secrets, "" when there is none. */
const attribute = (element: Element, name: string) => redactAttribute(name, element.getAttribute(name) ?? "").trim();
const childNamed = (element: Element, tag: string) => [...element.children].find((child) => child.localName === tag);

/** text: null when what makes the name is in a field. */
interface Reading { text: string | null }

/** The text of these elements, as a screen reader puts it together. inside: without their own aria-label. named: the field they name, not a part of its own name. */
function readText(elements: Element[], { inside = false, named }: { inside?: boolean; named?: Element } = {}): Reading {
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
    nodes++;
    if (element === named || SILENT.has(element.localName)) return;
    if (isField(element)) {
      const type = element.localName === "input" ? (element as HTMLInputElement).type : "";
      if (LABEL_INPUTS.has(type)) add(` ${attribute(element, "value")} `);
      else if (!VALUELESS_INPUTS.has(type)) withheld = true;
      return;
    }
    const style = getComputedStyle(element);
    if (!hidden && (style.display === "none" || element.getAttribute("aria-hidden") === "true")) return;
    const gap = /^(?:inline|contents)/.test(style.display) ? "" : " ";
    add(gap);
    const targets = follow ? references(element) : [];
    const svgTitle = element.localName === "svg" ? childNamed(element, "title") : undefined;
    const label = attribute(element, "aria-label") || (element.localName === "img" ? attribute(element, "alt") || attribute(element, "title") : "");
    if (targets.length > 0) for (const target of targets) visitReference(target);
    else if (label) add(label);
    else if (svgTitle) for (const node of svgTitle.childNodes) addText(node);
    else visitInside(element, hidden, follow, hidden || style.visibility === "visible");
    add(gap);
  }

  const addText = (node: Node) => node.nodeType === Node.TEXT_NODE && add(node as Text);

  function visitInside(element: Element, hidden: boolean, follow: boolean, shown: boolean) {
    const slotted = element.localName === "slot" ? (element as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
    for (const node of slotted.length > 0 ? slotted : (shadowOf(element) ?? element).childNodes) {
      if (isFull()) return;
      if (node.nodeType === Node.ELEMENT_NODE) visit(node as Element, hidden, follow);
      else if (shown) addText(node);
    }
  }

  function visitReference(target: Element) {
    add(" ");
    visit(target, !target.checkVisibility({ visibilityProperty: true }) || target.closest("[aria-hidden=true]") !== null, false);
    add(" ");
  }

  for (const element of elements) {
    if (!inside) visitReference(element);
    else if (isEditable(element)) withheld = true;
    else visitInside(element, false, true, true);
  }

  // A secret can be cut between several elements: it is looked for in all of them together, then taken out piece by piece.
  const texts = pieces.filter((piece) => typeof piece !== "string");
  const letters = new Map(texts.map((node) => [node, node.data.split("")]));
  for (const { parts } of pageSecrets(texts)) {
    for (const [i, { node, from, to }] of parts.entries()) letters.get(node)!.fill("", from, to).splice(from, 1, i === 0 ? MASK : "");
  }
  const joined = pieces.map((piece) => (typeof piece === "string" ? piece : letters.get(piece)!.join(""))).join("");
  // Where the reading stopped, the last word may be the start of a secret that no longer has its shape.
  const text = (isFull() ? joined.replace(/\S+$/, "…") : joined).trim();
  return { text: text || (withheld ? null : "") };
}

const LABELABLE = new Set(["input", "textarea", "select", "button", "meter", "progress", "output"]);

/** What gives its name to an element without aria-label: a tag of its own, or an attribute. */
function nativeName(element: Element): [from: NameSource, reading: Reading] | null {
  const tag = element.localName;
  const type = tag === "input" ? (element as HTMLInputElement).type : "";
  if (LABELABLE.has(tag)) {
    const reading = readText([...((element as HTMLInputElement).labels ?? [])], { named: element });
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
  if (element.localName === "option") return { name: null, nameFrom: "text" };
  if ((namedByText(roleOf(element).role) || element.localName === "summary") && !FIELDS.has(element.localName)) {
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

const outerOf = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null;

function ancestorsOf(element: Element): Neighbor[] {
  const found: Neighbor[] = [];
  for (let at = outerOf(element); at && at.localName !== "body" && at.localName !== "html" && found.length < MAX_NEIGHBORS; at = outerOf(at)) found.unshift(...neighbor(at));
  return found;
}

function childrenOf(element: Element): Neighbor[] {
  const found: Neighbor[] = [];
  for (const child of [...element.children].slice(0, MAX_NODES)) {
    if (found.length >= MAX_NEIGHBORS) break;
    if (!SILENT.has(child.localName) && child.getAttribute("aria-hidden") !== "true" && child.checkVisibility({ visibilityProperty: true })) found.push(...neighbor(child));
  }
  return found;
}

// ---------------------------------------------------------------- contrast

const SVG = "http://www.w3.org/2000/svg";
const HOST = "markspot-overlay";
const MAX_LINES = 5;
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
  const written = (holder: Element) => [...holder.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && /\S/.test((node as Text).data));

  if (FIELDS.has(element.localName)) {
    const { type } = element as HTMLInputElement;
    if (!LABEL_INPUTS.has(type)) return "field";
    return attribute(element, "value") || (type !== "button" && !element.hasAttribute("value")) ? { holder: element, rects: [element.getBoundingClientRect()] } : "none";
  }
  const own = written(element);
  if (own.length > 0) return shown(element, own) ?? "hidden";
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT, (node) =>
    SILENT.has((node as Element).localName) || FIELDS.has((node as Element).localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  let found: Shown | null = null;
  let missing: Reason = shadowOf(element) ? "shadow" : "none";
  for (let read = 0; walker.nextNode(); read++) {
    if (read >= MAX_NODES) return "several";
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
  const paintsAround = (layer: Element) =>
    ["::before", "::after"].some((pseudo) => {
      const style = getComputedStyle(layer, pseudo);
      return style.content !== "none" && style.content !== "normal" && style.display !== "none" && style.opacity !== "0" && (isPainted(style) || style.content.includes("url("));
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
  const layers: Element[] = [];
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
      layers.push(layer);
      if (shadowOf(layer)) return { reason: "shadow" };
      if (style.backdropFilter !== "none") return { reason: "effect" };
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
  const isForeign = (other: Element) => {
    if (other.localName === HOST || other.contains(holder)) return false;
    if (!other.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    return PICTURES.has(other.localName) || other.namespaceURI === SVG || shadowOf(other) !== null || isPainted(getComputedStyle(other)) || paintsAround(other);
  };
  for (const { left, right, top, height } of rects) {
    for (const x of [left + 1, (left + right) / 2, right - 1]) {
      for (const other of holder.ownerDocument.elementsFromPoint(x, top + height / 2)) {
        if (other === ground) break;
        if (isForeign(other)) return { reason: "overlap" };
      }
    }
  }
  // elementsFromPoint does not give the elements that let the clicks through, such as a decoration.
  let left = MAX_NODES;
  for (const layer of layers) {
    for (const other of layer.children) {
      if (left-- <= 0) break;
      if (getComputedStyle(other).pointerEvents === "none" && rects.some((rect) => touches(rect, other.getBoundingClientRect())) && isForeign(other)) return { reason: "overlap" };
    }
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
