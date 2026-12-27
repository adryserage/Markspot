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
import { MASK, findSecrets, maskSecrets } from "../../../src/core/secrets.ts";
import { pageSecrets } from "./page-text.ts";
import { styleOriginsOf } from "./style-origin.ts";
import { uniqueSelector } from "../../../src/core/selector.ts";

const KEPT_ATTRIBUTES = ["id", "class", "name", "type", "role", "href", "src", "alt", "title", "placeholder", "for"];
const FORM_FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);

function isUnique(selector: string, element: Element): boolean {
  // A secret in an attribute (aria-label="Copy ghp_…") is not used as a landmark: the selector is stored as is.
  if (findSecrets(selector.replaceAll("\\", "")).length > 0) return false;
  try {
    const found = element.ownerDocument.querySelectorAll(selector);
    return found.length === 1 && found[0] === element;
  } catch {
    return false;
  }
}

function visibleText(element: Element): string {
  if (FORM_FIELDS.has(element.tagName)) return "";
  let text = (element as HTMLElement).innerText ?? element.textContent ?? "";
  const nodes: Text[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  // Longest first: a token can contain another one. Case-insensitive: text-transform changes innerText.
  const secrets = pageSecrets(nodes).map((secret) => secret.text).sort((x, y) => y.length - x.length);
  for (const secret of secrets) text = text.replace(new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), () => MASK);
  // Masked before the cut: a cut token no longer has its shape.
  return maskSecrets(text.replace(/\s+/g, " ").trim()).slice(0, ANCHOR_TEXT_MAX);
}

function attributesOf(element: Element): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const attribute of element.attributes) {
    const name = attribute.name;
    if (!KEPT_ATTRIBUTES.includes(name) && !name.startsWith("data-") && !name.startsWith("aria-")) continue;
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
  return {
    selector: uniqueSelector(element, (selector) => isUnique(selector, element), CSS.escape),
    tag: element.localName,
    role: element.getAttribute("role"),
    text,
    attributes,
    styles,
    ...(styleOrigins ? { styleOrigins } : {}),
  };
}
