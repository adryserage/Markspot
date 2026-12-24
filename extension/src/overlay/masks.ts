// Ce qu'il faut couvrir avant une capture : champs sensibles, secrets écrits dans la page, et
// cadres d'un autre site, dont Markspot ne peut pas lire le contenu. Tourne dans la page.

import { visiblePart } from "../../../src/core/geometry.ts";
import type { Rect } from "../../../src/core/model.ts";
import { fieldReason, findSecrets, type MaskReason } from "../../../src/core/secrets.ts";
import type { MaskBox } from "../messages.ts";

const FIELDS = new Set(["input", "textarea", "select"]);
const NOT_TEXT = new Set(["checkbox", "radio", "button", "submit", "reset", "image", "range", "color", "file", "hidden"]);
type ToWindow = (rect: Rect) => Rect;

/**
 * L'intérieur d'un élément, sans sa bordure : la capture montre encore la forme du champ.
 * Bordure lue dans les styles : pour un input, clientLeft compte aussi la marge intérieure.
 */
function inside(element: HTMLElement): { box: Rect; scale: number } {
  const outer = element.getBoundingClientRect();
  const scale = element.offsetWidth > 0 ? outer.width / element.offsetWidth : 1;
  const style = getComputedStyle(element);
  const border = (side: "left" | "top" | "right" | "bottom") => parseFloat(style.getPropertyValue(`border-${side}-width`)) * scale || 0;
  const [left, top] = [border("left"), border("top")];
  return {
    box: { x: outer.x + left, y: outer.y + top, width: outer.width - left - border("right"), height: outer.height - top - border("bottom") },
    scale,
  };
}

function reasonOf(field: HTMLInputElement): MaskReason | null {
  if (NOT_TEXT.has(field.type)) return null;
  // Un champ vide ne cache rien, sauf si le navigateur y montre déjà ce qu'il a rempli.
  if (field.value === "" && !field.matches(":autofill")) return null;
  const labels = [...(field.labels ?? [])].map((label) => label.textContent ?? "");
  const names = [field.name, field.id, field.placeholder ?? "", field.getAttribute("aria-label") ?? "", ...labels];
  return fieldReason(field.type, field.getAttribute("autocomplete") ?? "", names) ?? (findSecrets(field.value).length > 0 ? "secret" : null);
}

function shadowOf(element: Element): ShadowRoot | null {
  try {
    return chrome.dom.openOrClosedShadowRoot(element as HTMLElement);
  } catch {
    return element.shadowRoot; // SVG, ou API absente
  }
}

function scan(root: Node, toWindow: ToWindow, skip: Element, found: MaskBox[]): void {
  const doc = root.ownerDocument ?? (root as Document);
  const add = (rect: Rect, reason: MaskReason) => {
    if (rect.width > 0 && rect.height > 0) found.push({ rect: toWindow(rect), reason });
  };
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      for (const { start, end } of findSecrets((node as Text).data)) {
        const range = doc.createRange();
        range.setStart(node, start);
        range.setEnd(node, end);
        for (const rect of range.getClientRects()) add(rect, "secret");
      }
      continue;
    }
    const element = node as HTMLElement;
    if (element === skip) continue;
    const shadow = shadowOf(element);
    if (shadow) scan(shadow, toWindow, skip, found);
    if (FIELDS.has(element.localName)) {
      const reason = reasonOf(element as HTMLInputElement);
      if (reason && element.checkVisibility({ visibilityProperty: true })) add(inside(element).box, reason);
    } else if (element.localName === "iframe" || element.localName === "frame") {
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      const { box, scale } = inside(element);
      const inner = (element as HTMLIFrameElement).contentDocument;
      if (!inner) {
        add(box, "frame");
        continue;
      }
      const style = getComputedStyle(element);
      const left = box.x + parseFloat(style.paddingLeft) * scale;
      const top = box.y + parseFloat(style.paddingTop) * scale;
      scan(inner, (r) => toWindow({ x: left + r.x * scale, y: top + r.y * scale, width: r.width * scale, height: r.height * scale }), skip, found);
    }
  }
}

/** Les parties visibles à couvrir, en px CSS de la fenêtre. host : l'élément de Markspot, à ignorer. */
export function findMasks(host: Element): MaskBox[] {
  const found: MaskBox[] = [];
  // Zoom au pincement : l'image montre la partie agrandie.
  const zoom = visualViewport;
  const toWindow: ToWindow = (r) =>
    zoom && zoom.scale !== 1
      ? { x: (r.x - zoom.offsetLeft) * zoom.scale, y: (r.y - zoom.offsetTop) * zoom.scale, width: r.width * zoom.scale, height: r.height * zoom.scale }
      : r;
  scan(document, toWindow, host, found);
  return found.flatMap(({ rect: { x, y, width, height }, reason }) => {
    const rect = visiblePart({ x: x - 1, y: y - 1, width: width + 2, height: height + 2 }, innerWidth, innerHeight);
    return rect ? [{ rect, reason }] : [];
  });
}

/** Vrai si tout ce qui est à couvrir maintenant l'était déjà, à un pixel près. */
export function covered(now: MaskBox[], painted: MaskBox[]): boolean {
  return now.every(({ rect: a }) =>
    painted.some(({ rect: b }) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1),
  );
}
