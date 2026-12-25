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
          const written = context.scope ? selectorText.replaceAll(":scope", context.scope) : selectorText;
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
    return element.matches(selector);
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
    let best: Winner | null = null;
    const consider = (one: Winner) => {
      if (!best || compareCascade(one.weight, best.weight) > 0) best = one;
    };
    const inline = (of as HTMLElement).style as CSSStyleDeclaration | undefined;
    for (let at = 0; at < (inline?.length ?? 0); at++) {
      const item = inline![at]!;
      if (!names.includes(item)) continue;
      const important = inline!.getPropertyPriority(item) === "important";
      consider({ weight: { important, inline: true, layer: [], specificity: [0, 0, 0], order: [0, at] }, style: inline!, item, selector: INLINE, rule: null });
    }
    for (const item of names) {
      for (const { rule, at } of index.get(item) ?? []) {
        const part = matching(of, rule);
        if (!part) continue;
        const important = rule.style.getPropertyPriority(item) === "important";
        consider({ weight: { important, inline: false, layer: rule.layer, specificity: part.specificity, order: [rule.order, at] }, style: rule.style, item, selector: part.selector, rule });
      }
    }
    return best;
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
        if (found && !found.rule?.uncertain && !/^(?:inherit|unset)$/i.test(written)) return { value: written, computed: value, next: lookupFrom(at) };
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
      const inherits = found ? value === "inherit" || (value === "unset" && INHERITED.has(longhand)) : INHERITED.has(longhand) && !FORM_FIELDS.has(on.localName);
      if (!inherits) return found && { ...found, on };
      // Another value on the parent: the style comes from the browser, or from a sheet that cannot be read.
      if (!on.parentElement || computed(on.parentElement, longhand) !== computed(on, longhand)) return null;
    }
    return null;
  }

  /** A length in px, a color or a number, to compare a declaration with what the browser shows. */
  function measure(value: string): { kind: string; size: number[] } | null {
    const length = /^(-?[\d.]+)(px|rem|)$/.exec(value);
    if (length) return { kind: length[2] ? "length" : "number", size: [Number(length[1]) * (length[2] === "rem" ? parseFloat(computed(document.documentElement, "font-size")) : 1)] };
    return /^rgba?\(/.test(value) ? { kind: "color", size: (value.match(/[\d.]+/g) ?? []).map(Number) } : null;
  }
  const probe = document.createElement("i").style;
  /** Does the page show another value than this declaration? Then a sheet that cannot be read wins over it. */
  function contradicted({ item, on }: Winner & { on: Element }, longhand: string, name: string, text: string | null): boolean {
    if (text === null || /^(?:width|height|margin)/.test(longhand)) return false; // the layout changes these
    probe.cssText = "";
    probe.setProperty(name, text);
    const [written, shown] = [measure(probe.getPropertyValue(item)), measure(computed(on, longhand))];
    return written !== null && shown !== null && written.kind === shown.kind && written.size.some((n, i) => Math.abs(n - (shown.size[i] ?? n)) > 0.01);
  }

  const origins: StyleOrigin[] = [];
  for (const property of Object.keys(nonEmptyStyles(styles)) as (keyof ComputedStyles)[]) {
    const seen = new Map<CSSStyleDeclaration, Set<string>>();
    for (const longhand of longhandsOf(property)) {
      const found = originOf(longhand);
      if (!found) continue;
      const { style, item, selector, rule, on } = found;
      // The declaration as written: the shorthand when there is one. Next to a var(), the longhand is empty.
      const name = [...shorthandsOf(item), item].find((one) => style.getPropertyValue(one) !== "");
      const names = seen.get(style) ?? new Set();
      if (!name || names.has(name)) continue;
      const value = style.getPropertyValue(name);
      const { text, chain } = resolveVars(value, lookupFrom(on));
      if (hidden && contradicted(found, longhand, name, text)) continue;
      seen.set(style, names.add(name));
      origins.push({ property, name, value, selector, file: rule && fileOf(rule.sheet), chain });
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
