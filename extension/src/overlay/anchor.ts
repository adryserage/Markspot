// Décrit l'élément marqué pour que Claude le retrouve : dans le code (texte, attributs)
// et dans la page (sélecteur unique). Tourne dans la page.

import {
  ANCHOR_TEXT_MAX,
  STYLE_PROPS,
  redactAttribute,
  redactUrl,
  type ComputedStyles,
  type ElementAnchor,
} from "../../../src/core/model.ts";
import { MASK, findJoinedSecrets, findSecrets, maskSecrets } from "../../../src/core/secrets.ts";
import { uniqueSelector } from "../../../src/core/selector.ts";

const KEPT_ATTRIBUTES = ["id", "class", "name", "type", "role", "href", "src", "alt", "title", "placeholder", "for"];
const FORM_FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);
const MAX_ATTRIBUTE = 200;

function isUnique(selector: string, element: Element): boolean {
  // Un secret dans un attribut (aria-label="Copier ghp_…") ne sert pas de repère : le sélecteur est gardé tel quel.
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
  // « Token » collé à « ghp_… » par la mise en page cache le début de la clé : on lit chaque nœud.
  let joined = "";
  const starts: number[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    starts.push(joined.length);
    joined += (node as Text).data;
  }
  for (const { start, end } of findJoinedSecrets(joined, starts)) text = text.replaceAll(joined.slice(start, end), MASK);
  // Masqué avant la coupe : un jeton coupé n'a plus sa forme.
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
        // valeur qui n'est pas une adresse : gardée telle quelle
      }
    }
    kept[name] = value.slice(0, MAX_ATTRIBUTE);
  }
  return kept;
}

function stylesOf(element: Element): ComputedStyles {
  const computed = getComputedStyle(element);
  return Object.fromEntries(STYLE_PROPS.map((p) => [p, computed.getPropertyValue(p)])) as ComputedStyles;
}

export function describeElement(element: Element): ElementAnchor {
  return {
    selector: uniqueSelector(element, (selector) => isUnique(selector, element), CSS.escape),
    tag: element.localName,
    role: element.getAttribute("role"),
    text: visibleText(element),
    attributes: attributesOf(element),
    styles: stylesOf(element),
  };
}
