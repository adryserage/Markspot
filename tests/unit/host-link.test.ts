import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHostLink, type OpenPort } from "../../extension/src/link.ts";
import { createSyncGate } from "../../extension/src/sync-gate.ts";

const ABSENT = "Specified native messaging host not found.";
/** Chrome opens the port, then closes it when the local program is absent. */
const absent: OpenPort = (_onMessage, onClosed) => {
  setTimeout(() => onClosed(ABSENT), 5);
  return { postMessage: () => undefined, disconnect: () => undefined };
};
const silent: OpenPort = () => ({ postMessage: () => undefined, disconnect: () => undefined });

/** Wired as in background.ts. */
function start(t: TestContext, open: OpenPort, waitMs = 400) {
  const link = createHostLink(Promise.resolve(open));
  // Even when an assertion fails: a link left open reconnects forever and the file never ends.
  t.after(() => link.use(null));
  const gate = createSyncGate(waitMs);
  link.onUnreachable(() => gate.done());
  gate.expect();
  link.connect();
  return { link, gate };
}

test("without a local program, the first reply does not wait for its sync", async (t) => {
  const { link, gate } = start(t, absent, 10_000);
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started < 5_000, `waited ${Date.now() - started} ms`);
  assert.equal(link.lastError, ABSENT);
});

test("switching computers still waits for the new one's sync", async (t) => {
  const { link, gate } = start(t, silent);
  await new Promise((r) => setTimeout(r, 10));
  gate.expect();
  await link.use(silent);
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started >= 380, "the gate must not open when the port is replaced");
});

test("a local program that answered then stopped is a disconnection, not an absence", async (t) => {
  let close: (reason: string) => void = () => undefined;
  const link = createHostLink(Promise.resolve<OpenPort>((onMessage, onClosed) => {
    close = onClosed;
    return { postMessage: ({ requestId }) => void setTimeout(() => onMessage({ type: "pong", requestId, version: "0.6.0", node: "" })), disconnect: () => undefined };
  }));
  t.after(() => link.use(null));
  let unreachable = false;
  link.onUnreachable(() => (unreachable = true));
  await new Promise<void>((resolve) => {
    link.onConnected(resolve);
    link.connect();
  });
  close("Native host has exited.");
  assert.equal(link.connected, false);
  assert.equal(link.lastError, "Native host has exited.");
  assert.equal(unreachable, false);
});
