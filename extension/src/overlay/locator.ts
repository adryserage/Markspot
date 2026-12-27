// The element a recorded step acts on: what a person calls it, and how a Playwright test finds it again.
// Runs in the page. Never reads what a field holds: neither its value, nor its chosen option, nor the
// text of an editable area, even inside a label.

import { STEP_ROLES, cleanLocator, type Locator, type StepRole } from "../../../src/core/steps.ts";
import { nameOf as accessibleName, roleOf as accessibleRole } from "./accessibility.ts";
import { selectorOf } from "./anchor.ts";
import { shownText } from "./page-text.ts";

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
  if (!isEditable(target)) return target.closest(INTERACTIVE) ?? target;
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
const NAMING = ["aria-label", "alt", "title", "placeholder", "value"];
/**
 * Whether the name of this element can hold this one, from every text that could make it: reading each name for
 * good would be felt at each click. true when that is not sure: a text pointed to, or in a shadow root.
 */
function mayBeNamed(element: Element, wanted: string): boolean {
  const labels = [...((element as HTMLInputElement).labels ?? [])];
  let text = "";
  for (const one of [element, ...labels].flatMap((root) => [root, ...root.getElementsByTagName("*")])) {
    if (one.localName.includes("-") || one.localName === "slot" || one.shadowRoot || one.hasAttribute("aria-labelledby")) return true;
    for (const name of NAMING) text += one.getAttribute(name) ?? "";
  }
  return [element.textContent, ...labels.map((label) => label.textContent), text].some((part) => packed(part ?? "").includes(wanted)) || isNamedByBrowser(element);
}
const isNamedByBrowser = (element: Element) => element instanceof HTMLInputElement && ["submit", "reset", "image"].includes(element.type);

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

function byLabel(element: Element, name: string): Locator | null {
  const labels = labelsOf(element);
  // Several labels, or a name that is not read as Playwright does.
  if (labels.length !== 1 || labels[0] !== name) return null;
  const locator = cleanLocator({ by: "label", name });
  if (!locator) return null;
  const found = exactness(element, name, document.querySelectorAll("[aria-label], [aria-labelledby], input, select, textarea, button"), labelsOf);
  // Playwright also reads the options of a list and the text of an area in the label around them.
  const wrapped = [...((element as HTMLInputElement).labels ?? [])].some((label) => label.querySelector("select, textarea, [contenteditable]"));
  return found && !(found.exact && wrapped) ? { ...locator, ...found } : null;
}

const isExposed = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && !element.closest('[aria-hidden="true"]');
function byRole(element: Element, role: StepRole | null, name: string): Locator | null {
  const locator = role && isExposed(element) ? cleanLocator({ by: "role", role, name }) : null;
  if (!locator) return null;
  const wanted = packed(name);
  const same = [...document.querySelectorAll(ROLE_HOLDERS)].filter((other) => other === element || (mayBeNamed(other, wanted) && roleOf(other) === role && isExposed(other)));
  const found = exactness(element, name, same, (other) => [nameOf(other)]);
  return found && { ...locator, ...found };
}

function byTestId(element: Element): Locator | null {
  const value = element.getAttribute("data-testid");
  return value && document.querySelectorAll(`[data-testid="${CSS.escape(value)}"]`).length === 1 ? cleanLocator({ by: "testid", value }) : null;
}

/** The name of the element, and the first of these that finds it alone: label for a field, role and name, data-testid, selector. */
export function describeTarget(element: Element): { name: string; locator: Locator | null } {
  const role = roleOf(element);
  const name = nameOf(element);
  const locator = (isField(element) ? byLabel(element, name) : null) ?? byRole(element, role, name) ?? byTestId(element) ?? cleanLocator({ by: "css", selector: selectorOf(element) });
  // The text of a large block names nothing.
  const named = role || element.matches(INTERACTIVE) || isField(element) || name.length <= 80;
  return { name: named ? name : "", locator };
}
