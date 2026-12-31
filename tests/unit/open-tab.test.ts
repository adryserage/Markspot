import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { BrowserContext, CDPSession, Page } from "playwright-core";
import { openTab } from "../e2e/extension.ts";

test("a key that Chrome never answers for does not hold a test up, and a refused one still fails", async () => {
  let answer: () => Promise<void> = () => new Promise(() => {});
  const page = { evaluate: async () => true, bringToFront: async () => {}, keyboard: { press: () => answer() } } as unknown as Page;
  const opened = await openTab({ send: async () => ({}) } as unknown as CDPSession, { waitForEvent: async () => page } as unknown as BrowserContext, "http://127.0.0.1/");
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let done = false;
    void opened.keyboard.press("Escape").then(() => (done = true));
    mock.timers.tick(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(done);
    answer = () => Promise.reject(new Error("closed"));
    await assert.rejects(opened.keyboard.press("Escape"), /closed/);
  } finally {
    mock.timers.reset();
  }
});
