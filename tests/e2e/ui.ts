// Lire et cliquer l'overlay comme une personne : il est dans une racine shadow fermée, CDP la
// traverse (pierce) et on clique aux coordonnées.

import assert from "node:assert/strict";
import type { CDPSession, Page } from "playwright-core";

/** Attend au plus 10 s que check soit vrai ; l'assertion qui suit dit ce qui manque. */
export async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 100));
}

export type FlatNode = { nodeId: number; parentId?: number; nodeName: string; nodeType?: number; nodeValue?: string; attributes?: string[] };
let texts = new Map<number, string>();
export async function flat(cdp: CDPSession): Promise<FlatNode[]> {
  const nodes = ((await cdp.send("DOM.getFlattenedDocument", { depth: -1, pierce: true })) as { nodes: FlatNode[] }).nodes;
  texts = new Map();
  for (const n of nodes) if (n.nodeType === 3 && n.parentId !== undefined) texts.set(n.parentId, (texts.get(n.parentId) ?? "") + (n.nodeValue ?? ""));
  return nodes;
}
/** Le texte posé directement dans ce nœud, lu par le dernier flat(). */
export const textOf = (n: FlatNode): string => texts.get(n.nodeId) ?? "";
export const classes = (n: FlatNode) => {
  const a = n.attributes ?? [];
  const i = a.indexOf("class");
  return i >= 0 && i % 2 === 0 ? (a[i + 1] ?? "").split(/\s+/) : [];
};
export async function click(page: Page, cdp: CDPSession, pick: (n: FlatNode, text: string) => boolean, what: string) {
  for (const n of await flat(cdp)) {
    if (!pick(n, texts.get(n.nodeId) ?? "")) continue;
    try {
      await cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId: n.nodeId }); // une liste longue défile
      const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: n.nodeId })) as { model: { content: number[] } };
      const [x1, y1, x2, , , y3] = model.content as [number, number, number, number, number, number];
      if (x2 <= x1) continue;
      await page.mouse.click((x1 + x2) / 2, (y1 + y3) / 2);
      await page.waitForTimeout(700);
      return;
    } catch {
      // nœud caché : le suivant
    }
  }
  assert.fail(`${what} not found`);
}
export const button = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text === label;
