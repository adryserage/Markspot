// Design review: compares a value written in a style sheet with the variables of :root (the tokens),
// and groups what it finds. The page is read by extension/src/overlay/design-review.ts.
// Pure, tested in tests/unit/design-review.test.ts.

/** Red, green, blue and alpha, each from 0 to 255. */
export type Rgba = readonly [number, number, number, number];
/** value: a number of pixels, or a color. */
export interface Token { name: string; value: number | Rgba }

/** Two lengths the layout does not tell apart. */
const EQUAL_PX = 0.02;
const CLOSE_PX = 1;
/** And at most this part of the token: 7 px is close to 8, 3 px is not close to 4. */
const CLOSE_PART = 1 / 8;
/** For each channel of a color. */
const CLOSE_CHANNEL = 4;

type Family = "text" | "radius" | "space" | "neutral";

/** Sizes that are neither a text size, nor a radius, nor a space, or that belong to one part of the page (--sidebar-padding). */
const OTHER_SIZE = /^(?:line|lh|leading|tracking|letter|width|height|w|h|min|max|breakpoint|bp|screen|viewport|container|content|shadow|blur|ring|outline|stroke|border|z|index|offset|icon|duration|opacity|weight|sidebar|header|footer|nav|navbar)$/;
const FAMILIES: [Exclude<Family, "neutral">, RegExp][] = [
  ["space", /^(?:space|spaces|spacer|spacing|gap|gutter|padding|margin|inset)$/],
  ["text", /^(?:text|font|fs|type|typography)$/],
];

/** What a length token is for, from the words of its name. null: something that is not reviewed. */
export function familyOf(name: string): Family | null {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1-$2").toLowerCase().split(/[^a-z\d]+/);
  if (words.some((word) => /^(?:radius|radii|rounded)$/.test(word))) return "radius"; // before border: --border-radius
  if (words.some((word) => OTHER_SIZE.test(word))) return null;
  return FAMILIES.find(([, named]) => words.some((word) => named.test(word)))?.[0] ?? "neutral";
}

const familyOfProperty = (longhand: string): Family => (longhand === "font-size" ? "text" : longhand.endsWith("radius") ? "radius" : "space");

/** Chosen on purpose, not a color picked a little off. */
const isPure = ([r, g, b]: Rgba) => r === g && g === b && (r === 0 || r === 255);

/** How far a value is from a token: 0 when equal, null when it is not even close. */
function distance(longhand: string, value: number | Rgba, token: Token): number | null {
  if (typeof value === "number") {
    if (typeof token.value !== "number" || longhand.endsWith("color")) return null;
    const family = familyOf(token.name);
    if (family !== "neutral" && family !== familyOfProperty(longhand)) return null;
    const gap = Math.abs(value - token.value);
    if (gap <= EQUAL_PX + 1e-9) return 0;
    return family !== "neutral" && gap <= CLOSE_PX && gap <= Math.abs(token.value) * CLOSE_PART ? gap : null;
  }
  const other = token.value;
  if (typeof other === "number" || !longhand.endsWith("color") || value[3] !== other[3]) return null;
  const gap = Math.max(...value.map((channel, i) => Math.abs(channel - other[i]!)));
  return gap === 0 || (gap <= CLOSE_CHANNEL && !isPure(value) && !isPure(other)) ? gap : null;
}

export interface Match { token: Token; exact: boolean }

/** The tokens that a written value could use, the best first: the closest, then one named for this property, then the first declared. */
export function closeTokens(longhand: string, value: number | Rgba, tokens: Token[]): Match[] {
  return tokens
    .flatMap((token) => {
      const gap = distance(longhand, value, token);
      return gap === null ? [] : [{ token, gap, unnamed: typeof value === "number" && familyOf(token.name) === "neutral" ? 1 : 0 }];
    })
    .sort((a, b) => a.gap - b.gap || a.unnamed - b.unnamed)
    .map(({ token, gap }) => ({ token, exact: gap === 0 }));
}

/** The pixels of a length as the browser writes it back. null for 0, a keyword, a percentage or another unit. */
export function lengthOf(text: string): number | null {
  const written = /^(?:calc\()?(-?[\d.]+(?:e[+-]?\d+)?)px\)?$/i.exec(text)?.[1];
  return Number(written) || null;
}

/** Whether a text can be a color written by hand. The names of the system colors are not. */
export const isPaint = (text: string): boolean =>
  text !== "" && !/var\(|currentcolor|light-dark|canvas|text|face|field|highlight|accentcolor|^(?:transparent|inherit|initial|unset|revert|revert-layer|mark|linktext|visitedtext|activetext|buttonborder|-.*)$/i.test(text);

/** A color as a canvas writes it: #rrggbb, or rgba() when it is not opaque. null when it does not show, or is written another way. */
export function colorOf(text: string): Rgba | null {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(text);
  if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16), 255];
  const [, r, g, b, a] = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(text) ?? [];
  const alpha = Math.round(Number(a) * 255);
  return alpha > 0 ? [Number(r), Number(g), Number(b), alpha] : null;
}

/** The shortest text that colorOf() reads back as the same alpha. */
const alphaText = (alpha: number) => [2, 3].map((digits) => Number((alpha / 255).toFixed(digits))).find((n) => Math.round(n * 255) === alpha);

export function valueText(value: number | Rgba): string {
  if (typeof value === "number") return `${Number(value.toFixed(2))}px`;
  const [r, g, b, a] = value;
  return a === 255 ? `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}` : `rgba(${r}, ${g}, ${b}, ${alphaText(a)})`;
}

/** A value written by hand next to a token. */
export interface Gap extends Match {
  /** Tells apart two rules with the same selector. null for the style attribute, as the selector. */
  rule: number | null;
  selector: string | null;
  /** The property as declared: padding when the four sides are. */
  name: string;
  value: string;
}

export type GapGroup<T> = Gap & { elements: Set<T> };

/** One group per rule, property and value, with its elements. */
export class GapGroups<T> {
  readonly #groups = new Map<string, GapGroup<T>>();

  add(gap: Gap, element: T): void {
    const key = JSON.stringify([gap.rule, gap.name, gap.value, gap.token.name]);
    const group = this.#groups.get(key);
    if (group) group.elements.add(element);
    else this.#groups.set(key, { ...gap, elements: new Set([element]) });
  }

  /** The largest first. */
  sorted(): GapGroup<T>[] {
    return [...this.#groups.values()].sort((a, b) => b.elements.size - a.elements.size);
  }
}
