// Read and click the overlay like a person: it is in a closed shadow root, CDP goes
// through it (pierce) and we click at coordinates.

import assert from "node:assert/strict";
import type { CDPSession, Page } from "playwright-core";

/** Waits at most 10 s for check to be true; the assertion that follows says what is missing. */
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
/** The text placed directly in this node, read by the last flat(). */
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
      await cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId: n.nodeId }); // a long list scrolls
      const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: n.nodeId })) as { model: { content: number[] } };
      const [x1, y1, x2, , , y3] = model.content as [number, number, number, number, number, number];
      if (x2 <= x1) continue;
      await page.mouse.click((x1 + x2) / 2, (y1 + y3) / 2);
      await page.waitForTimeout(700);
      return;
    } catch {
      // hidden node: next one
    }
  }
  assert.fail(`${what} not found`);
}
export const button = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text === label;
