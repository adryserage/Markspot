// Ce qu'il faut couvrir avant une capture : champs sensibles, secrets écrits dans la page, et
// cadres d'un autre site, dont Markspot ne peut pas lire le contenu. Tourne dans la page.

import { union, visiblePart } from "../../../src/core/geometry.ts";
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

function labelledBy(field: Element): string[] {
  const root = field.getRootNode() as Document | ShadowRoot;
  const ids = field.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
  return ids.map((id) => (id && root.getElementById?.(id)?.textContent) || "");
}

function reasonOf(field: HTMLInputElement): MaskReason | null {
  if (NOT_TEXT.has(field.type)) return null;
  // Un champ vide ne cache rien, sauf si le navigateur y montre déjà ce qu'il a rempli.
  if (field.value === "" && !field.matches(":autofill")) return null;
  const labels = [...(field.labels ?? [])].map((label) => label.textContent ?? "");
  const names = [field.name, field.id, field.placeholder ?? "", field.getAttribute("aria-label") ?? "", ...labels, ...labelledBy(field)];
  return fieldReason(field.type, field.getAttribute("autocomplete") ?? "", names) ?? (findSecrets(field.value).length > 0 ? "secret" : null);
}

function shadowOf(element: Element): ShadowRoot | null {
  try {
    return chrome.dom.openOrClosedShadowRoot(element as HTMLElement);
  } catch {
    return element.shadowRoot; // SVG, ou API absente
  }
}

const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "code", "em", "font", "i", "kbd", "mark", "s", "samp", "small", "span", "strong", "sub", "sup", "u", "var"]);
const UNSEEN = new Set(["script", "style", "noscript", "template"]);

function blockOf(node: Node): Node | null {
  let parent = node.parentElement;
  while (parent && INLINE.has(parent.localName)) parent = parent.parentElement;
  return parent;
}

/**
 * Les secrets écrits dans ces nœuds de texte. Nœud par nœud, puis bout à bout : la coloration
 * d'un bloc de code coupe un jeton en plusieurs nœuds. Deux blocs sont séparés par un retour à la ligne.
 */
function secretRects(nodes: Text[]): DOMRect[] {
  const rects: DOMRect[] = [];
  const cover = (node: Text, start: number, end: number) => {
    const range = node.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    rects.push(...range.getClientRects());
  };
  let joined = "";
  let block: Node | null = null;
  const places = nodes.map((node) => {
    for (const { start, end } of findSecrets(node.data)) cover(node, start, end);
    const own = blockOf(node);
    if (own !== block) joined += "\n";
    block = own;
    const at = joined.length;
    joined += node.data;
    return { node, at };
  });
  for (const { start, end } of findSecrets(joined)) {
    for (const { node, at } of places) {
      const [from, to] = [Math.max(start, at), Math.min(end, at + node.length)];
      if (from < to) cover(node, from - at, to - at);
    }
  }
  return rects;
}

function scan(root: Node, toWindow: ToWindow, skip: Element, found: MaskBox[]): void {
  const doc = root.ownerDocument ?? (root as Document);
  const add = (rect: Rect, reason: MaskReason) => {
    if (rect.width > 0 && rect.height > 0) found.push({ rect: toWindow(rect), reason });
  };
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!UNSEEN.has(node.parentElement?.localName ?? "")) texts.push(node as Text);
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
      // Un cadre transparent en plein écran (publicité) ne montre rien : le couvrir noircirait la page.
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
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
  for (const rect of secretRects(texts)) add(rect, "secret");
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

/**
 * Les rectangles d'une page en mouvement : chacun couvre son trajet entre deux lectures, et autant
 * de chaque côté, car l'image vient après la seconde.
 */
export function swept(before: MaskBox[], after: MaskBox[]): MaskBox[] {
  if (before.length !== after.length) return [...before, ...after];
  return before.map(({ rect: a, reason }, i) => {
    const b = after[i]!.rect;
    const [dx, dy] = [2 * Math.abs(b.x - a.x), 2 * Math.abs(b.y - a.y)];
    const all = union(a, b);
    const rect = visiblePart({ x: all.x - dx, y: all.y - dy, width: all.width + 2 * dx, height: all.height + 2 * dy }, innerWidth, innerHeight);
    return { rect: rect ?? b, reason };
  });
}
