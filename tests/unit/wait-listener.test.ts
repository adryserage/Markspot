import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LOCAL_SCOPE } from "../../src/core/model.ts";
import type { Agent } from "../../src/core/protocol.ts";
import { startWaitListener } from "../../src/mcp/wait-listener.ts";
import { dispatchPaths, liveListeners } from "../../src/store/dispatch.ts";
import { openAgentStore, openHostStore } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function setup(id: string, lingerMs = 60_000, agent?: Agent) {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-wait-"));
  dirs.push(dataDir);
  const config = { dataDir, scope: LOCAL_SCOPE, dispatchKey: randomBytes(32) };
  const host = await openHostStore(config);
  const note = sampleNote(id);
  await host.create(note, { zone: PNG, context: PNG });
  const waiter = startWaitListener({
    dataDir,
    store: await openAgentStore(config),
    name: "projet",
    auth: { key: config.dispatchKey, consumedDir: join(dataDir, "consumed") },
    lingerMs,
    beatMs: 50,
    ...(agent ? { agent } : {}),
  });
  return { dataDir, host, note, waiter };
}

test("the first wait announces the session; a send aimed at it is returned, then gone", async () => {
  const t = await setup("01JD8000000000000000000101");
  assert.deepEqual(await liveListeners(t.dataDir), [], "silent before any wait call");
  assert.equal(await t.waiter.next(), null);
  assert.deepEqual((await liveListeners(t.dataDir)).map((l) => l.name), ["projet"], "listed in the page");
  const sent = await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  assert.equal(sent.kind, "sent");
  const got = await t.waiter.next();
  assert.deepEqual(got?.open.map((n) => n.annotation.id), [t.note.id]);
  await t.waiter.complete(got!.dispatch);
  assert.deepEqual((await readdir(dispatchPaths(t.dataDir).claimed)).filter((n) => n.endsWith(".json")), []);
  assert.equal(await t.waiter.next(), null, "a delivered send never comes back");
  await t.waiter.stop();
  assert.deepEqual(await liveListeners(t.dataDir), [], "stop removes the heartbeat");
});

test("an interrupted wait puts the send back; a session that stops waiting leaves the page", async () => {
  const t = await setup("01JD8000000000000000000102", 150);
  await t.waiter.next();
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  const got = await t.waiter.next();
  await t.waiter.release(got!.dispatch);
  assert.equal((await readdir(dispatchPaths(t.dataDir).dispatch)).filter((n) => n.endsWith(".json")).length, 1, "back in the queue");
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(await liveListeners(t.dataDir), [], "gone after the linger window");
  assert.ok(await t.waiter.next(), "the next wait call announces again and takes the send");
  await t.waiter.stop();
});

test("the wait of Codex says its agent and takes only what is sent to Codex", async () => {
  const t = await setup("01JD8000000000000000000171", 60_000, "codex");
  await t.waiter.next();
  assert.deepEqual((await t.host.listeners("http://localhost:3000/prix")).map((l) => l.agent), ["codex"]);
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet", undefined, undefined, "claude-code");
  assert.equal(await t.waiter.next(), null, "a send aimed at Claude Code waits for Claude Code");
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet", undefined, undefined, "codex");
  assert.deepEqual((await t.waiter.next())?.open.map((n) => n.annotation.id), [t.note.id]);
  await t.waiter.stop();
});
