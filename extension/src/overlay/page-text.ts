// The secrets written in the page text, found even when the layout splits them into several
// nodes or sticks them to the word before, and the fields, whose content is never read. Runs in the page.

import { writtenRole } from "../../../src/core/accessibility.ts";
import { MASK, findJoinedSecrets, withoutCutValue } from "../../../src/core/secrets.ts";

/** Beyond this, the end of a text is not read. */
export const MAX_NODES = 1000;
export const MAX_CHARS = 10_000;

/** They hold what a person typed or chose. */
const FIELDS = new Set(["input", "textarea", "select", "option", "optgroup", "datalist"]);
const FIELD_ROLES = new Set<string | null>(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider"]);
export const isNativeField = (element: Element): boolean => FIELDS.has(element.localName);
export const isField = (element: Element): boolean =>
  isNativeField(element) || (element as HTMLElement).isContentEditable === true || FIELD_ROLES.has(writtenRole(element.getAttribute("role"), true));

export const outerOf = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null;
/** The element is a field, or a part of one: a <span> in an <option>. */
export function inField(element: Element): boolean {
  for (let at: Element | null = element; at; at = outerOf(at)) if (isField(at)) return true;
  return false;
}

/** An element in display: contents has no box, and its text is shown all the same: the box is the one of an element around it. */
export function isShown(element: Element): boolean {
  if (getComputedStyle(element).visibility !== "visible") return false;
  let box: Element | null = element;
  while (box && getComputedStyle(box).display === "contents") box = outerOf(box);
  return box?.checkVisibility() ?? true;
}
const textShown = (node: Node): boolean => !node.parentElement || isShown(node.parentElement);

const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "code", "em", "font", "i", "kbd", "mark", "s", "samp", "small", "span", "strong", "sub", "sup", "u", "var"]);

function blockOf(node: Node): Node | null {
  let parent = node.parentElement;
  while (parent && INLINE.has(parent.localName)) parent = parent.parentElement;
  return parent;
}

interface PageSecret {
  text: string;
  /** The pieces of this secret, node by node. */
  parts: Array<{ node: Text; from: number; to: number }>;
}

/** The nodes are read end to end; two blocks are separated by a line break. cut: the part of a node to read. */
export function pageSecrets(nodes: Text[], cut: (node: Text) => [from: number, to: number] = (node) => [0, node.length]): PageSecret[] {
  let joined = "";
  let block: Node | null = null;
  const places = nodes.map((node) => {
    const own = blockOf(node);
    if (own !== block) joined += "\n";
    block = own;
    const at = joined.length;
    const [from, to] = cut(node);
    joined += node.data.slice(from, to);
    return { node, at, skipped: from, length: to - from };
  });
  return findJoinedSecrets(joined, places.map((p) => p.at)).map(({ start, end }) => ({
    text: joined.slice(start, end),
    parts: places.flatMap(({ node, at, skipped, length }) => {
      const [from, to] = [Math.max(start, at) - at, Math.min(end, at + length) - at];
      return from < to ? [{ node, from: from + skipped, to: to + skipped }] : [];
    }),
  }));
}

/** The texts between the first and the last node, and those that go on around them in the same block. left: how many nodes may still be read. */
function around(nodes: Text[], left: { nodes: number }): { texts: Text[]; before: Set<Text> } {
  const [first, last] = [nodes[0]!, nodes.at(-1)!];
  const block = blockOf(first);
  const shown = textShown(first);
  const walker = first.ownerDocument.createTreeWalker(block ?? first.getRootNode(), NodeFilter.SHOW_TEXT);
  /** From a node, on one side, as far as the block or the limit goes. */
  const follow = (from: Text, step: () => Node | null, until?: Text): Text[] => {
    const found: Text[] = [];
    walker.currentNode = from;
    let passed = !until || from === until;
    for (let chars = 0; chars < MAX_CHARS && left.nodes-- > 0; ) {
      const node = step() as Text | null;
      if (!node) break;
      // What is typed in a field is not read, and does not cut a secret in two either, even in a block of its own (<textarea>).
      if (node.parentElement && inField(node.parentElement)) continue;
      if (passed && blockOf(node) !== block) break;
      passed ||= node === until;
      if (textShown(node) !== shown) continue;
      found.push(node);
      if (passed) chars += node.length;
    }
    return found;
  };
  const before = follow(first, () => walker.previousNode()).reverse();
  return { texts: [...before, first, ...follow(first, () => walker.nextNode(), last)], before: new Set(before) };
}

/**
 * The texts of these nodes without their secrets, even when a part of a secret is in an element that is not read:
 * a half of a token is not kept either. Each text stops at MAX_CHARS.
 */
export function maskedTexts(nodes: Text[]): Map<Text, string> {
  const head = (node: Text): [number, number] => [0, Math.min(node.length, MAX_CHARS)];
  const letters = new Map(nodes.map((node) => [node, node.data.slice(...head(node)).split("")]));
  const erase = (secrets: PageSecret[]) => {
    for (const { parts } of secrets) {
      let mask = MASK;
      for (const { node, from, to } of parts) {
        const own = letters.get(node)?.fill("", from, to);
        if (own) [own[from], mask] = [mask, ""];
      }
    }
  };
  erase(pageSecrets(nodes, head));
  const blocks = new Map<Node | null, Text[]>();
  for (const node of letters.keys()) {
    const block = blockOf(node);
    const own = blocks.get(block);
    if (own) own.push(node);
    else blocks.set(block, [node]);
  }
  const left = { nodes: 5 * MAX_NODES };
  for (const own of blocks.values()) {
    own.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const { texts, before } = around(own, left);
    // Of a long text before, the end is what touches.
    erase(pageSecrets(texts, (node) => (before.has(node) ? [Math.max(0, node.length - MAX_CHARS), node.length] : head(node))));
    // Not checked to the end: nothing is kept rather than a part of a secret.
    if (left.nodes <= 0) for (const node of own) letters.set(node, ["…"]);
  }
  return new Map([...letters].map(([node, own]) => [node, node.length > MAX_CHARS ? withoutEnd(own.join("")) : own.join("")]));
}

const UNSEEN = new Set(["script", "style", "noscript", "template"]);

/** The text shown in an element, without its secrets nor what is in a field. */
export function shownText(element: Element): string {
  if (inField(element)) return "";
  const pieces: Array<Text | " "> = [];
  let [nodes, chars, fields] = [0, 0, false];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    // At the limit, every node is taken: the loop below then stops.
    if (nodes++ >= MAX_NODES || node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    if (UNSEEN.has((node as Element).localName)) return NodeFilter.FILTER_REJECT;
    if (!isField(node as Element)) return NodeFilter.FILTER_ACCEPT;
    fields = true;
    return NodeFilter.FILTER_REJECT;
  });
  while (nodes <= MAX_NODES && chars < MAX_CHARS && walker.nextNode()) {
    const node = walker.currentNode;
    if (nodes > MAX_NODES) break;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).localName === "br") pieces.push(" ");
    } else if (textShown(node)) {
      pieces.push(node as Text);
      chars += (node as Text).length;
    }
  }
  const full = nodes > MAX_NODES || chars >= MAX_CHARS;
  const masked = maskedTexts(pieces.filter((piece) => piece !== " "));
  const untouched = [...masked].every(([node, text]) => node.data === text);
  // The browser's own reading is better (uppercase, tables), when there is nothing to take out.
  if (!full && !fields && untouched) return (element as HTMLElement).innerText ?? element.textContent ?? "";
  let block: Node | null = null;
  const text = pieces.map((piece) => {
    if (piece === " ") return piece;
    const own = blockOf(piece);
    const gap = own === block ? "" : " ";
    block = own;
    return gap + masked.get(piece)!;
  }).join("");
  return full ? withoutEnd(text) : text;
}

/** Up to the last space, or the last letter of a script written without spaces. */
const WHOLE_WORDS = /^[^]*[\s\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u;
/**
 * Where a reading stopped, the last word may be the start of a secret that no longer has its shape. The known shapes are
 * in ASCII: a letter of a script without spaces ends the word before. The value of a name such as "token" goes whole.
 */
export const withoutEnd = (text: string): string => `${withoutCutValue(WHOLE_WORDS.exec(text.trimEnd())?.[0] ?? "")}…`;
