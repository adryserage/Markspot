// The secrets written in the page text, found even when the layout splits them into several
// nodes or sticks them to the word before. Runs in the page.

import { findJoinedSecrets } from "../../../src/core/secrets.ts";

const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "code", "em", "font", "i", "kbd", "mark", "s", "samp", "small", "span", "strong", "sub", "sup", "u", "var"]);

function blockOf(node: Node): Node | null {
  let parent = node.parentElement;
  while (parent && INLINE.has(parent.localName)) parent = parent.parentElement;
  return parent;
}

export interface PageSecret {
  text: string;
  /** The pieces of this secret, node by node. */
  parts: Array<{ node: Text; from: number; to: number }>;
}

/** The nodes are read end to end; two blocks are separated by a line break. */
export function pageSecrets(nodes: Text[]): PageSecret[] {
  let joined = "";
  let block: Node | null = null;
  const places = nodes.map((node) => {
    const own = blockOf(node);
    if (own !== block) joined += "\n";
    block = own;
    const at = joined.length;
    joined += node.data;
    return { node, at };
  });
  return findJoinedSecrets(joined, places.map((p) => p.at)).map(({ start, end }) => ({
    text: joined.slice(start, end),
    parts: places.flatMap(({ node, at }) => {
      const [from, to] = [Math.max(start, at) - at, Math.min(end, at + node.length) - at];
      return from < to ? [{ node, from, to }] : [];
    }),
  }));
}
