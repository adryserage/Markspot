import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LOCAL_SCOPE, type AnnotationId } from "../../src/core/model.ts";
import { startChannel } from "../../src/mcp/channel.ts";
import { dispatchPaths, liveListeners } from "../../src/store/dispatch.ts";
import { openAgentStore, openHostStore } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const until = async (check: () => Promise<boolean> | boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};

/** ackMs: long by default, so that a slow computer does not give the send back before the test looks. */
async function setup(id: string, ackMs = 60_000, read: () => Promise<void> = async () => undefined) {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-channel-"));
  dirs.push(dataDir);
  const config = { dataDir, scope: LOCAL_SCOPE, dispatchKey: randomBytes(32) };
  const host = await openHostStore(config);
  const note = sampleNote(id);
  await host.create(note, { zone: PNG, context: PNG });
  const pushed: string[] = [];
  const store = await openAgentStore(config);
  const channel = startChannel({
    dataDir,
    store: { ...store, get: async (noteId) => (await read(), store.get(noteId)) },
    name: "projet",
    auth: { key: config.dispatchKey, consumedDir: join(dataDir, "consumed") },
    push: async (content) => void pushed.push(content),
    ackMs,
    scanMs: 30,
    beatMs: 100,
  });
  const claimed = async () => (await readdir(dispatchPaths(dataDir).claimed).catch(() => [])).filter((n) => n.endsWith(".json"));
  const queued = async () => (await readdir(dispatchPaths(dataDir).dispatch).catch(() => [])).filter((n) => n.endsWith(".json"));
  return { dataDir, host, note, pushed, channel, claimed, queued };
}

test("a pushed send stays claimed until Claude opens one of its notes, then it is gone", async () => {
  const t = await setup("01JD8000000000000000000081");
  assert.ok(await until(async () => (await liveListeners(t.dataDir)).length === 1), "the session announces itself");
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  assert.ok(await until(() => t.pushed.length === 1));
  assert.equal((await t.claimed()).length, 1, "kept until Claude shows it got the notes");
  t.channel.seen(t.note.id as AnnotationId);
  assert.ok(await until(async () => (await t.claimed()).length === 0));
  assert.deepEqual(await t.queued(), []);
  await t.channel.stop();
});

test("with no sign from Claude, the send goes back to the queue and the session goes quiet until the next tool call", async () => {
  const t = await setup("01JD8000000000000000000082", 400);
  assert.ok(await until(async () => (await liveListeners(t.dataDir)).length === 1));
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  assert.ok(await until(() => t.pushed.length === 1));
  assert.ok(await until(async () => (await t.queued()).length === 1), "released after ackMs");
  assert.ok(await until(async () => (await liveListeners(t.dataDir)).length === 0), "and no longer listed in the page");
  assert.equal(t.pushed.length, 1, "quiet: no second push while nobody answers");
  t.channel.seen(); // Claude calls a tool: the session is there again
  assert.ok(await until(() => t.pushed.length === 2), "the send is pushed again");
  t.channel.seen(t.note.id as AnnotationId);
  assert.ok(await until(async () => (await t.claimed()).length === 0 && (await t.queued()).length === 0));
  await t.channel.stop();
});

test("a send whose notes are resolved meanwhile is completed without waiting", async () => {
  const t = await setup("01JD8000000000000000000083");
  assert.ok(await until(async () => (await liveListeners(t.dataDir)).length === 1));
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  assert.ok(await until(() => t.pushed.length === 1));
  await t.host.resolve(t.note.id as AnnotationId, "Réglée à la main", { kind: "user", id: "local", name: "local" });
  assert.ok(await until(async () => (await t.claimed()).length === 0));
  assert.deepEqual(await t.queued(), []);
  await t.channel.stop();
});

test("a send whose notes could not be read, the share cut off for a moment, is pushed later and not lost", async () => {
  let cut = true;
  let failed = 0;
  const t = await setup("01JD8000000000000000000084", 60_000, async () => {
    if (!cut) return;
    failed++;
    throw new Error("share cut off");
  });
  assert.ok(await until(async () => (await liveListeners(t.dataDir)).length === 1));
  await t.host.send([t.note.id], "http://localhost:3000/prix", "projet");
  assert.ok(await until(() => failed === 1));
  cut = false;
  const old = new Date(Date.now() - 2 * 60_000);
  await utimes(join(dispatchPaths(t.dataDir).claimed, (await t.claimed())[0]!), old, old);
  assert.ok(await until(() => t.pushed.length === 1), "pushed once the share is back");
  await t.channel.stop();
});
