// Design review: finds in the whole page the values written by hand where a variable of :root is equal or close,
// outlines their elements and lists them by rule in the notes menu. Runs in the page, only while the mode is on,
// in short slices, and writes nothing in the page: the outlines are in the overlay's closed root.

import {
  GapGroups,
  closeTokens,
  colorOf,
  isPaint,
  lengthOf,
  valueText,
  type GapGroup,
  type Match,
  type Rgba,
  type Token,
} from "../../../src/core/design-review.ts";
import { t } from "../../../src/core/i18n.ts";
import { INLINE, clean, cleanSelector, compareLists, logicalName, longhandsOf, shorthandsOf } from "../../../src/core/style-origin.ts";
import { el } from "./menu.ts";
import { matching, readStyles } from "./style-origin.ts";

/** The page gets the main thread back after this long. */
const SLICE_MS = 8;

const LONGHANDS = ["color", "background-color", "border", "font-size", "padding", "margin", "gap", "border-radius"].flatMap(longhandsOf).filter((name) => !/-(?:width|style)$/.test(name));
/** Every name that can set one of them. The four logical sides are the same in every writing mode. */
const NAMES = new Set([...LONGHANDS, ...LONGHANDS.flatMap((name) => logicalName(name, "horizontal-tb", "ltr") ?? []), "all"]);
/** The shorthands that hold nothing else: "border: 1px solid #ccc" is told as border-color. */
const OWN_SHORTHAND = /^(?:(?:padding|margin)(?:-block|-inline)?|gap|border-radius|border-(?:block-|inline-)?color)$/;

type Group = GapGroup<Element>;
/** hidden: how many sheets could not be read. */
interface Result { groups: Group[]; tokens: number; hidden: number }

export function isShown(element: Element): boolean {
  if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const { width, height } = element.getBoundingClientRect();
  return width > 0 && height > 0;
}

/** The properties that the first and the last frame of a @keyframes write. */
type Ends = Record<0 | 1, Set<string>>;
function endsOf(rule: CSSKeyframesRule): Ends {
  const ends: Ends = { 0: new Set(), 1: new Set() };
  for (const { keyText, style } of rule.cssRules as Iterable<CSSRule> as Iterable<CSSKeyframeRule>)
    for (const key of keyText.split(",").map(parseFloat)) if (key === 0 || key === 100) for (const name of style) ends[key === 0 ? 0 : 1].add(name);
  return ends;
}

/** A frame of one property. base: it shows the value of the rule, alone or with an added one. */
interface Frame { at: number; base: boolean; easing: string }

/** Of two neighbours, those that show at this part of the way: with steps(), the first or the last one can be alone. */
function between([from, to]: Frame[], part: number): Frame[] {
  const [, count, jump] = /^steps\((\d+)(?:, (?:jump-)?(\w+))?\)$/.exec(from!.easing) ?? [];
  if (!count) return [from!, to!];
  const done = Math.floor(part * Number(count)) + (jump === "start" || jump === "both" ? 1 : 0);
  const all = Number(count) + (jump === "both" ? 1 : jump === "none" ? -1 : 0);
  return [...(done < all ? [from!] : []), ...(done > 0 ? [to!] : [])];
}

/** The frames that show at one moment or another of the whole animation. */
const framesOf = (frames: Frame[]) => frames.slice(1).flatMap((to, i) => [0, 0.99].flatMap((part) => between([frames[i]!, to], part)));

/** The frames that give what the page shows at this moment: the two around it, or the one that it is on. */
function framesAt(frames: Frame[], progress: number): Frame[] {
  // Several frames can share an end: the outermost one holds beyond it.
  if (progress <= 0 && frames.filter(({ at }) => at === 0).length > 1) return progress === 0 ? [frames.findLast(({ at }) => at === 0)!] : frames.slice(0, 1);
  if (progress >= 1 && frames.filter(({ at }) => at === 1).length > 1) return frames.slice(-1);
  const from = Math.max(0, frames.findLastIndex(({ at }) => at <= progress && at < 1));
  const around = frames.slice(from, from + 2);
  const exact = around.filter(({ at }) => at === progress);
  return exact.length > 0 ? exact : between(around, (progress - around[0]!.at) / (around[1]!.at - around[0]!.at));
}

/**
 * The properties where an animation replaces what the rules of each element give. A transition does not count: it goes
 * to the value of the rule. While it runs, an animation shows all its frames; waiting, held or over, only those of this moment.
 * One of them is enough for the value of the rule to show: an added effect, or an end that nobody wrote, where the
 * browser starts from or goes to that value.
 */
function* readAnimated(keyframes: Map<string, CSSKeyframesRule>): Generator<void, Map<Element, Set<string>>> {
  const animated = new Map<Element, Set<string>>();
  /** Read once for each @keyframes: thousands of elements can share one. */
  const read = new Map<CSSKeyframesRule, Ends>();
  for (const animation of document.getAnimations()) {
    yield;
    const { effect } = animation;
    if (animation instanceof CSSTransition || !(effect instanceof KeyframeEffect) || !effect.target || effect.pseudoElement) continue;
    const { progress, localTime, delay } = effect.getComputedTiming();
    if (typeof progress !== "number") continue; // waiting, or over, without a fill
    const runs = animation.playState === "running" && !(Number(localTime) < Number(delay));
    // The browser gives the end that a CSS animation does not write, with the value of the rule and "replace". Keyframes that cannot be read: as if written.
    // "replace" alone could be written too; the rule alone can name margin-inline-start what the browser gives as margin-left.
    const rule = animation instanceof CSSAnimation ? keyframes.get(animation.animationName) : undefined;
    let ends = rule && read.get(rule);
    if (rule && !ends) read.set(rule, (ends = endsOf(rule)));
    const frames = new Map<string, Frame[]>();
    for (const { offset: _offset, easing, composite, computedOffset: at = 0, ...values } of effect.getKeyframes()) {
      const added = (composite === "auto" ? effect.composite : composite) !== "replace";
      for (const property of Object.keys(values)) {
        const name = property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        const given = ends && composite === "replace" && (at === 0 || at === 1) && ![name, ...longhandsOf(name)].some((one) => ends[at].has(one));
        const known = frames.get(name) ?? [];
        frames.set(name, known);
        known.push({ at, base: added || given === true, easing });
      }
    }
    const names = animated.get(effect.target) ?? new Set();
    for (const [name, known] of frames) {
      if (known[0]!.at !== 0) known.unshift({ at: 0, base: true, easing: "linear" });
      if (known.at(-1)!.at !== 1) known.push({ at: 1, base: true, easing: "linear" });
      if (!(runs ? framesOf(known) : framesAt(known, progress)).some(({ base }) => base)) names.add(name);
    }
    animated.set(effect.target, names);
  }
  return animated;
}

/** The whole reading of the page. It can stop at each yield. */
function* findGaps(): Generator<void, Result> {
  const reader = yield* readStyles(document);
  const html = document.documentElement;
  const rem = parseFloat(reader.computed(html, "font-size"));
  const probe = document.createElement("i").style;
  const dot = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });

  function length(text: string): number | null {
    probe.cssText = "";
    // A margin takes any length, and the browser works out its calc().
    probe.setProperty("margin-top", text.replace(/(?<![\w#.-])([+-]?[\d.]+)rem(?![\w-])/gi, (_all, n: string) => `${Number(n) * rem}px`));
    return lengthOf(probe.getPropertyValue("margin-top"));
  }

  function paint(text: string): Rgba | null {
    const drawn = isPaint(text) ? reader.color(text, null) : null;
    if (!drawn || !dot) return null;
    if (/^(?:#|rgba?\()/.test(drawn)) return colorOf(drawn);
    // oklch() and the like: the pixel gives what the screen shows.
    dot.clearRect(0, 0, 1, 1);
    dot.fillStyle = drawn;
    dot.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = dot.getImageData(0, 0, 1, 1).data;
    return a ? [r!, g!, b!, a] : null;
  }

  // The variables that a rule sets on the root, in the order of their first declaration there.
  const places = new Map<string, number[]>();
  for (const [name, rules] of reader.index) {
    if (!name.startsWith("--")) continue;
    const first = rules.find((rule) => matching(html, rule));
    if (first) places.set(name, [first.order, first.at.get(name)!]);
    yield;
  }
  for (const [at, name] of [...html.style].entries()) if (name.startsWith("--") && !places.has(name)) places.set(name, [Infinity, at]);
  const tokens: Token[] = [];
  for (const [name] of [...places].sort(([, a], [, b]) => compareLists(a, b))) {
    const text = reader.computed(html, name);
    const value = length(text) ?? paint(text);
    if (value !== null) tokens.push({ name, value });
    yield;
  }
  /** One text per final value: "1rem" and "16px", "#fff" and "white". null: no value, or not one of a token. */
  const finals = new Map<string, string | null>();
  function final(text: string): string | null {
    let found = finals.get(text);
    if (found === undefined) {
      const value = length(text) ?? paint(text);
      finals.set(text, (found = value === null ? null : valueText(value)));
    }
    return found;
  }
  if (tokens.length === 0) return { groups: [], tokens: 0, hidden: reader.hidden };

  const known = new Map<string, { value: string; matches: Match[] } | null>();
  /** What a written value could be. Next to a var(), the value of a longhand is empty: never reported. */
  function match(longhand: string, text: string) {
    const key = `${longhand}:${text}`;
    let found = known.get(key);
    if (found === undefined) {
      const value = longhand.endsWith("color") ? paint(text) : length(text);
      const matches = value === null ? [] : closeTokens(longhand, value, tokens);
      // The browser writes #1d4ed8 back as rgb(29, 78, 216).
      known.set(key, (found = matches.length > 0 ? { matches, value: text.startsWith("rgb") ? valueText(value!) : text } : null));
    }
    return found;
  }

  // Few rules have such a value: only their elements are looked at.
  const suspects = new Set<unknown>();
  for (const name of NAMES) {
    for (const rule of reader.index.get(name) ?? []) {
      if (match(name, rule.style.getPropertyValue(name).trim())) suspects.add(rule);
      yield;
    }
  }
  const rulesOf = yield* reader.gather(NAMES);
  const animated = yield* readAnimated(reader.keyframes);
  const groups = new GapGroups<Element>();
  for (const element of document.body ? [document.body, ...document.body.querySelectorAll("*")] : []) {
    yield;
    if (!element.hasAttribute("style") && !rulesOf.get(element)?.some((rule) => suspects.has(rule))) continue;
    if (!isShown(element)) continue;
    for (const longhand of LONGHANDS) {
      const found = reader.declaredOn(element, longhand);
      if (!found || found.rule?.uncertain) continue;
      const { style, item, rule } = found;
      const text = style.getPropertyValue(item).trim();
      const hardCoded = match(longhand, text);
      // Another value here (.dark { --space: 32px }), or none: the token would change what the page shows.
      const best = hardCoded?.matches.find(({ token }) => final(reader.computed(element, token.name)) === valueText(token.value));
      if (!hardCoded || !best) continue;
      const moving = animated.get(element);
      if (moving && style.getPropertyPriority(item) !== "important") {
        const logical = logicalName(longhand, reader.computed(element, "writing-mode"), reader.computed(element, "direction"));
        if ([longhand, ...(logical ? [logical] : [])].some((one) => [one, ...shorthandsOf(one)].some((name) => moving.has(name)))) continue;
      }
      // A color without a border does not show: "* { border: 0 solid #e5e7eb }".
      if (/^border-.*color$/.test(longhand) && reader.computed(element, longhand.replace("color", "width")) === "0px") continue;
      if (reader.hidden > 0 && !reader.confirmed({ ...found, on: element, from: element }, longhand, item, text)) continue;
      const name = shorthandsOf(item).find((one) => OWN_SHORTHAND.test(one) && style.getPropertyValue(one) !== "") ?? item;
      groups.add({ ...best, value: hardCoded.value, name, rule: rule && rule.order, selector: rule && rule.selector }, element);
    }
  }
  const sorted = groups.sorted();
  for (const group of sorted) {
    if (group.selector !== null) group.selector = cleanSelector(group.selector);
    yield;
  }
  return { groups: sorted, tokens: tokens.length, hidden: reader.hidden };
}

/** Runs the steps a few milliseconds at a time, until the end or the signal. */
async function sliced<T>(steps: Generator<void, T>, signal: AbortSignal): Promise<T> {
  for (;;) {
    const end = performance.now() + SLICE_MS;
    do {
      const step = steps.next();
      if (step.done) return step.value;
    } while (performance.now() < end);
    await new Promise((resolve) => setTimeout(resolve));
    signal.throwIfAborted();
  }
}

/** A result was clicked. comment: the text of its note. signal: the review it comes from is over. */
type OpenNote = (elements: Iterable<Element>, comment: string, signal: AbortSignal) => void;

export class DesignReview {
  /** The button and the results, for the menu. */
  readonly element = el("div", "review");
  /** The outlines over the page. */
  readonly outlines = el("div", "");
  readonly #toggle = el("button", "ghost review-toggle");
  readonly #status = el("p", "hint");
  readonly #list = el("ol", "review-list");
  readonly #open: OpenNote;
  /** Stops the reading. null: the mode is off. */
  #running: AbortController | null = null;
  /** Stops the filling of the list. */
  #filling = new AbortController();
  #result: Result | "reading" | "failed" = "reading";
  /** What the outline of each element says. */
  #signs = new Map<Element, string>();

  constructor(open: OpenNote) {
    this.#open = open;
    this.#toggle.type = "button";
    this.#toggle.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      if (this.active) this.stop();
      else void this.#start();
    });
    this.#status.setAttribute("role", "status");
    this.element.append(this.#toggle, this.#status, this.#list);
    this.render();
  }

  get active(): boolean {
    return this.#running !== null;
  }

  async #start(): Promise<void> {
    const running = (this.#running = new AbortController());
    this.#result = "reading";
    this.render();
    let result: Result | "failed";
    try {
      result = await sliced(findGaps(), running.signal);
    } catch {
      result = "failed";
    }
    if (this.#running !== running) return;
    this.#result = result;
    if (result !== "failed") {
      for (const { exact, elements } of result.groups) {
        const sign = exact ? "=" : "≈";
        for (const element of elements) {
          const before = this.#signs.get(element);
          this.#signs.set(element, before && before !== sign ? "= ≈" : sign);
        }
      }
    }
    this.render();
    this.place();
    if (this.#signs.size > 0) this.#follow(running.signal);
  }

  /** The page can move without a scroll: a panel opens, an element leaves, an image loads. */
  #follow(signal: AbortSignal): void {
    let frame = 0;
    const move = () => (frame ||= requestAnimationFrame(() => {
      frame = 0;
      this.place();
    }));
    const changes = new MutationObserver(move);
    changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    const size = new ResizeObserver(move);
    size.observe(document.body);
    // In a body of a fixed height, only its end tells where a movement stopped.
    for (const type of ["transitionend", "animationend"]) document.addEventListener(type, move, { capture: true, passive: true, signal });
    signal.addEventListener("abort", () => {
      changes.disconnect();
      size.disconnect();
    });
  }

  stop(): void {
    this.#running?.abort();
    this.#running = null;
    this.#signs.clear();
    this.#result = "reading";
    this.outlines.replaceChildren();
    this.render();
  }

  /** The outlines of the elements in the window, where they are now. */
  place(): void {
    if (this.#signs.size === 0) return;
    // Every place is read before the first write: the browser computes the layout once.
    const seen = [...this.#signs].flatMap(([element, sign]) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight ? [{ box, sign }] : [];
    });
    while (this.outlines.childElementCount > seen.length) this.outlines.lastElementChild!.remove();
    while (this.outlines.childElementCount < seen.length) this.outlines.append(el("div", ""));
    for (const [i, node] of ([...this.outlines.children] as HTMLElement[]).entries()) {
      const { box, sign } = seen[i]!;
      node.className = sign === "≈" ? "gap close" : "gap";
      node.dataset.sign = sign;
      Object.assign(node.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    }
  }

  /** Also when the language changes. */
  render(): void {
    this.#toggle.textContent = t("review.toggle");
    this.#toggle.setAttribute("aria-pressed", String(this.active));
    const result = this.#result;
    const groups = typeof result === "string" ? [] : result.groups;
    this.#status.hidden = !this.active;
    this.#status.textContent = typeof result === "string" ? t(`review.${result}`) : [
      result.tokens === 0 ? t("review.noTokens") : groups.length === 0 ? t("review.none") : t("review.count", { count: groups.length }),
      ...(result.hidden > 0 ? [t("review.hidden", { count: result.hidden })] : []),
    ].join(" ");
    this.#list.hidden = groups.length === 0;
    this.#list.replaceChildren();
    this.#filling.abort();
    this.#filling = new AbortController();
    void sliced(this.#fill(groups), this.#filling.signal).catch(() => undefined); // stopped
  }

  /** The first lines show at once, thousands of them come in slices. */
  *#fill(groups: Group[]): Generator<void> {
    for (const group of groups) {
      this.#list.append(this.#row(group));
      yield;
    }
  }

  #row({ selector, name, value, token, exact, elements }: Group): HTMLLIElement {
    const declaration = `${name}: ${value}`;
    const variable = `var(${clean(token.name)})`;
    const same = exact ? "=" : "≈";
    const row = el("li", "");
    const button = el("button", "review-gap");
    button.type = "button";
    const where = el("code", "", selector ?? INLINE);
    where.title = selector ?? INLINE;
    button.append(
      where,
      el("span", "", t("review.elements", { count: elements.size })),
      el("code", "review-value", `${declaration} ${same} ${variable}${exact ? "" : ` (${valueText(token.value)})`}`),
    );
    button.addEventListener("click", (e) => {
      if (!e.isTrusted || !this.#running) return;
      const params = { declaration, where: selector ?? t("review.styleAttribute"), token: variable, value: valueText(token.value) };
      this.#open(elements, t(exact ? "review.noteExact" : "review.noteClose", params), this.#running.signal);
    });
    row.append(button);
    return row;
  }
}
