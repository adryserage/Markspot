// Describes the marked element so Claude can find it again: in the code (text, attributes)
// and in the page (unique selector). Runs in the page.

import {
  ANCHOR_TEXT_MAX,
  STYLE_PROPS,
  VALUE_MAX,
  redactAttribute,
  redactUrl,
  type ComputedStyles,
  type ElementAnchor,
} from "../../../src/core/model.ts";
import { findSecrets, maskSecrets } from "../../../src/core/secrets.ts";
import { accessibilityOf } from "./accessibility.ts";
import { shownText } from "./page-text.ts";
import { styleOriginsOf } from "./style-origin.ts";
import { uniqueSelector } from "../../../src/core/selector.ts";

const KEPT_ATTRIBUTES = ["id", "class", "name", "type", "role", "href", "src", "alt", "title", "placeholder", "for"];
/** What a person set in a slider or a field made by the page. */
const VALUES = new Set(["aria-valuetext", "aria-valuenow"]);

/** [name="value"] in a selector, the value as CSS.escape wrote it. */
const QUOTED = /\[([\w-]+)="((?:[^"\\]|\\.)*)"\]/g;

function isUnique(selector: string, element: Element): boolean {
  // A secret in an attribute (aria-label="Copy ghp_…", or "Password: …") is not used as a landmark: the selector is stored as is.
  // What CSS.escape wrote is read back: a tab is "\9 ", a colon "\:".
  const plain = (text: string) => text.replace(/\\(?:([\da-f]{1,6}) ?|([^]))/gi, (_all, code: string | undefined, char: string) => (code ? String.fromCodePoint(Number.parseInt(code, 16)) : char));
  if (findSecrets(plain(selector)).length > 0) return false;
  for (const [, name, value] of selector.matchAll(QUOTED)) if (redactAttribute(name!, plain(value!)) !== plain(value!)) return false;
  try {
    const found = element.ownerDocument.querySelectorAll(selector);
    return found.length === 1 && found[0] === element;
  } catch {
    return false;
  }
}

// Masked before the cut: a cut token no longer has its shape.
const visibleText = (element: Element): string => maskSecrets(shownText(element).replace(/\s+/g, " ").trim()).slice(0, ANCHOR_TEXT_MAX);

export const selectorOf = (element: Element): string => uniqueSelector(element, (selector) => isUnique(selector, element), CSS.escape);

function attributesOf(element: Element): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const attribute of element.attributes) {
    const name = attribute.name;
    if (!KEPT_ATTRIBUTES.includes(name) && !name.startsWith("data-") && !name.startsWith("aria-")) continue;
    if (VALUES.has(name)) continue;
    let value = redactAttribute(name, attribute.value);
    if (name === "href" || name === "src") {
      try {
        value = redactUrl(new URL(value, element.ownerDocument.baseURI).toString());
      } catch {
        // value that is not an address: kept as is
      }
    }
    kept[name] = value.slice(0, VALUE_MAX);
  }
  return kept;
}

function stylesOf(element: Element): ComputedStyles {
  const computed = getComputedStyle(element);
  return Object.fromEntries(STYLE_PROPS.map((p) => [p, computed.getPropertyValue(p)])) as ComputedStyles;
}

/** What a note keeps of an element to tell later whether it changed, sensitive parts masked. */
export function readElement(element: Element): Pick<ElementAnchor, "text" | "attributes" | "styles"> {
  return { text: visibleText(element), attributes: attributesOf(element), styles: stylesOf(element) };
}

export function describeElement(element: Element): ElementAnchor {
  const { text, attributes, styles } = readElement(element);
  const styleOrigins = styleOriginsOf(element, styles);
  const accessibility = accessibilityOf(element);
  return {
    selector: selectorOf(element),
    tag: element.localName,
    role: element.getAttribute("role"),
    text,
    attributes,
    styles,
    ...(styleOrigins ? { styleOrigins } : {}),
    ...(accessibility ? { accessibility } : {}),
  };
}
