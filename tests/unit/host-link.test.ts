import assert from "node:assert/strict";
import { test } from "node:test";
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
function start(open: OpenPort) {
  const link = createHostLink(Promise.resolve(open));
  const gate = createSyncGate(400);
  link.onUnreachable(() => gate.done());
  gate.expect();
  link.connect();
  return { link, gate };
}

test("without a local program, the first reply does not wait for its sync", async () => {
  const { link, gate } = start(absent);
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started < 200, `waited ${Date.now() - started} ms`);
  assert.equal(link.lastError, ABSENT);
  await link.use(null);
});

test("switching computers still waits for the new one's sync", async () => {
  const { link, gate } = start(silent);
  await new Promise((r) => setTimeout(r, 10));
  gate.expect();
  await link.use(silent);
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started >= 380, "the gate must not open when the port is replaced");
  await link.use(null);
});

test("a local program that answered then stopped is a disconnection, not an absence", async () => {
  let close: (reason: string) => void = () => undefined;
  const link = createHostLink(Promise.resolve<OpenPort>((onMessage, onClosed) => {
    close = onClosed;
    return { postMessage: ({ requestId }) => void setTimeout(() => onMessage({ type: "pong", requestId, version: "0.6.0", node: "" })), disconnect: () => undefined };
  }));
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
  await link.use(null);
});
