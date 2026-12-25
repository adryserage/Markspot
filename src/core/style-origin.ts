// Where a computed style comes from: the declaration as written, its var() chain, the selector of the
// rule that wins and its file. Claude then changes the token instead of writing a value in the code.
// The page writes all of it: it is untrusted data, a search lead. The rules are read in the page by
// extension/src/overlay/style-origin.ts. Pure, tested in tests/unit/style-origin.test.ts.

import { STYLE_PROPS, redactUrl } from "./model.ts";
import { maskNamedValues, maskPath, maskSecrets } from "./secrets.ts";

export interface StyleOrigin {
  property: (typeof STYLE_PROPS)[number];
  /** The property as declared: padding-inline or font for a padding or a font-size. */
  name: string;
  value: string;
  /** The winning selector, INLINE for the style attribute. */
  selector: string;
  file: string | null;
  /** One line per variable: "--radius-md → var(--radius-base) → 6px". */
  chain: string[];
}

export const INLINE = "element.style";

// ---------------------------------------------------------------- reading CSS text

/** ".\32 xl\:p-4": the space after a character code is part of the name. */
const IDENT = /(?:\\[\da-f]{1,6}\s?|\\[^]|[\w-]|[^\x00-\x7f])+/iy;
function identAt(text: string, at: number): string {
  IDENT.lastIndex = at;
  return IDENT.exec(text)?.[0] ?? "";
}

/** The index after the escape, the string, the comment or the character at i. */
function next(text: string, i: number): number {
  const c = text[i];
  if (c === "\\") return i + 2;
  if (c === "/" && text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (c !== '"' && c !== "'") return i + 1;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === c) return j + 1;
  }
  return text.length;
}

/** The index of the bracket that closes the one at open. Unclosed, it ends with the text, as in CSS. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i = next(text, i)) {
    if ("([{".includes(text[i]!)) depth++;
    else if (")]}".includes(text[i]!) && --depth <= 0) return i;
  }
  return text.length;
}

/** The parts of a list, cut at its top-level commas. */
export function splitList(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] === ",") {
      parts.push(text.slice(from, i).trim());
      from = ++i;
    } else i = "([{".includes(text[i]!) ? closing(text, i) + 1 : next(text, i);
  }
  return [...parts, text.slice(from).trim()];
}

// ---------------------------------------------------------------- variables

interface VarUse { start: number; end: number; name: string; fallback: string | null }

/** The var() of a value, without those of their fallbacks. */
function varsOf(value: string): VarUse[] {
  const found: VarUse[] = [];
  for (let i = 0; i < value.length; ) {
    const ident = identAt(value, i);
    const open = i + ident.length;
    if (ident.toLowerCase() !== "var" || value[open] !== "(") {
      i = ident ? open : next(value, i);
      continue;
    }
    const close = closing(value, open);
    const inside = value.slice(open + 1, close);
    const [name = ""] = splitList(inside);
    const comma = inside.indexOf(",", inside.indexOf(name) + name.length);
    if (name.startsWith("--")) found.push({ start: i, end: close + 1, name, fallback: comma < 0 ? null : inside.slice(comma + 1).trim() });
    i = close + 1;
  }
  return found;
}

/**
 * Finds the declaration of a variable, null when it has none. next looks from where that declaration
 * applies: a variable of :root reads the others in :root. The same place must give the same function.
 */
export type Lookup = (name: string) => { value: string; computed?: string; next: Lookup } | null;

const MAX_LOOKUPS = 40;
const MAX_TEXT = 5000;
const squeeze = (text: string) => text.replace(/\/\*[^]*?\*\//g, "").replace(/\s+/g, "");

/** One line per variable of a value, each followed to its final value. */
export const resolveChain = (value: string, lookup: Lookup): string[] => resolveVars(value, lookup).chain;

/** text: the value once its variables are replaced, null when one of them has no value. */
export function resolveVars(value: string, lookup: Lookup): { text: string | null; chain: string[] } {
  const path: { name: string; lookup: Lookup }[] = [];
  let left = MAX_LOOKUPS;

  /** The final text of a value, null when it has none. loop: the oldest variable of the path it comes back to. */
  interface Read { text: string | null; loop: number; steps: string[]; lines: string[] }

  /** A value that is one var() goes on in the same line (steps); otherwise each var() has its own line. */
  function read(written: string, from: Lookup): Read {
    const uses = varsOf(written);
    const alone = uses.length === 1 && uses[0]!.start === 0 && uses[0]!.end >= written.length;
    const result: Read = { text: "", loop: Infinity, steps: [], lines: [] };
    let at = 0;
    for (const use of uses) {
      const one = follow(use, from);
      if (alone) result.steps = one.steps;
      else result.lines.push([use.name, ...one.steps].join(" → "));
      result.lines.push(...one.lines);
      result.loop = Math.min(result.loop, one.loop);
      result.text = result.text === null || one.text === null ? null : (result.text + written.slice(at, use.start) + one.text).slice(0, MAX_TEXT);
      at = use.end;
    }
    if (result.text !== null) result.text += written.slice(at);
    return result;
  }

  function follow({ name, fallback }: VarUse, from: Lookup): Read {
    const cut = (): Read => ({ text: null, loop: Infinity, steps: ["…"], lines: [] });
    if (left-- <= 0) return cut();
    const found = from(name);
    const depth = path.length;
    let result: Read = { text: null, loop: Infinity, steps: ["(no value)"], lines: [] };
    if (found) {
      const seen = path.findIndex((step) => step.name === name && step.lookup === found.next);
      if (seen >= 0) return { text: null, loop: seen, steps: ["(circular)"], lines: [] };
      const written = found.value.trim().slice(0, MAX_TEXT);
      path.push({ name, lookup: found.next });
      const inner = read(written, found.next);
      path.pop();
      result = { ...inner, steps: [written || "(empty)", ...inner.steps] };
      // Every variable of a circle has no value, even with a fallback in the circle.
      if (inner.loop <= depth) result.text = null;
      if (inner.loop >= depth) result.loop = Infinity;
      // The browser has the last word: a sheet that cannot be read may have changed the variable.
      const computed = found.computed?.trim();
      if (computed && left > 0 && (result.text === null || squeeze(result.text) !== squeeze(computed))) {
        result = { text: computed, loop: Infinity, steps: [computed], lines: [] };
      }
    }
    // The fallback is for a variable without a value. Inside a circle, it changes nothing.
    if (result.text !== null || fallback === null || result.loop < Infinity || left <= 0) return result;
    const other = read(fallback, from);
    return { text: other.text, loop: other.loop, steps: [...result.steps, `${fallback || "(empty)"} (fallback)`, ...other.steps], lines: [...result.lines, ...other.lines] };
  }

  const { text, steps, lines } = read(value.trim().slice(0, MAX_TEXT), lookup);
  const [first] = varsOf(value.trim());
  return { text, chain: [...new Set([...(steps.length > 0 && first ? [[first.name, ...steps].join(" → ")] : []), ...lines])] };
}

// ---------------------------------------------------------------- cascade

export type Specificity = [ids: number, classes: number, tags: number];

export const compareLists = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

/** Pseudo-classes worth their heaviest argument, and nothing more. */
const AS_ARGUMENT = new Set(["is", "not", "has", "matches", "-webkit-any"]);
/** Pseudo-elements that can be written with a single colon. */
const OLD_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);
const MAX_DEPTH = 20;

/** The weight of a selector; of a list, that of its heaviest part. */
export function specificity(list: string, depth = 0): Specificity {
  if (depth > MAX_DEPTH) return [0, 0, 0];
  return splitList(list).map((selector) => weigh(selector, depth)).reduce((a, b) => (compareLists(a, b) < 0 ? b : a));
}

function weigh(selector: string, depth: number): Specificity {
  const total: Specificity = [0, 0, 0];
  const add = (more: Specificity) => more.forEach((n, i) => (total[i]! += n));
  for (let i = 0; i < selector.length; ) {
    const c = selector[i]!;
    if (c === "[") {
      total[1]++;
      i = closing(selector, i) + 1;
    } else if (c === "#" || c === ".") {
      total[c === "#" ? 0 : 1]++;
      i += 1 + identAt(selector, i + 1).length;
    } else if (c === ":") {
      const element = selector[i + 1] === ":";
      i += element ? 2 : 1;
      const name = identAt(selector, i).toLowerCase();
      i += name.length;
      let argument = "";
      if (selector[i] === "(") {
        const close = closing(selector, i);
        argument = selector.slice(i + 1, close);
        i = close + 1;
      }
      if (element || OLD_ELEMENTS.has(name)) total[2]++;
      else if (AS_ARGUMENT.has(name)) add(specificity(argument, depth + 1));
      else if (name !== "where") {
        total[1]++;
        const of = name.startsWith("nth-") ? /\sof\s([^]*)/i.exec(argument)?.[1] : name.startsWith("host") ? argument : undefined;
        if (of) add(specificity(of, depth + 1));
      }
    } else {
      const ident = identAt(selector, i);
      if (ident && selector[i + ident.length] !== "|") total[2]++; // svg|a: the namespace weighs nothing
      i = ident ? i + ident.length : next(selector, i);
    }
  }
  return total;
}

/** A declaration that applies to the element. */
export interface Weight {
  important: boolean;
  inline: boolean;
  /** Its layer in the tree of layers, Infinity for the rules outside a layer at a level. */
  layer: number[];
  specificity: Specificity;
  /** The rule in the page, then the declaration in the rule. */
  order: number[];
}

/** Positive when a wins over b. */
export function compareCascade(a: Weight, b: Weight): number {
  if (a.important !== b.important) return a.important ? 1 : -1;
  if (a.inline !== b.inline) return a.inline ? 1 : -1;
  // !important turns the order of the layers around.
  const layers = compareLists(a.layer, b.layer) * (a.important ? -1 : 1);
  return layers || compareLists(a.specificity, b.specificity) || compareLists(a.order, b.order);
}

/** The selector of a nested rule, its & replaced by the parent's selector. */
export function nestSelector(list: string, parent: string): string {
  // A simple parent (.btn) is put in place as is: the result stays readable, and is found in the code.
  const plain = /^[.#]/.test(parent) && identAt(parent, 1).length === parent.length - 1;
  return splitList(list)
    .map((part) => {
      let out = "";
      let nested = false;
      for (let i = 0; i < part.length; ) {
        const to = next(part, i);
        if (part[i] === "&") {
          nested = true;
          out += plain && !identAt(part, to) ? parent : `:is(${parent})`;
        } else out += part.slice(i, to);
        i = to;
      }
      return nested ? out : `${plain ? parent : `:is(${parent})`} ${part}`;
    })
    .join(", ");
}

// ---------------------------------------------------------------- names of properties

const SIDES = ["top", "right", "bottom", "left"];
const sided = (name: (side: string) => string) => SIDES.map(name);

/** The parts of a followed property that can each come from another rule. */
export const longhandsOf = (property: string): string[] => LONGHANDS[property] ?? [property];
const LONGHANDS: Record<string, string[]> = {
  border: ["width", "style", "color"].flatMap((what) => sided((side) => `border-${side}-${what}`)),
  "border-radius": ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => `border-${corner}-radius`),
  margin: sided((side) => `margin-${side}`),
  padding: sided((side) => `padding-${side}`),
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
};

/** The name of the same longhand relative to the text (padding-inline-start for padding-left), null when it has none. */
export function logicalName(longhand: string, writingMode: string, direction: string): string | null {
  const vertical = /^(?:vertical|sideways)/.test(writingMode);
  const blockStart = !vertical ? "top" : writingMode.endsWith("-rl") ? "right" : "left";
  const forward = (direction !== "rtl") !== (writingMode === "sideways-lr");
  const inlineStart = vertical ? (forward ? "top" : "bottom") : forward ? "left" : "right";
  const isBlock = (side: string) => (side === "top" || side === "bottom") !== vertical;
  const edge = (side: string) => (side === blockStart || side === inlineStart ? "start" : "end");
  const corner = /^border-(top|bottom)-(left|right)-radius$/.exec(longhand);
  if (corner) {
    const [block, inline] = vertical ? [corner[2]!, corner[1]!] : [corner[1]!, corner[2]!];
    return `border-${edge(block)}-${edge(inline)}-radius`;
  }
  const side = /^(margin|padding|border)-(top|right|bottom|left)(-\w+)?$/.exec(longhand);
  if (side) return `${side[1]}-${isBlock(side[2]!) ? "block" : "inline"}-${edge(side[2]!)}${side[3] ?? ""}`;
  if (longhand === "width" || longhand === "height") return (longhand === "height") !== vertical ? "block-size" : "inline-size";
  if (longhand === "overflow-x" || longhand === "overflow-y") return (longhand === "overflow-y") !== vertical ? "overflow-block" : "overflow-inline";
  return null;
}

const SHORTHANDS: Record<string, string> = {
  "background-color": "background",
  "row-gap": "gap",
  "column-gap": "gap",
  "flex-direction": "flex-flow",
  "justify-content": "place-content",
  "align-items": "place-items",
  "line-height": "font",
};

/** The shorthands that may have set a longhand, the widest first. With a var(), only the shorthand has a readable value. */
export function shorthandsOf(longhand: string): string[] {
  const border = /^border-(\w+|(?:block|inline)-(?:start|end))-(width|style|color)$/.exec(longhand);
  if (border) {
    const axis = /^(?:block|inline)/.exec(border[1]!)?.[0];
    return [...(axis ? [`border-${axis}`, `border-${axis}-${border[2]}`] : ["border", `border-${border[2]}`]), `border-${border[1]}`];
  }
  if (/^border-.+-radius$/.test(longhand)) return ["border-radius"];
  const box = /^(margin|padding)-(block|inline)?/.exec(longhand);
  if (box) return [box[2] ? `${box[1]}-${box[2]}` : box[1]!];
  if (longhand.startsWith("font-")) return ["font"];
  if (longhand.startsWith("overflow-")) return ["overflow"];
  return SHORTHANDS[longhand] ? [SHORTHANDS[longhand]] : [];
}

// ---------------------------------------------------------------- the note

/** What the origins may add to annotation.json, as it is written on disk. */
export const ORIGINS_BUDGET = 5 * 1024;
const MAX_ORIGINS = 100;
const MAX_LINES = 10;
const TEXT_MAX = 200;
const FILE_MAX = 300;

/** Control characters, Unicode line separators and text direction controls. */
const UNSAFE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "g");

/** Cut at the end, or in the middle for a chain: its final value matters most. */
const shorten = (text: string, max: number, tail = 0) => (text.length > max ? `${text.slice(0, max - tail - 1)}…${text.slice(text.length - tail)}` : text);
/** An address or an image in a value (url(…?token=…), url(data:…)) says nothing about the style, and may be private. */
const withoutUrls = (text: string) => text.replace(/url\((?:"[^"]*"\s*\)|'[^']*'\s*\)|[^)]*(?:\)|$))/gi, "url(…)");
function clean(raw: unknown, tail = 0): string {
  if (typeof raw !== "string") return "";
  // A secret is masked before the cut: a cut token no longer has its shape.
  return shorten(maskSecrets(withoutUrls(raw.slice(0, 10_000).replace(UNSAFE, " "))).trim(), TEXT_MAX, tail);
}

/** The address of a sheet without its query, or a path as the build tool gives it. */
function cleanFile(raw: unknown): string | null {
  if (typeof raw !== "string" || /^(?:data|blob):/i.test(raw)) return null;
  let file = raw.slice(0, 10_000).replace(UNSAFE, "").split(/[?#]/)[0]!.trim();
  try {
    file = /^[a-z][a-z\d+.-]+:\/\//i.test(file) ? redactUrl(file) : maskPath(file);
  } catch {
    file = maskPath(file); // not a complete address
  }
  return file && file.length <= FILE_MAX ? file : null;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2)).length;
/** What this list adds to the file, its indentation included. */
const addedBytes = (styleOrigins: StyleOrigin[]) => bytes({ mark: { anchor: { tag: "", styleOrigins } } }) - bytes({ mark: { anchor: { tag: "" } } });

/** Keeps the well-formed origins that fit in the budget, first those with a variable. Undefined when there are none. */
export function cleanStyleOrigins(raw: unknown): StyleOrigin[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const all = raw.slice(0, MAX_ORIGINS).flatMap((one: unknown): StyleOrigin[] => {
    if (!one || typeof one !== "object") return [];
    const r = one as Record<string, unknown>;
    const property = STYLE_PROPS.find((p) => p === r.property);
    const name = typeof r.name === "string" && /^[a-z-]{1,60}$/.test(r.name) ? r.name : null;
    const value = clean(r.value);
    // In an attribute only: ".token:focus-visible" is not a named secret.
    const selector = clean(typeof r.selector === "string" ? r.selector.slice(0, 10_000).replace(/\[[^\]]*\]/g, maskNamedValues) : null);
    if (!property || !name || !value || !selector) return [];
    const chain = (Array.isArray(r.chain) ? r.chain.slice(0, MAX_LINES) : []).map((line) => clean(line, TEXT_MAX / 2)).filter(Boolean);
    return [{ property, name, value, selector, file: cleanFile(r.file), chain }];
  });
  const kept = new Set<StyleOrigin>();
  for (const origin of [...all.filter((o) => o.chain.length > 0), ...all.filter((o) => o.chain.length === 0)]) {
    kept.add(origin);
    if (addedBytes([...kept]) > ORIGINS_BUDGET) kept.delete(origin);
  }
  return kept.size > 0 ? all.filter((origin) => kept.has(origin)) : undefined;
}

/** The class of a rule that has only one, as written in the markup (md:p-4 for ".md\:p-4"), null otherwise. */
function onlyClass(selector: string): string | null {
  if (!selector.startsWith(".")) return null;
  const ident = identAt(selector, 1);
  for (let i = 1 + ident.length; i < selector.length; ) {
    if (selector[i] === "(") i = closing(selector, i) + 1;
    else if (/[\s>+~,.#[]/.test(selector[i]!)) return null;
    else i = next(selector, i);
  }
  return ident.replace(/\\(?:([0-9a-f]{1,6})\s?|([^]))/gi, (_all, hex?: string, char?: string) => {
    const code = hex ? parseInt(hex, 16) : 0;
    return char ?? (code <= 0x10ffff ? String.fromCodePoint(code) : "�");
  }) || null;
}

/** One line for Claude, the page's texts in JSON quotes. A utility class (Tailwind) is given by its name, to change it in the markup. */
export function describeStyleOrigin({ property, name, value, selector, file, chain }: StyleOrigin): string {
  const quote = (text: string) => JSON.stringify(text);
  const single = onlyClass(selector);
  return [
    `${property}: written ${quote(`${name}: ${value}`)}`,
    single ? `class ${quote(single)}` : `rule ${quote(selector)}`,
    ...(file ? [`file ${quote(file)}`] : []),
    ...(chain.length > 0 ? [`chain ${chain.map(quote).join(", ")}`] : []),
  ].join(", ");
}
