import assert from "node:assert/strict";
import { test } from "node:test";
import { createSyncGate } from "../../extension/src/sync-gate.ts";

test("after a wake-up, a reply waits for the host sync before reading the notes", async () => {
  const gate = createSyncGate(1000);
  gate.expect();
  let read = false;
  const reply = gate.ready().then(() => (read = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(read, false, "the reply must not read the notes before the sync");
  gate.done();
  await reply;
  assert.equal(read, true);
});

test("a host that never answers delays the first reply only, up to the limit", async () => {
  const gate = createSyncGate(50);
  gate.expect();
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started >= 45, "the first reply waits up to the limit");
  const again = Date.now();
  await gate.ready();
  assert.ok(Date.now() - again < 30, "later replies do not wait again");
});

test("without a pending connection, replies do not wait", async () => {
  const gate = createSyncGate(1000);
  const started = Date.now();
  await gate.ready();
  assert.ok(Date.now() - started < 30);
});

test("a reply asked before the connection goes through with the sync that follows it", async () => {
  const gate = createSyncGate(5000);
  gate.expect(); // the worker wakes up
  const started = Date.now();
  const reply = gate.ready();
  gate.expect(); // the local program answers: its sync starts
  gate.done();
  await reply;
  assert.ok(Date.now() - started < 2500, `waited ${Date.now() - started} ms, the limit is for a program that does not answer`);
});

test("the end of the sync of the computer left does not let the replies read the notes of the next one", async () => {
  const gate = createSyncGate(5000);
  const left = gate.expect();
  const next = gate.expect(); // another computer is chosen during the sync
  let read = false;
  const reply = gate.ready().then(() => (read = true));
  left();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(read, false, "read before the notes of the next computer");
  next();
  await reply;
});
