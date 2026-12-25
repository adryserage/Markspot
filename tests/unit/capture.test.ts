import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { visibleTab } from "../../extension/src/capture.ts";

const TAB = { id: 1, windowId: 7 };
const QUOTA = "This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.";
afterEach(() => void delete (globalThis as { chrome?: unknown }).chrome);

/** A fake window. active: the active tab at each question; shots: each capture, an image or an error. */
function fakeWindow(active: number[], shots: Array<string | Error>): { taken: number } {
  const seen = { taken: 0 };
  let asked = 0;
  (globalThis as { chrome?: unknown }).chrome = {
    tabs: {
      query: async ({ windowId }: { windowId: number }) => (assert.equal(windowId, 7), [{ id: active[Math.min(asked++, active.length - 1)] }]),
      captureVisibleTab: async () => {
        const shot = shots[seen.taken++];
        if (typeof shot !== "string") throw shot;
        return shot;
      },
    },
  };
  return seen;
}

test("the image of the tab that asks is given, even after Chrome's limit", async () => {
  fakeWindow([1], ["a"]);
  assert.equal(await visibleTab(TAB), "a");
  const seen = fakeWindow([1], [new Error(QUOTA), "b"]);
  assert.equal(await visibleTab(TAB), "b");
  assert.equal(seen.taken, 2);
});

test("another tab is never captured, nor its image kept", async () => {
  const before = fakeWindow([2], ["other"]);
  await assert.rejects(visibleTab(TAB), /No tab/);
  assert.equal(before.taken, 0);
  fakeWindow([1, 2], ["other"]);
  await assert.rejects(visibleTab(TAB), /No tab/, "changed during the capture");
  const waiting = fakeWindow([1, 2], [new Error(QUOTA), "other"]);
  await assert.rejects(visibleTab(TAB), /No tab/, "changed during the wait");
  assert.equal(waiting.taken, 1);
});

test("any other error, or the limit twice, gives up", async () => {
  const other = fakeWindow([1], [new Error("denied")]);
  await assert.rejects(visibleTab(TAB), /denied/);
  assert.equal(other.taken, 1);
  fakeWindow([1], [new Error(QUOTA), new Error(QUOTA)]);
  await assert.rejects(visibleTab(TAB), /quota/);
});
