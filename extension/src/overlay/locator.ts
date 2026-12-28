// The element a recorded step acts on: what a person calls it, and how a Playwright test finds it again.
// Runs in the page. Never reads what a field holds: neither its value, nor its chosen option, nor the
// text of an editable area, even inside a label.

import { STEP_ROLES, cleanLocator, type Locator, type StepRole } from "../../../src/core/steps.ts";
import { nameOf as accessibleName, roleOf as accessibleRole } from "./accessibility.ts";
import { selectorOf } from "./anchor.ts";
import { inField, outerOf, shownText } from "./page-text.ts";

const BUTTON_TYPES = new Set(["button", "submit", "reset", "image"]);
const ROLE_HOLDERS = "a[href], area[href], button, input, select, textarea, option, [role]";
const INTERACTIVE = ["a[href], area[href], button, input, select, textarea, summary, label, option", ...STEP_ROLES.map((role) => `[role="${role}"]`)].join();
const NOT_TEXT = new Set(["script", "style", "noscript", "template"]);
/** Enough to know that a name is too long. */
const TEXT_ENOUGH = 500;
/** On a larger page, looking for the other elements of the same name would be felt at each click. */
const COMPARED_MAX = 2000;

/** As Playwright reads a name. */
const flat = (text: string) => text.replace(/[\u200b\u00ad]/g, "").trim().replace(/\s+/g, " ");
const isEditable = (element: Element | null | undefined): boolean => element instanceof HTMLElement && element.isContentEditable;
export const isField = (element: Element): boolean =>
  element.matches("textarea, select") || (element instanceof HTMLInputElement && !BUTTON_TYPES.has(element.type)) || isEditable(element);

/** The closest element one acts on: the button around an icon, the whole of an editable area. */
export function actedOn(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  // In a list of several lines, the click falls on the option: which one was chosen is not kept.
  if (!isEditable(target)) return target.closest("select") ?? target.closest(INTERACTIVE) ?? target;
  let editable = target;
  while (isEditable(editable.parentElement)) editable = editable.parentElement!;
  return editable;
}

function roleOf(element: Element): StepRole | null {
  const { role } = accessibleRole(element);
  return STEP_ROLES.find((one) => one === role) ?? null;
}

/** The name without its secrets. */
function nameOf(element: Element): string {
  const { name, nameFrom } = accessibleName(element);
  // The browser's own, which Playwright calls so.
  if (nameFrom === "browser") return (element as HTMLInputElement).type === "reset" ? "Reset" : "Submit";
  // An element without a role is known by its text. What names a field is never what it holds.
  return flat(name ?? (nameFrom || roleOf(element) ? "" : shownText(element)));
}

/** The text of a label as Playwright reads it, the parts a person does not see too: only to compare, a secret is still in it. */
function rawText(element: Element): string {
  let text = "";
  for (const child of element.childNodes) {
    if (text.length > TEXT_ENOUGH) break;
    if (child.nodeType === Node.TEXT_NODE) text += (child as Text).data;
    else if (child instanceof Element && !NOT_TEXT.has(child.localName) && !isField(child)) text += rawText(child);
  }
  return text;
}

/** What Playwright reads as the label of an element: each text is a name of its own. */
function labelsOf(element: Element): string[] {
  const root = element.getRootNode() as Document | ShadowRoot;
  const named = (element.getAttribute("aria-labelledby")?.split(/\s+/) ?? []).flatMap((id) => (id && root.getElementById?.(id)) || []);
  const label = element.getAttribute("aria-label");
  if (named.length === 0 && label?.trim()) return [flat(label)];
  return (named.length > 0 ? named : [...((element as HTMLInputElement).labels ?? [])]).map((one) => flat(rawText(one)));
}

const packed = (text: string) => text.replace(/[\s\u200b\u00ad]+/g, "").toLowerCase();
/** The letters of wanted are in text, in this order: a name leaves out the parts that are not shown. */
function isWithin(text: string, wanted: string): boolean {
  let at = -1;
  for (const letter of wanted) if ((at = text.indexOf(letter, at + 1)) < 0) return false;
  return true;
}
const OWN_NAMES = ["aria-label", "alt", "title", "placeholder", "value"];
const NAMING = "[aria-label], [aria-labelledby], [alt], [title], [value], slot";
/** false: the name of this element cannot hold this one. Reading each name for good would be felt at each click. */
function mayBeNamed(element: Element, wanted: string): boolean {
  const roots = [element, ...((element as HTMLInputElement).labels ?? [])];
  if (element.hasAttribute("aria-labelledby") || (element instanceof HTMLInputElement && BUTTON_TYPES.has(element.type))) return true;
  if (OWN_NAMES.some((name) => packed(element.getAttribute(name) ?? "").includes(wanted))) return true;
  if (roots.some((root) => root.localName.includes("-") || root.querySelector(NAMING) || [...root.getElementsByTagName("*")].some((one) => one.localName.includes("-") || one.shadowRoot))) return true;
  return isWithin(packed(roots.map((root) => root.textContent).join("")), wanted);
}

/** Whether the test needs the whole name to find this element alone, or null when even that is not enough. */
function exactness(element: Element, name: string, others: Iterable<Element>, namesOf: (other: Element) => string[]): { exact?: true } | null {
  const wanted = name.toLowerCase();
  let [close, same, compared] = [0, 0, 0];
  for (const other of others) {
    if (++compared > COMPARED_MAX) return null;
    const names = namesOf(other);
    if (names.some((text) => text.toLowerCase().includes(wanted))) close++;
    else if (other === element) return null; // Playwright reads another name
    if (names.includes(name)) same++;
    else if (other === element) same = Infinity;
  }
  return close === 1 ? {} : same === 1 ? { exact: true } : null;
}

/**
 * Playwright also reads the options of a list and the text of an area in the label around them. null: no such label.
 * Otherwise, whether the name of the field is in one piece, before or after it.
 */
function isWholeAround(element: Element, name: string): boolean | null {
  const label = [...((element as HTMLInputElement).labels ?? [])].find((one) => one.querySelector("select, textarea, [contenteditable]"));
  if (!label) return null;
  const range = document.createRange();
  range.selectNodeContents(label);
  range.setEndBefore(label.querySelector("select, textarea, [contenteditable]")!);
  const before = flat(range.toString());
  return before === "" || before === name;
}

function byLabel(element: Element, name: string): Locator | null {
  const labels = labelsOf(element);
  // Several labels, or a name that is not read as Playwright does.
  if (labels.length !== 1 || labels[0] !== name) return null;
  const locator = cleanLocator({ by: "label", name });
  if (!locator) return null;
  const found = exactness(element, name, document.querySelectorAll("[aria-label], [aria-labelledby], input, select, textarea, button"), labelsOf);
  return found && { ...locator, ...found };
}

const isExposed = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && !element.closest('[aria-hidden="true"]');
/** A text that a style sheet adds, an icon most often: Playwright reads it in the name. */
const isDecorated = (element: Element) =>
  [element, ...element.getElementsByTagName("*")].some((one) => ["::before", "::after"].some((part) => !["none", "normal", '""'].includes(getComputedStyle(one, part).content)));
function byRole(element: Element, role: StepRole | null, name: string): Locator | null {
  const locator = role && isExposed(element) ? cleanLocator({ by: "role", role, name }) : null;
  if (!locator) return null;
  const wanted = packed(name);
  const same = [...document.querySelectorAll(ROLE_HOLDERS)].filter((other) => other === element || (mayBeNamed(other, wanted) && roleOf(other) === role && isExposed(other)));
  const found = exactness(element, name, same, (other) => [nameOf(other)]);
  return found && !(found.exact && isDecorated(element)) ? { ...locator, ...found } : null;
}

function byTestId(element: Element): Locator | null {
  const value = element.getAttribute("data-testid");
  return value && document.querySelectorAll(`[data-testid="${CSS.escape(value)}"]`).length === 1 ? cleanLocator({ by: "testid", value }) : null;
}

/** The name of the element, and the first of these that finds it alone: label for a field, role and name, data-testid, selector. */
export function describeTarget(element: Element): { name: string; locator: Locator | null } {
  // What is chosen in a list made by the page: neither its text, nor its place, nor its id.
  const outer = outerOf(element);
  if (!isField(element) && (accessibleRole(element).role === "option" || (outer && inField(outer)))) return { name: "", locator: null };
  const role = roleOf(element);
  const name = nameOf(element);
  const whole = isField(element) ? isWholeAround(element, name) : null;
  const byName = whole === false ? null : ((isField(element) ? byLabel(element, name) : null) ?? byRole(element, role, name));
  const usable = byName && !(whole !== null && "exact" in byName) ? byName : null;
  const locator = usable ?? byTestId(element) ?? cleanLocator({ by: "css", selector: selectorOf(element) });
  // The text of a large block names nothing.
  const named = role || element.matches(INTERACTIVE) || isField(element) || name.length <= 80;
  return { name: named ? name : "", locator };
}
