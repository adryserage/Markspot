import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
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

async function setup(id: string, lingerMs = 60_000, agent?: Agent, options: { beatMs?: number; read?: () => Promise<void> } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-wait-"));
  dirs.push(dataDir);
  const config = { dataDir, scope: LOCAL_SCOPE, dispatchKey: randomBytes(32) };
  const host = await openHostStore(config);
  const note = sampleNote(id);
  await host.create(note, { zone: PNG, context: PNG });
  const store = await openAgentStore(config);
  const listen = (opts: { lingerMs: number; beatMs: number; read?: (() => Promise<void>) | undefined }) =>
    startWaitListener({
      dataDir,
      store: Object.assign(Object.create(store) as typeof store, {
        get: async (noteId: Parameters<typeof store.get>[0]) => {
          await opts.read?.();
          return store.get(noteId);
        },
      }),
      name: "projet",
      auth: { key: config.dispatchKey, consumedDir: join(dataDir, "consumed") },
      lingerMs: opts.lingerMs,
      beatMs: opts.beatMs,
      ...(agent ? { agent } : {}),
    });
  const waiter = listen({ lingerMs, beatMs: options.beatMs ?? 50, read: options.read });
  /** Sends while another session of the same name is announced: `waiter` has made no call yet. */
  const sendAhead = async () => {
    const other = listen({ lingerMs: 60_000, beatMs: 50 });
    await other.next();
    assert.equal((await host.send([note.id], "http://localhost:3000/prix", "projet")).kind, "sent");
    await other.stop();
  };
  return { dataDir, host, note, waiter, listen, sendAhead };
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const json = async (dir: string) => (await readdir(dir)).filter((n) => n.endsWith(".json"));

/** The session leaves the page once the linger window is over. */
async function gone(dataDir: string) {
  const deadline = Date.now() + 5000;
  while ((await liveListeners(dataDir)).length > 0 && Date.now() < deadline) await delay(20);
  assert.deepEqual(await liveListeners(dataDir), [], "gone after the linger window");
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
  await gone(t.dataDir);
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

test("a linger window that ends while the send is being taken does not interrupt the wait", async () => {
  for (let i = 0; i < 20; i++) {
    const t = await setup("01JD8000000000000000000103", 0, undefined, { beatMs: 1 });
    await t.sendAhead();
    const got = await t.waiter.next();
    assert.deepEqual(got?.open.map((n) => n.annotation.id), [t.note.id]);
    await t.waiter.complete(got!.dispatch);
    await t.waiter.stop();
  }
});

test("a note read for longer than the linger window is delivered once", async () => {
  const t = await setup("01JD8000000000000000000104", 150, undefined, { read: () => delay(400) });
  await t.sendAhead();
  const got = await t.waiter.next();
  assert.equal(await t.waiter.next(), null, "a second wait that overlaps");
  await delay(400);
  assert.equal((await liveListeners(t.dataDir)).length, 1, "listed until the send is confirmed");
  const paths = dispatchPaths(t.dataDir);
  const [claimed] = await json(paths.claimed);
  const copy = await readFile(join(paths.claimed, claimed!));
  await t.waiter.complete(got!.dispatch);
  assert.deepEqual(await json(paths.claimed), []);
  // Consumed: even back in the queue, the send is not given again.
  await writeFile(join(paths.dispatch, `${got!.dispatch.id}.json`), copy);
  const other = t.listen({ lingerMs: 60_000, beatMs: 50 });
  assert.equal(await other.next(), null);
  await other.stop();
  await gone(t.dataDir);
  await t.waiter.stop();
});

test("a send released after a long read goes back in the queue, then the session leaves", async () => {
  const t = await setup("01JD8000000000000000000105", 150, undefined, { read: () => delay(400) });
  await t.sendAhead();
  const got = await t.waiter.next();
  await t.waiter.release(got!.dispatch);
  assert.equal((await json(dispatchPaths(t.dataDir).dispatch)).length, 1);
  await gone(t.dataDir);
  await t.waiter.stop();
});

test("the linger window starts again when the send is confirmed", async () => {
  const t = await setup("01JD8000000000000000000106", 1000, undefined, { read: () => delay(1200) });
  await t.sendAhead();
  const got = await t.waiter.next();
  await t.waiter.complete(got!.dispatch);
  await delay(100);
  assert.equal((await liveListeners(t.dataDir)).length, 1);
  await gone(t.dataDir);
  await t.waiter.stop();
});

test("a wait that fails still lets the session leave the page", async () => {
  const t = await setup("01JD8000000000000000000107", 150, undefined, { read: () => Promise.reject(new Error("share cut off")) });
  await t.sendAhead();
  await assert.rejects(t.waiter.next(), /share cut off/);
  await gone(t.dataDir);
  await t.waiter.stop();
});

test("a send whose notes could not be read is given by a later wait of the same session", async () => {
  let cut = true;
  const t = await setup("01JD8000000000000000000108", 60_000, undefined, { read: async () => {
    if (cut) throw new Error("share cut off");
  } });
  await t.sendAhead();
  await assert.rejects(t.waiter.next(), /share cut off/);
  cut = false;
  const { claimed } = dispatchPaths(t.dataDir);
  const old = new Date(Date.now() - 2 * 60_000);
  for (const name of await json(claimed)) await utimes(join(claimed, name), old, old);
  const got = await t.waiter.next();
  assert.deepEqual(got?.open.map((n) => n.annotation.id), [t.note.id]);
  await t.waiter.complete(got!.dispatch);
  assert.deepEqual(await json(claimed), []);
  await t.waiter.stop();
});
