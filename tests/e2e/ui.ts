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
  let replaced = true;
  for (let left = 5; replaced && left > 0; left--) {
    replaced = false;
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
      } catch (error) {
        // Hidden node: next one. A node drawn again since it was read, as a pin is when its note is saved: read again.
        if (String(error).includes("Could not find node")) replaced = true;
      }
    }
  }
  assert.fail(`${what} not found`);
}
/** Does this node take room on the page? */
export const isVisible = (cdp: CDPSession, { nodeId }: FlatNode) => cdp.send("DOM.getBoxModel", { nodeId }).then(() => true, () => false);
export const button = (label: string) => (n: FlatNode, text: string) => n.nodeName === "BUTTON" && text === label;
/** The host element's two attributes are there when a field is open, and only then. */
export async function assertModal(page: Page, open: boolean, when: string) {
  const expected = open ? "dialog,true" : ",";
  const seen = () => page.evaluate(() => {
    const host = document.querySelector("markspot-overlay")!;
    return [host.getAttribute("role"), host.getAttribute("aria-modal")].join();
  });
  await until(async () => (await seen()) === expected);
  assert.equal(await seen(), expected, when);
}
/**
 * Waits for the open field to take the typing. assertModal is not enough: the attributes are there
 * as soon as the iframe is in the page, before it is ready and focused. The page sees the focus on
 * the host element only; without a compose frame, the field is the plain one. The focus alone is not
 * enough either: the menu has it before the field exists, and the frame has no address at first.
 */
export async function assertTyping(page: Page, when: string) {
  const typing = async () => {
    // A button of the menu gives the host element the focus too: the field must be open as well.
    const onField = () => {
      const host = document.querySelector("markspot-overlay");
      return document.activeElement === host && host?.getAttribute("aria-modal") === "true";
    };
    if (!(await page.evaluate(onField))) return false;
    const frames = page.frames().filter((f) => f.url().includes("/compose-frame.html"));
    const focused = await Promise.all(frames.map((f) => f.evaluate(() => document.activeElement?.id === "field").catch(() => false)));
    if (frames.length > 0) return focused.includes(true);
    // No compose frame: the plain field, unless the frame is there and has no address yet.
    return !page.frames().some((f) => f !== page.mainFrame() && ["", "about:blank"].includes(f.url()));
  };
  await until(typing);
  assert.ok(await typing(), when);
}
