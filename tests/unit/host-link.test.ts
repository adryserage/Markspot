import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHostLink, type OpenPort } from "../../extension/src/link.ts";
import { encodeFrame, FrameDecoder } from "../../src/host/host.ts";
import type { Thread } from "../../src/core/model.ts";
import type { HostPush } from "../../src/core/protocol.ts";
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

test("a message over 1 MB comes in parts, and the extension puts it together", async (t) => {
  let receive: Parameters<OpenPort>[0] = () => undefined;
  const pings: unknown[] = [];
  const link = createHostLink(Promise.resolve<OpenPort>((onMessage) => {
    receive = onMessage;
    return { postMessage: (message) => void pings.push(message), disconnect: () => undefined };
  }));
  t.after(() => link.use(null));
  const pushes: HostPush[] = [];
  link.onPush((push) => pushes.push(push));
  link.connect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(pings, [{ type: "ping", requestId: 1, parts: true }], "an older local program ignores the field");
  // "é" and an emoji: the cuts fall inside characters of several bytes.
  const thread = { annotation: { id: "x", comment: `a${"é😀\"".repeat(400_000)}` }, resolution: null } as unknown as Thread;
  const frames = new FrameDecoder().push(encodeFrame({ type: "thread", thread }, true));
  assert.ok(frames.length > 3);
  for (const frame of frames) {
    assert.ok(frame.ok && JSON.stringify(frame.value).length <= 1024 * 1024, "Chrome closes the port for a longer one");
    receive(frame.value as Parameters<typeof receive>[0]);
  }
  receive({ type: "thread", thread: { ...thread, resolution: null } });
  assert.equal(pushes.length, 2);
  assert.deepEqual(pushes[0], { type: "thread", thread });
});

test("a local program slow to start is connected as soon as it answers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let receive: Parameters<OpenPort>[0] = () => undefined;
  const pings: number[] = [];
  const link = createHostLink(Promise.resolve<OpenPort>((onMessage) => {
    receive = onMessage;
    return { postMessage: ({ requestId }) => void pings.push(requestId), disconnect: () => undefined };
  }));
  t.after(() => link.use(null));
  let connections = 0;
  link.onConnected(() => connections++);
  link.connect();
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  await settle();
  t.mock.timers.tick(15_000);
  await settle();
  t.mock.timers.tick(15_000);
  await settle();
  assert.equal(link.connected, false);
  // It reads the requests in their order, the late ones too.
  for (const requestId of [...pings]) receive({ type: "pong", requestId, version: "0.6.0", node: "" });
  await settle();
  assert.deepEqual([link.connected, connections], [true, 1]);
});

test("a linked computer that a request did not reach is asked again, and not said to be connected", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let receive: Parameters<OpenPort>[0] = () => undefined;
  const pings: number[] = [];
  const link = createHostLink(Promise.resolve<OpenPort>((onMessage) => {
    receive = onMessage;
    return { postMessage: ({ requestId }) => void pings.push(requestId), disconnect: () => undefined };
  }));
  t.after(() => link.use(null));
  link.connect();
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  await settle();
  receive({ type: "rejected", requestId: pings[0]!, reason: "HTTP 502" });
  await settle();
  assert.equal(link.connected, false);
  t.mock.timers.tick(1_000);
  await settle();
  receive({ type: "pong", requestId: pings[1]!, version: "0.6.0", node: "" });
  await settle();
  assert.equal(link.connected, true);
});
