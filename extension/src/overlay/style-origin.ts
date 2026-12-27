// Finds in the page's style sheets the declaration behind each style of the note. Runs in the page.
// A sheet of another origin cannot be read: the styles it sets keep their computed value alone.

import { nonEmptyStyles } from "../../../src/core/markdown.ts";
import type { ComputedStyles } from "../../../src/core/model.ts";
import {
  INLINE,
  cleanStyleOrigins,
  compareCascade,
  compareLists,
  logicalName,
  longhandsOf,
  nestSelector,
  replaceScope,
  resolveVars,
  shorthandsOf,
  specificity,
  splitList,
  type Lookup,
  type StyleOrigin,
  type Weight,
} from "../../../src/core/style-origin.ts";

/** Beyond this, the page would wait: the note keeps its computed styles alone. */
const MAX_RULES = 50_000;
const MAX_SELECTOR = 5000;
const MAX_SOURCE = 5_000_000;

const INHERITED = new Set(["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align", "color"]);
/** The browser gives these their own font and color: they do not take their parent's. */
const FORM_FIELDS = new Set(["button", "input", "select", "textarea", "option"]);

interface Part { selector: string; specificity: Weight["specificity"] }
interface Rule {
  style: CSSStyleDeclaration;
  selector: string;
  /** The part of the selector that takes each element already asked for, the heaviest one. */
  taken: Map<Element, Part | null>;
  layer: number[];
  /** In a group whose condition is not computed (@container, @scope): it may not apply. */
  uncertain: boolean;
  order: number;
  sheet: CSSStyleSheet;
}
/** What wins for a property of an element. rule: null for the style attribute. */
interface Winner { weight: Weight; style: CSSStyleDeclaration; item: string; selector: string; rule: Rule | null }
interface Layer { path: number[]; children: Map<string, Layer> }
interface Context { sheet: CSSStyleSheet; parent: string | null; /** What :scope stands for in an @scope. */ scope: string | null; layer: Layer | null; uncertain: boolean }

/** Layers take their rank the first time they are named. Without a name, a layer is always a new one. */
function layerIn(root: Layer, from: Layer | null, name: string): Layer {
  let at = from ?? root;
  for (const step of name === "" ? [`\0${at.children.size}`] : name.split(".")) {
    let child = at.children.get(step);
    if (!child) at.children.set(step, (child = { path: [...at.path, at.children.size], children: new Map() }));
    at = child;
  }
  return at;
}

/** The rules of the page that may apply, by declared property. hidden: a sheet could not be read. */
function readRules(root: Document | ShadowRoot): { index: Map<string, { rule: Rule; at: number }[]>; hidden: boolean } {
  const index = new Map<string, { rule: Rule; at: number }[]>();
  const layers: Layer = { path: [], children: new Map() };
  let count = 0;
  let hidden = false;

  function add(style: CSSStyleDeclaration, selector: string, { sheet, layer, uncertain }: Context): void {
    if (++count > MAX_RULES) throw new Error("too many rules");
    if (style.length === 0) return;
    const rule: Rule = { style, selector, taken: new Map(), layer: [...(layer?.path ?? []), Infinity], uncertain, order: count, sheet };
    for (let at = 0; at < style.length; at++) {
      const name = style[at]!;
      const known = index.get(name);
      if (known) known.push({ rule, at });
      else index.set(name, [{ rule, at }]);
    }
  }

  function walkSheet(sheet: CSSStyleSheet, layer: Layer | null, uncertain: boolean): void {
    if (sheet.disabled || !matches(sheet.media)) return;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      hidden = true; // from another origin
      return;
    }
    walk(rules, { sheet, parent: null, scope: null, layer, uncertain });
  }

  function walk(rules: CSSRuleList, context: Context): void {
    for (const rule of rules) {
      switch (rule.constructor.name) {
        case "CSSStyleRule": {
          const { selectorText, style, cssRules } = rule as CSSStyleRule;
          const written = context.scope ? replaceScope(selectorText, `${context.scope}:nth-child(n)`) : selectorText;
          const selector = context.parent === null ? written : nestSelector(written, context.parent);
          if (selector.length > MAX_SELECTOR) throw new Error("selector too long");
          add(style, selector, context);
          walk(cssRules, { ...context, parent: selector });
          break;
        }
        case "CSSNestedDeclarations":
          if (context.parent !== null) add((rule as CSSNestedDeclarations).style, context.parent, context);
          break;
        case "CSSMediaRule":
          if (matches((rule as CSSMediaRule).media)) walk((rule as CSSMediaRule).cssRules, context);
          break;
        case "CSSSupportsRule":
          if (CSS.supports((rule as CSSSupportsRule).conditionText)) walk((rule as CSSSupportsRule).cssRules, context);
          break;
        case "CSSLayerStatementRule":
          for (const name of (rule as CSSLayerStatementRule).nameList) layerIn(layers, context.layer, name);
          break;
        case "CSSLayerBlockRule":
          walk((rule as CSSLayerBlockRule).cssRules, { ...context, layer: layerIn(layers, context.layer, (rule as CSSLayerBlockRule).name) });
          break;
        case "CSSImportRule": {
          const { styleSheet, media, supportsText, layerName } = rule as CSSImportRule;
          if (!matches(media) || (supportsText !== null && !CSS.supports(supportsText))) break;
          const layer = layerName === null ? context.layer : layerIn(layers, context.layer, layerName);
          if (styleSheet) walkSheet(styleSheet, layer, context.uncertain);
          break;
        }
        case "CSSStartingStyleRule":
          break; // only for the first frame of a transition
        case "CSSScopeRule": {
          // Its limits are not computed. Without a start, any element can be the start.
          const { start, cssRules } = rule as CSSScopeRule;
          const scope = `:where(${start === null ? "*" : context.parent === null ? start : nestSelector(start, context.parent)})`;
          walk(cssRules, { ...context, uncertain: true, scope, parent: scope });
          break;
        }
        default:
          if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules, { ...context, uncertain: true });
      }
    }
  }

  for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) walkSheet(sheet, null, false);
  return { index, hidden };
}

const matches = (media: MediaList): boolean => media.mediaText === "" || matchMedia(media.mediaText).matches;

function takes(element: Element, selector: string): boolean {
  try {
    // For matches(), :scope is the element itself; in a sheet, outside @scope, it is the root of the document.
    const top = element.getRootNode() instanceof Document ? ":root" : ":not(*)";
    return element.matches(/&|:scope/i.test(selector) ? replaceScope(selector, top, `:where(${top})`) : selector);
  } catch {
    return false; // a selector that only a style sheet accepts
  }
}

function matching(element: Element, { selector, taken }: Rule): Part | null {
  let best = taken.get(element);
  if (best !== undefined) return best;
  best = null;
  // The whole list first: few rules take the element, and only those are weighed.
  if (takes(element, selector)) {
    for (const part of splitList(selector)) {
      const one = { selector: part, specificity: specificity(part) };
      if (takes(element, part) && (!best || compareLists(one.specificity, best.specificity) > 0)) best = one;
    }
  }
  taken.set(element, best);
  return best;
}

/** The file that the sheet gives for itself: Vite's id, sourceURL, a source map of a single file, or its address. No request. */
function fileOf(sheet: CSSStyleSheet): string | null {
  const owner = sheet.ownerNode;
  if (owner instanceof HTMLStyleElement) {
    const vite = owner.getAttribute("data-vite-dev-id");
    if (vite) return vite;
    const text = owner.textContent ?? "";
    const named = /\/\*[#@]\s*sourceURL=([^\s*]+)/.exec(text)?.[1];
    if (named) return named;
    const map = /\/\*[#@]\s*sourceMappingURL=data:application\/json[^,]{0,100};base64,([\w+/=]+)/.exec(text.slice(-MAX_SOURCE))?.[1];
    try {
      const { sources } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(map ?? ""), (c) => c.charCodeAt(0)))) as { sources?: unknown };
      if (Array.isArray(sources) && sources.length === 1 && typeof sources[0] === "string") return sources[0];
    } catch {
      // no map, or a malformed one
    }
  }
  return sheet.href;
}

function readOrigins(element: Element, styles: ComputedStyles): StyleOrigin[] {
  const root = element.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return [];
  const { index, hidden } = readRules(root);

  const computedOf = new Map<Element, CSSStyleDeclaration>();
  function computed(of: Element, name: string): string {
    let style = computedOf.get(of);
    if (!style) computedOf.set(of, (style = getComputedStyle(of)));
    return style.getPropertyValue(name).trim();
  }

  /** The declaration that wins on this element, among these names of one property. */
  function winner(of: Element, names: string[]): Winner | null {
    let all = candidates(of, names);
    for (;;) {
      const best = all.reduce<Winner | null>((a, b) => (a && compareCascade(a.weight, b.weight) > 0 ? a : b), null);
      if (!best || best.rule?.uncertain || !/^revert-layer$/i.test(best.style.getPropertyValue(best.item).trim())) return best;
      // As if its layer said nothing. The style attribute is a layer of its own.
      all = all.filter(({ weight }) => weight.inline !== best.weight.inline || compareLists(weight.layer, best.weight.layer) !== 0);
    }
  }

  function candidates(of: Element, names: string[]): Winner[] {
    const all: Winner[] = [];
    const inline = (of as HTMLElement).style as CSSStyleDeclaration | undefined;
    for (let at = 0; inline && at < inline.length; at++) {
      const item = inline[at]!;
      if (!names.includes(item)) continue;
      const important = inline.getPropertyPriority(item) === "important";
      all.push({ weight: { important, inline: true, layer: [], specificity: [0, 0, 0], order: [0, at] }, style: inline, item, selector: INLINE, rule: null });
    }
    for (const item of names) {
      for (const { rule, at } of index.get(item) ?? []) {
        const part = matching(of, rule);
        if (!part) continue;
        const important = rule.style.getPropertyPriority(item) === "important";
        all.push({ weight: { important, inline: false, layer: rule.layer, specificity: part.specificity, order: [rule.order, at] }, style: rule.style, item, selector: part.selector, rule });
      }
    }
    return all;
  }

  // One function per element: resolveVars compares them to recognize a circle.
  const lookups = new Map<Element, Lookup>();
  function lookupFrom(start: Element): Lookup {
    const known = lookups.get(start);
    if (known) return known;
    const lookup: Lookup = (name) => {
      for (let at = start; ; at = at.parentElement!) {
        const value = computed(at, name);
        const found = winner(at, [name]);
        const written = found?.style.getPropertyValue(name).trim() ?? "";
        if (found && !found.rule?.uncertain && !/^(?:inherit|unset|revert)$/i.test(written)) return { value: written, computed: value, next: lookupFrom(at) };
        // Not declared here: inherited, unless an unread rule or a registered variable gives another value.
        if (found?.rule?.uncertain || !at.parentElement || computed(at.parentElement, name) !== value) return value === "" ? null : { value, computed: value, next: lookupFrom(at) };
      }
    };
    lookups.set(start, lookup);
    return lookup;
  }

  function originOf(longhand: string): (Winner & { on: Element }) | null {
    for (let on: Element | null = element; on; on = on.parentElement) {
      const logical = logicalName(longhand, computed(on, "writing-mode"), computed(on, "direction"));
      const found = winner(on, [longhand, ...(logical ? [logical] : []), "all"]);
      if (found?.rule?.uncertain) return null;
      const value = found?.style.getPropertyValue(found.item).trim().toLowerCase();
      const inherits = found ? value === "inherit" || (value === "unset" && INHERITED.has(longhand)) || (value === "revert" && INHERITED.has(longhand) && !FORM_FIELDS.has(on.localName)) : INHERITED.has(longhand) && !FORM_FIELDS.has(on.localName);
      if (!inherits) return found && { ...found, on };
      // Another value on the parent: the style comes from the browser, or from a sheet that cannot be read.
      if (!on.parentElement || computed(on.parentElement, longhand) !== computed(on, longhand)) return null;
    }
    return null;
  }

  /** The declaration as written: the shorthand when there is one, since the longhand is empty next to a var(). */
  function declared({ style, item, on }: Winner & { on: Element }) {
    const name = [...shorthandsOf(item), item].find((one) => style.getPropertyValue(one) !== "");
    if (!name) return null;
    const value = style.getPropertyValue(name);
    return { name, value, ...resolveVars(value, lookupFrom(on)) };
  }

  // When a sheet cannot be read, it may win over a readable declaration: only one that gives what the page shows is kept.
  const probe = document.createElement("i").style;
  const brush = document.createElement("canvas").getContext("2d");
  const pixels = (of: Element | null, name: string) => (of ? parseFloat(computed(of, name)) : NaN);

  /** The value once its relative units are pixels, as the browser writes it for this longhand. */
  function absolute({ item, on }: Winner & { on: Element }, longhand: string, name: string, text: string): string {
    const parent = on.parentElement;
    const root = pixels(document.documentElement, "font-size");
    const em = pixels(longhand === "font-size" ? parent : on, "font-size");
    const units: Record<string, number> = { rem: root, em, vw: innerWidth / 100, vh: innerHeight / 100 };
    if (longhand === "font-size" || longhand === "line-height") units["%"] = em / 100;
    else if (longhand === "height") units["%"] = ((parent?.clientHeight ?? NaN) - pixels(parent, "padding-top") - pixels(parent, "padding-bottom")) / 100;
    else if (/^(?:width|margin|padding)/.test(longhand)) units["%"] = ((parent?.clientWidth ?? NaN) - pixels(parent, "padding-left") - pixels(parent, "padding-right")) / 100;
    probe.cssText = "";
    probe.setProperty(name, text.replace(/(?<![\w#.-])([+-]?[\d.]+)(rem|em|vw|vh|%)(?![\w-])/gi, (all, n: string, unit: string) => {
      const size = Number(n) * (units[unit.toLowerCase()] ?? NaN);
      return Number.isFinite(size) ? `${size}px` : all;
    }));
    return probe.getPropertyValue(item);
  }

  /** on: the element whose color currentColor stands for, the parent for the color property itself. */
  function color(value: string, on: Element | null): string | null {
    if (/^currentcolor$/i.test(value)) value = on ? computed(on, "color") : "";
    if (!brush || /currentcolor|light-dark/i.test(value)) return null;
    // An unknown color leaves the one before.
    const [one, other] = ["#000000", "#ffffff"].map((before) => ((brush.fillStyle = before), (brush.fillStyle = value), brush.fillStyle));
    return one === other ? String(one) : null;
  }

  function shadows(value: string, on: Element): string {
    return splitList(value).map((shadow) => {
      const parts: string[] = shadow.match(/[\w-]+\([^()]*\)|\S+/g) ?? [];
      const sizes = parts.filter((part) => /^-?[\d.]+(?:px)?$/.test(part)).map(parseFloat);
      const paint = parts.find((part) => !/^(?:-?[\d.]+(?:px)?|inset)$/.test(part)) ?? "currentcolor";
      return [parts.includes("inset"), ...[0, 1, 2, 3].map((i) => sizes[i] ?? 0), color(paint, on) ?? paint].join(" ");
    }).join();
  }

  function size(value: string, longhand: string, on: Element): number | null {
    if (longhand === "font-weight") value = ({ normal: "400", bold: "700" } as Record<string, string>)[value] ?? value;
    const [, n, unit] = /^(?:calc\()?(-?[\d.]+(?:e-?\d+)?)(px|%|)\)?$/.exec(value) ?? [];
    if (n === undefined) return null;
    if (unit === "%") return longhand === "opacity" ? Number(n) / 100 : null;
    return Number(n) * (unit === "" && longhand === "line-height" ? pixels(on, "font-size") : 1);
  }

  /** Keywords that the browser changes by itself: a flex item is a block, an axis next to a scrolled one is scrolled. */
  const ADJUSTED: Record<"display" | "overflow", Record<string, string>> = {
    display: { inline: "block", "inline-block": "block", "inline-flex": "flex", "inline-grid": "grid", "inline-table": "table" },
    overflow: { visible: "auto", clip: "hidden" },
  };

  /** Whether the place of the element is what turns the written keyword into the one shown, not an unread rule. */
  function adjusted(on: Element, longhand: string, written: string, shown: string): boolean {
    if (longhand === "display") {
      if (ADJUSTED.display[written] !== shown) return false;
      const parent = on.parentElement;
      return !parent || /flex|grid/.test(computed(parent, "display")) || computed(on, "float") !== "none" || /^(?:absolute|fixed)$/.test(computed(on, "position"));
    }
    const other = longhand === "overflow-x" ? "overflow-y" : longhand === "overflow-y" ? "overflow-x" : null;
    if (!other || ADJUSTED.overflow[written] !== shown) return false;
    // The other axis scrolls because a readable rule says so, its shorthand and its variables followed.
    const cause = originOf(other);
    const read = cause?.on === on ? declared(cause) : null;
    const set = cause && read && read.text !== null ? absolute(cause, other, read.name, read.text) : "";
    return set !== "" && set === computed(on, other) && !(set in ADJUSTED.overflow);
  }

  function confirmed(found: Winner & { on: Element }, longhand: string, name: string, text: string | null): boolean {
    const { on } = found;
    const shown = computed(on, longhand);
    // Without a value, the declaration counts as unset.
    if (text === null) return INHERITED.has(longhand) ? on.parentElement !== null && computed(on.parentElement, longhand) === shown : longhand === "background-color" && shown === "rgba(0, 0, 0, 0)";
    const written = absolute(found, longhand, name, text);
    if (written === "") return false;
    if (written === shown || adjusted(on, longhand, written, shown)) return true;
    // A size that only the layout gives (margin: auto, shown in pixels) has nothing to be compared with: the origin stays, as a lead.
    if (/^(?:width|height|margin-)/.test(longhand) && /^(?:auto|(?:min|max|fit)-content|stretch)$/.test(written)) return shown.endsWith("px");
    if (longhand.endsWith("color")) {
      const paint = color(written, longhand === "color" ? on.parentElement : on);
      return paint !== null && paint === color(shown, on);
    }
    if (longhand === "box-shadow") return shadows(written, on) === shadows(shown, on);
    const [a, b] = [size(written, longhand, on), size(shown, longhand, on)];
    // The width of a border is rounded to the pixels of the screen, a length to those of the layout. A plain number is exact.
    const slack = /^border-.*-width$/.test(longhand) ? 0.99 : /^(?:opacity|font-weight|z-index)$/.test(longhand) ? 1e-6 : 0.02;
    return a !== null && b !== null && Math.abs(a - b) <= slack;
  }

  // Reading a sheet's file may decode its whole source map: once per note, since hot reload can change the sheet.
  const files = new Map<CSSStyleSheet, string | null>();
  function fileFor(sheet: CSSStyleSheet): string | null {
    let file = files.get(sheet);
    if (file === undefined) files.set(sheet, (file = fileOf(sheet)));
    return file;
  }

  const origins: StyleOrigin[] = [];
  for (const property of Object.keys(nonEmptyStyles(styles)) as (keyof ComputedStyles)[]) {
    const seen = new Map<CSSStyleDeclaration, Set<string>>();
    for (const longhand of longhandsOf(property)) {
      const found = originOf(longhand);
      if (!found) continue;
      const { style, selector, rule } = found;
      const read = declared(found);
      const names = seen.get(style) ?? new Set();
      if (!read || names.has(read.name)) continue;
      const { name, value, text, chain } = read;
      if (hidden && !confirmed(found, longhand, name, text)) continue;
      seen.set(style, names.add(name));
      origins.push({ property, name, value, selector, file: rule && fileFor(rule.sheet), chain });
    }
  }
  return origins;
}

/** Undefined when nothing is known, whatever the reason: the note is saved with its computed styles. */
export function styleOriginsOf(element: Element, styles: ComputedStyles): StyleOrigin[] | undefined {
  try {
    return cleanStyleOrigins(readOrigins(element, styles));
  } catch {
    return undefined;
  }
}
