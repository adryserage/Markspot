import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createHmac, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { readFile } from "node:fs/promises";
const readFileText = (f: string) => readFile(f, "utf8");
import type { AnnotationId } from "../../src/core/model.ts";
import {
  beat,
  chooseListener,
  claimNext,
  cleanName,
  completeClaim,
  dispatchPaths,
  pendingWork,
  liveListeners,
  projectOf,
  purgeDispatch,
  signPayload,
  touchClaim,
  writeDispatch,
  type Listener,
} from "../../src/store/dispatch.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
async function dataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "markspot-dispatch-"));
  dirs.push(dir);
  return dir;
}

const listener = (id: string, urlPrefix = "", startedAt = "2026-11-12T08:00:00.000Z", name = "projet"): Listener => ({
  id,
  name,
  urlPrefix,
  startedAt,
  pid: 1,
  host: "test",
});
const ids = ["01JD8000000000000000000001" as AnnotationId];
const KEY = randomBytes(32);
const AUTH = { key: KEY, consumedDir: join(tmpdir(), `markspot-consumed-${process.pid}-${Date.now()}`) };
after(async () => rm(AUTH.consumedDir, { recursive: true, force: true }));
const HASHES = ["h"];

test("chooseListener prefers the longest matching prefix, then the oldest", () => {
  const all = [
    listener("a", ""),
    listener("b", "http://localhost:3000", "2026-11-12T09:00:00.000Z"),
    listener("c", "http://localhost:3000", "2026-11-12T08:30:00.000Z"),
    listener("d", "https://autre.test"),
  ];
  assert.equal(chooseListener(all, "http://localhost:3000/prix")?.id, "c");
  assert.equal(chooseListener(all, "https://site.test/")?.id, "a");
  assert.equal(chooseListener([listener("d", "https://autre.test")], "http://x.test/"), undefined);
});

test("two listeners claiming at once: exactly one gets the dispatch", async () => {
  const dir = await dataDir();
  const a = listener("a");
  const b = listener("b");
  await beat(dir, a);
  await beat(dir, b);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/prix", to: "projet", hashes: HASHES, threads: HASHES });
  // After the grace period, both can take it: the rename lets only one through.
  const file = (await readdir(dispatchPaths(dir).dispatch)).find((n) => n.endsWith(".json"))!;
  const old = new Date(Date.now() - 60_000);
  await utimes(join(dispatchPaths(dir).dispatch, file), old, old);
  const results = await Promise.all([claimNext(dir, a, AUTH), claimNext(dir, b, AUTH)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(results.find(Boolean)?.ids, ids);
});

test("a fresh dispatch waits for the chosen listener; one that does not match never takes it", async () => {
  const dir = await dataDir();
  const general = listener("general", "", "2026-11-12T08:00:00.000Z");
  const site = listener("site", "http://localhost:3000", "2026-11-12T09:00:00.000Z");
  const other = listener("other", "https://autre.test");
  for (const l of [general, site, other]) await beat(dir, l);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/prix", to: "projet", hashes: HASHES, threads: HASHES });
  assert.equal(await claimNext(dir, other, AUTH), null);
  assert.equal(await claimNext(dir, general, AUTH), null, "inside the grace period, only the chosen listener takes it");
  assert.ok(await claimNext(dir, site, AUTH));
});

test("a dispatch sent while nobody listens waits for the next listener", async () => {
  const dir = await dataDir();
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/prix", to: "projet", hashes: HASHES, threads: HASHES });
  const late = listener("late");
  await beat(dir, late);
  assert.ok(await claimNext(dir, late, AUTH));
});

test("a malformed dispatch on a shared folder is ignored, a claim left by a dead listener comes back", async () => {
  const dir = await dataDir();
  const paths = dispatchPaths(dir);
  await mkdir(paths.dispatch, { recursive: true });
  await writeFile(join(paths.dispatch, "01JD8000000000000000000099.json"), JSON.stringify({ id: "../x", ids: "nope", url: 1 }));
  const me = listener("01JD8000000000000000000077");
  await beat(dir, me);
  assert.equal(await claimNext(dir, me, AUTH), null);
  // Dispatch claimed by a listener that died two minutes ago: taken over by the next one.
  await mkdir(paths.claimed, { recursive: true });
  const lost = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  const claimedFile = join(paths.claimed, `${lost.id}-01JD8000000000000000000066.json`);
  await rename(join(paths.dispatch, `${lost.id}.json`), claimedFile);
  const old = new Date(Date.now() - 120_000);
  await utimes(claimedFile, old, old);
  // The malformed file is removed: the queue is empty, the abandoned claim must still come back.
  await rm(join(paths.dispatch, "01JD8000000000000000000099.json"));
  const back = (await claimNext(dir, me, AUTH)) ?? (await claimNext(dir, me, AUTH));
  assert.equal(back?.id, lost.id);
});

test("a delivered dispatch never comes back, a fresh claim of a dead listener waits a minute", async () => {
  const dir = await dataDir();
  const a = listener("01JD8000000000000000000011");
  await beat(dir, a);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/prix", to: "projet", hashes: HASHES, threads: HASHES });
  const old = new Date(Date.now() - 120_000);
  for (const n of await readdir(dispatchPaths(dir).dispatch)) {
    if (n.endsWith(".json")) await utimes(join(dispatchPaths(dir).dispatch, n), old, old);
  }
  const got = await claimNext(dir, a, AUTH);
  assert.ok(got);
  // Listener a died just after claiming: its claim is recent, it stays.
  const b = listener("01JD8000000000000000000022");
  await beat(dir, b);
  assert.equal(await claimNext(dir, b, AUTH), null);
  assert.equal(await claimNext(dir, b, AUTH), null);
  await completeClaim(dir, got!, a, AUTH);
  assert.deepEqual(await readdir(dispatchPaths(dir).claimed), []);
});

test("a dispatch aimed at a project is taken only by that project, even after the grace period", async () => {
  const dir = await dataDir();
  const markspot = listener("01JD8000000000000000000031", "", "2026-11-12T08:00:00.000Z", "Markspot");
  const subv = listener("01JD8000000000000000000032", "", "2026-11-12T07:00:00.000Z", "Subvention.app");
  await beat(dir, markspot);
  await beat(dir, subv);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "Markspot", hashes: HASHES, threads: HASHES });
  const old = new Date(Date.now() - 60_000);
  for (const n of await readdir(dispatchPaths(dir).dispatch)) {
    if (n.endsWith(".json")) await utimes(join(dispatchPaths(dir).dispatch, n), old, old);
  }
  assert.equal(await claimNext(dir, subv, AUTH), null, "another project never takes it");
  assert.equal((await claimNext(dir, markspot, AUTH))?.to, "Markspot");
});

test("an aimed dispatch waits while its project restarts, then the new listener of that name takes it", async () => {
  const dir = await dataDir();
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "Markspot", hashes: HASHES, threads: HASHES });
  const restarted = listener("01JD8000000000000000000041", "", "2026-11-12T10:00:00.000Z", "Markspot");
  await beat(dir, restarted);
  assert.equal((await claimNext(dir, restarted, AUTH))?.to, "Markspot");
});

test("pendingWork sees a waiting dispatch and a claimed one, nothing else", async () => {
  const dir = await dataDir();
  assert.equal(await pendingWork(dir), "");
  const me = listener("01JD8000000000000000000052");
  await beat(dir, me);
  assert.equal(await pendingWork(dir), "", "a heartbeat is not work");
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  assert.notEqual(await pendingWork(dir), "");
  assert.ok(await claimNext(dir, me, AUTH));
  assert.notEqual(await pendingWork(dir), "", "a claim may come back if its listener dies");
});

test("dead heartbeats are ignored and purged", async () => {
  const dir = await dataDir();
  await beat(dir, listener("dead"));
  const file = join(dispatchPaths(dir).listeners, "dead.json");
  const old = new Date(Date.now() - 120_000);
  await utimes(file, old, old);
  assert.deepEqual(await liveListeners(dir), []);
  await purgeDispatch(dir);
  assert.deepEqual((await readdir(dispatchPaths(dir).listeners)).filter((n) => n.endsWith(".json")), []);
});

test("a dispatch aimed at a project on one machine is never taken by the same name on another", async () => {
  const dir = await dataDir();
  const linux = { ...listener("01JD8000000000000000000061", "", "2026-11-12T07:00:00.000Z", "site"), host: "ADMSI" };
  const windows = { ...listener("01JD8000000000000000000062", "", "2026-11-12T08:00:00.000Z", "site"), host: "AEGISZ2" };
  await beat(dir, linux);
  await beat(dir, windows);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "site", toHost: "AEGISZ2", hashes: HASHES, threads: HASHES });
  const old = new Date(Date.now() - 60_000);
  for (const n of await readdir(dispatchPaths(dir).dispatch)) {
    if (n.endsWith(".json")) await utimes(join(dispatchPaths(dir).dispatch, n), old, old);
  }
  assert.equal(await claimNext(dir, linux, AUTH), null, "same name, other machine: never, even after the grace period");
  assert.equal((await claimNext(dir, windows, AUTH))?.toHost, "AEGISZ2");
});

test("only a dispatch signed with this key is taken: none without key, a forged or altered one stays unclaimed", async () => {
  const dir = await dataDir();
  const me = listener("01JD8000000000000000000091");
  await beat(dir, me);
  const sent = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  assert.equal(await claimNext(dir, me, null), null, "no key on this machine: nothing is taken");
  assert.equal(await claimNext(dir, me, { key: randomBytes(32), consumedDir: AUTH.consumedDir }), null, "another key: nothing is taken");
  // Someone who can write to the share changes the address of a signed dispatch, or drops one without a signature.
  const file = join(dispatchPaths(dir).dispatch, `${sent.id}.json`);
  const raw = JSON.parse(await readFileText(file));
  await writeFile(file, JSON.stringify({ ...raw, url: "http://evil.test/" }));
  await writeFile(join(dispatchPaths(dir).dispatch, "01JD8000000000000000000092.json"), JSON.stringify({ ...raw, id: "01JD8000000000000000000092", sig: undefined }));
  assert.equal(await claimNext(dir, me, AUTH), null);
  assert.equal((await readdir(dispatchPaths(dir).dispatch)).filter((n) => n.endsWith(".json")).length, 2, "refused dispatches stay for the purge");
  await writeFile(file, JSON.stringify(raw));
  assert.equal((await claimNext(dir, me, AUTH))?.id, sent.id, "the untouched signed dispatch is taken");
  if (process.platform !== "win32") {
    assert.equal((await stat(dispatchPaths(dir).dispatch)).mode & 0o777, 0o700, "the dispatch folder is private");
  }
});

test("a delivered dispatch copied back later is refused, and so is one signed too long ago", async () => {
  const dir = await dataDir();
  const me = listener("01JD8000000000000000000093");
  await beat(dir, me);
  const sent = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  const copy = await readFileText(join(dispatchPaths(dir).dispatch, `${sent.id}.json`));
  const got = await claimNext(dir, me, AUTH);
  assert.equal(got?.id, sent.id);
  await completeClaim(dir, got!, me, AUTH);
  await writeFile(join(dispatchPaths(dir).dispatch, `${sent.id}.json`), copy); // replayed by someone who can write to the share
  assert.equal(await claimNext(dir, me, AUTH), null, "already delivered by this machine");
  // A correctly signed dispatch, but dated two days ago.
  const at = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const old = { id: "01JD8000000000000000000094", ids, url: "http://localhost:3000/", at, to: "projet", hashes: HASHES };
  await writeFile(join(dispatchPaths(dir).dispatch, `${old.id}.json`), JSON.stringify({ ...old, sig: signPayload(KEY, old) }));
  assert.equal(await claimNext(dir, me, AUTH), null, "too old to be taken");
});

test("a copy dropped next to a dispatch still waiting for its acknowledgement is ignored", async () => {
  const dir = await dataDir();
  const me = listener("01JD8000000000000000000095");
  await beat(dir, me);
  const sent = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  const copy = await readFileText(join(dispatchPaths(dir).dispatch, `${sent.id}.json`));
  assert.equal((await claimNext(dir, me, AUTH))?.id, sent.id); // pushed, not yet delivered
  await writeFile(join(dispatchPaths(dir).dispatch, `${sent.id}.json`), copy);
  const other = listener("01JD8000000000000000000096");
  await beat(dir, other);
  assert.equal(await claimNext(dir, other, AUTH), null, "the original is still claimed: the copy is not taken");
});

test("projectOf tells apart two folders of the same name, and finds the project from a subfolder", () => {
  const a = projectOf("app", join("/clients", "a", "app"));
  const b = projectOf("app", join("/clients", "b", "app"));
  assert.notEqual(a.dir, b.dir);
  assert.deepEqual([a.parent, b.parent], ["a", "b"]);
  assert.match(a.dir, /^[0-9a-f]{12}$/);
  assert.equal(projectOf("app", join("/clients", "a", "app", "src", "ui")).dir, a.dir, "markspot listen started from a subfolder");
  assert.notEqual(projectOf("autre", join("/clients", "a", "app")).dir, projectOf("autre", join("/clients", "b", "app")).dir, "a name given by hand");
});

test("a dispatch aimed at a folder is never taken by a project of the same name, and its folder is signed", async () => {
  const dir = await dataDir();
  const a = { ...listener("01JD8000000000000000000111", "", "2026-11-12T07:00:00.000Z", "app"), dir: "aaaaaaaaaaaa" };
  const b = { ...listener("01JD8000000000000000000112", "", "2026-11-12T08:00:00.000Z", "app"), dir: "bbbbbbbbbbbb" };
  const old = listener("01JD8000000000000000000113", "", "2026-11-12T06:00:00.000Z", "app");
  for (const l of [a, b, old]) await beat(dir, l);
  const sent = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "app", toHost: "test", toDir: "bbbbbbbbbbbb", hashes: HASHES, threads: HASHES });
  const file = join(dispatchPaths(dir).dispatch, `${sent.id}.json`);
  const past = new Date(Date.now() - 60_000);
  await utimes(file, past, past);
  assert.equal(await claimNext(dir, a, AUTH), null);
  assert.equal(await claimNext(dir, old, AUTH), null, "a listener that gives no folder");
  const raw = JSON.parse(await readFileText(file));
  await writeFile(file, JSON.stringify({ ...raw, toDir: "aaaaaaaaaaaa" }));
  assert.equal(await claimNext(dir, a, AUTH), null, "the folder cannot be changed on the share");
  await writeFile(file, JSON.stringify({ ...raw, toDir: undefined }));
  assert.equal(await claimNext(dir, a, AUTH), null, "nor removed");
  await writeFile(file, JSON.stringify(raw));
  assert.equal((await claimNext(dir, b, AUTH))?.toDir, "bbbbbbbbbbbb");
});

test("two agents in one folder: only the chosen one takes the dispatch, even after the grace period", async () => {
  const folder = { ...listener("01JD8000000000000000000121", "", "2026-11-12T07:00:00.000Z", "app"), dir: "aaaaaaaaaaaa" };
  const claude = folder;
  const codex = { ...folder, id: "01JD8000000000000000000122", agent: "codex" as const };
  const target = { ids, url: "http://localhost:3000/", to: "app", toHost: "test", toDir: "aaaaaaaaaaaa", hashes: HASHES, threads: HASHES };
  for (const [toAgent, mine, other] of [["codex", codex, claude], ["claude-code", claude, codex], [undefined, claude, codex]] as const) {
    const dir = await dataDir();
    await beat(dir, claude);
    await beat(dir, codex);
    assert.deepEqual((await liveListeners(dir)).map((l) => l.agent).sort(), ["codex", undefined]);
    const sent = await writeDispatch(dir, KEY, { ...target, ...(toAgent ? { toAgent } : {}) });
    assert.equal("toAgent" in sent, toAgent !== undefined);
    const past = new Date(Date.now() - 60_000);
    await utimes(join(dispatchPaths(dir).dispatch, `${sent.id}.json`), past, past);
    assert.equal(await claimNext(dir, other, AUTH), null, `for ${toAgent}, not for the other agent`);
    assert.equal((await claimNext(dir, mine, AUTH))?.id, sent.id);
  }
});

test("the target agent is signed: changed, removed, or moved to the folder, the dispatch is refused", async () => {
  const dir = await dataDir();
  const claude = { ...listener("01JD8000000000000000000131", "", undefined, "app"), dir: "aaaaaaaaaaaa" };
  const codex = { ...claude, id: "01JD8000000000000000000132", agent: "codex" as const };
  await beat(dir, claude);
  await beat(dir, codex);
  const sent = await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "app", toAgent: "codex", hashes: HASHES, threads: HASHES });
  const file = join(dispatchPaths(dir).dispatch, `${sent.id}.json`);
  const raw = JSON.parse(await readFileText(file));
  const past = new Date(Date.now() - 60_000);
  for (const change of [{ toAgent: "claude-code" }, { toAgent: undefined }, { toAgent: undefined, toDir: "codex" }, { toDir: null }, { toAgent: "other" }]) {
    await writeFile(file, JSON.stringify({ ...raw, ...change }));
    await utimes(file, past, past);
    for (const who of [claude, codex]) assert.equal(await claimNext(dir, who, AUTH), null, JSON.stringify(change));
  }
  await writeFile(file, JSON.stringify(raw));
  assert.equal((await claimNext(dir, codex, AUTH))?.toAgent, "codex");
});

test("a dispatch without an agent keeps the signature of the versions before Codex", () => {
  const key = Buffer.alloc(32, 7);
  const d = { id: "01JD8000000000000000000141", ids: ["01JD8000000000000000000001"], url: "http://localhost:3000/", at: "2026-12-25T00:00:00.000Z", to: "app", toHost: "test", hashes: ["h"] };
  const old = (extra: unknown[]) => createHmac("sha256", key).update(JSON.stringify(["markspot-dispatch-v1", d.id, d.ids, d.url, d.at, d.to, d.toHost, d.hashes, ...extra]), "utf8").digest("base64url");
  assert.equal(signPayload(key, d), old([]));
  assert.equal(signPayload(key, { ...d, toDir: "aaaaaaaaaaaa" }), old(["aaaaaaaaaaaa"]));
});

test("a claim of a living listener whose id has dashes is not put back in the queue", async () => {
  const dir = await dataDir();
  const relay = listener("t3-03ce6d51-cce5");
  await beat(dir, relay);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  assert.ok(await claimNext(dir, relay, AUTH));
  const [name] = (await readdir(dispatchPaths(dir).claimed)).filter((n) => n.endsWith(".json"));
  const past = new Date(Date.now() - 120_000);
  await utimes(join(dispatchPaths(dir).claimed, name!), past, past);
  const other = listener("01JD8000000000000000000114", "", undefined, "autre");
  await beat(dir, other);
  await claimNext(dir, other, AUTH);
  assert.deepEqual((await readdir(dispatchPaths(dir).claimed)).filter((n) => n.endsWith(".json")), [name]);
});

test("a name cut on a space stays the same when it is read back: its dispatch is taken", async () => {
  for (const raw of [`${"x".repeat(79)} projet`, `${"x".repeat(79)}💥`, `  ${"é ".repeat(60)}`]) {
    const name = cleanName(raw);
    assert.equal(cleanName(name), name);
    assert.ok(name.isWellFormed());
    const dir = await dataDir();
    const me = listener("01JD8000000000000000000063", "", undefined, name);
    await beat(dir, me);
    const to = (await liveListeners(dir))[0]!.name;
    await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to, hashes: HASHES, threads: HASHES });
    assert.ok(await claimNext(dir, me, AUTH), raw);
  }
});

test("a computer whose clock is late keeps its claim: its age is read on the clock of the folder", async () => {
  const dir = await dataDir();
  const me = listener("01JD8000000000000000000064");
  await beat(dir, me);
  await writeDispatch(dir, KEY, { ids, url: "http://localhost:3000/", to: "projet", hashes: HASHES, threads: HASHES });
  const claims = async () => (await readdir(dispatchPaths(dir).claimed)).length;
  mock.timers.enable({ apis: ["Date"], now: Date.now() - 2 * 60 * 60 * 1000 });
  try {
    const dispatch = await claimNext(dir, me, AUTH);
    assert.ok(dispatch);
    await purgeDispatch(dir);
    assert.equal(await claims(), 1, "after the claim");
    await touchClaim(dir, dispatch, me);
    await purgeDispatch(dir);
    assert.equal(await claims(), 1, "after its refresh");
  } finally {
    mock.timers.reset();
  }
});
