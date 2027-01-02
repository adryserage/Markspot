// "Send to Claude" dispatches and listening sessions, in the notes folder.
//
//   <dataDir>/.dispatch/<id>.json              dispatch written by the host (temporary file, then rename)
//   <dataDir>/.dispatch/.claimed/<id>-<l>.json  dispatch claimed by listener <l> (exclusive rename)
//   <dataDir>/.listeners/<l>.json              heartbeat of a listener, rewritten every 10 s
//
// Renaming a dispatch to a unique name succeeds for one listener only: the other gets
// ENOENT. Ages are measured against the clock of the file system (mtime of a file just
// written): two computers on a share do not have the same time.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ulid } from "ulid";
import { cutText, isWhollyTrusted, underUrl, type AnnotationId, type Thread } from "../core/model.ts";
import { AGENTS, agentOf, type Agent, type PublicListener } from "../core/protocol.ts";
import { PROJECT_DIR } from "../core/schema.ts";
import { DIR_MODE, FILE_MODE, renameRetry, type ThreadReader } from "./store.ts";

export interface Dispatch {
  id: string;
  ids: AnnotationId[];
  /** Address of the page the dispatch was sent from. */
  url: string;
  at: string;
  /** Name of the target project: only listeners with this name take it. Absent in old dispatches. */
  to?: string;
  /** Target computer, with to: only the listener with this name on this computer takes it. */
  toHost?: string;
  /** Target folder, when the chosen listener gave its own: another project with the same name does not take it. */
  toDir?: string;
  /** Target agent, written for Codex, or when both agents listen in the folder. Absent: Claude Code. */
  toAgent?: Agent;
  /** commentHash of each note's comment, in the order of ids. */
  hashes: string[];
  /** threadHash of each note, in the order of ids. Absent in a dispatch from before 0.6.1. */
  threads?: string[];
  /** HMAC-SHA256 of the dispatch with the computer's key (signPayload). */
  sig: string;
}

// ------------------------------------------------------------------- dispatch signing
//
// The notes folder can be a network share: anyone who can write to it could drop a dispatch
// there and wake a Claude session. Only a dispatch signed with the key of the owner's
// computers (kept outside the notes folder) is taken.

const KEY_BYTES = 32;

/** What it takes to accept a dispatch: the key, and the local list of dispatches already delivered. */
export interface DispatchAuth {
  key: Buffer;
  /** Local folder, next to the key: a delivered dispatch that is copied back later is never taken again. */
  consumedDir: string;
}

/** Beyond this, a signed dispatch is too old (or dated in the future): a replayed copy is refused. */
const MAX_DISPATCH_AGE_MS = 25 * 60 * 60 * 1000;

/** Twice the date window: the clocks of the two computers can differ. */
const CONSUMED_KEEP_MS = 2 * MAX_DISPATCH_AGE_MS;

/** One empty file per delivered dispatch, in a local folder: no shared write to lose. */
async function isConsumed(dir: string, id: string): Promise<boolean> {
  try {
    const at = (await stat(join(dir, id))).mtimeMs;
    return Date.now() - at < CONSUMED_KEEP_MS;
  } catch {
    return false;
  }
}

async function markConsumed(dir: string, id: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await writeFile(join(dir, id), "", { mode: FILE_MODE });
}

/** Removes the marks older than CONSUMED_KEEP_MS: the signed date of such a dispatch already refuses it. */
async function pruneConsumed(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = join(dir, name);
    try {
      if (Date.now() - (await stat(file)).mtimeMs > CONSUMED_KEEP_MS) await rm(file, { force: true });
    } catch {
      // already removed
    }
  }
}

/** The key read from its file (base64), or null if it is missing or has the wrong size. */
export async function readDispatchKey(file: string): Promise<Buffer | null> {
  try {
    const key = Buffer.from((await readFile(file, "utf8")).trim(), "base64");
    return key.length === KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

export const newDispatchKey = () => randomBytes(KEY_BYTES).toString("base64");

export const commentHash = (comment: string) => createHash("sha256").update(comment, "utf8").digest("hex");

/** The state of a thread: any message added, changed, lost or no longer signed gives another hash. */
export const threadHash = ({ turns = [], incompleteTurns }: Pick<Thread, "turns" | "incompleteTurns">) =>
  createHash("sha256").update(JSON.stringify([incompleteTurns === true, turns.map((t) => [t.n, t.id, t.author.kind, t.text, t.verified === true])]), "utf8").digest("hex");

/**
 * Versions before 0.6.1 verify sig on a fixed list of fields: the threads have a signature of their own, which they
 * ignore. The date, which they do verify, then ends with this offset instead of "Z", the same instant for them:
 * taking threads out of the file is seen, and the dispatch is refused.
 */
const BOUND = "+00:00";
const signThreads = (key: Buffer, id: string, threads: string[]) =>
  createHmac("sha256", key).update(JSON.stringify(["markspot-dispatch-threads-v1", id, threads]), "utf8").digest("base64url");

/** The signed fields, in a fixed order, as they are written in the file. */
export function signPayload(key: Buffer, d: { id: string; ids: string[]; url: string; at: string; to?: string; toHost?: string; toDir?: string; toAgent?: Agent; hashes: string[] }): string {
  // toDir and toAgent only if present: a computer still on a version without them can still verify the other dispatches.
  const payload = JSON.stringify([
    "markspot-dispatch-v1", d.id, d.ids, d.url, d.at, d.to ?? null, d.toHost ?? null, d.hashes,
    ...(d.toAgent !== undefined ? [d.toDir ?? null, d.toAgent] : d.toDir === undefined ? [] : [d.toDir]),
  ]);
  return createHmac("sha256", key).update(payload, "utf8").digest("base64url");
}

function sameSig(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const areStrings = (raw: unknown): raw is string[] => Array.isArray(raw) && raw.every((h) => typeof h === "string");

/** Creates the folder with 0700, and tightens a folder created earlier with 0755 (except on Windows). */
async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (process.platform !== "win32") await chmod(dir, DIR_MODE).catch(() => undefined);
}

export interface Listener {
  id: string;
  /** Name of the session's project (by default the name of its folder). */
  name: string;
  /** Address prefix it listens to; empty = every page. */
  urlPrefix: string;
  startedAt: string;
  pid: number;
  host: string;
  /** Folder of the session: stays in the heartbeat, never given to the page. */
  cwd?: string;
  /** See projectOf. Absent for a listener from an older version. */
  dir?: string;
  parent?: string;
  /** The session was started with --dangerously-skip-permissions. */
  bypass?: boolean;
  /** Written only by another agent than Claude Code. */
  agent?: Agent;
}

export type { PublicListener };

const NAME_MAX = 80;

/** Project name fit for display: no control characters, limited length. Cleaned twice, a name stays the same: a dispatch is aimed at it. */
export function cleanName(raw: string): string {
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cutText(name, NAME_MAX).trimEnd();
}

/**
 * The project folder of a listener: the closest folder with this name going up from cwd
 * (markspot listen can start from a subfolder), otherwise cwd. dir tells apart two projects with the
 * same name without giving their path to the page; parent is the name shown to recognize them.
 */
export function projectOf(name: string, cwd: string): { cwd: string; dir: string; parent: string } {
  let root = cwd;
  while (cleanName(basename(root)) !== name && dirname(root) !== root) root = dirname(root);
  if (cleanName(basename(root)) !== name) root = cwd;
  const dir = createHash("sha256").update(root, "utf8").digest("hex").slice(0, 12);
  return { cwd, dir, parent: cleanName(basename(dirname(root))) };
}

const LISTENER_ALIVE_MS = 30_000;
const UNCLAIMED_MAX_MS = 24 * 60 * 60 * 1000;
const CLAIMED_MAX_MS = 60 * 60 * 1000;
/** A dispatch that the chosen listener has not taken after this delay is open to any matching listener. */
export const GRACE_MS = 5_000;

export function dispatchPaths(dataDir: string) {
  const dispatch = join(dataDir, ".dispatch");
  return { dispatch, claimed: join(dispatch, ".claimed"), listeners: join(dataDir, ".listeners") };
}

const matches = (prefix: string, url: string) => prefix === "" || underUrl(prefix, url);

/** The listener that must take a dispatch: longest prefix, then the oldest, then the id. */
export function chooseListener(listeners: Listener[], url: string): Listener | undefined {
  return listeners
    .filter((l) => matches(l.urlPrefix, url))
    .sort(
      (a, b) =>
        b.urlPrefix.length - a.urlPrefix.length || a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
    )[0];
}

/** Time of the file system: mtime of a file just written. */
async function fsNow(dir: string): Promise<number> {
  await privateDir(dir);
  const probe = join(dir, `.probe-${randomBytes(4).toString("hex")}`);
  await writeFile(probe, "", { mode: FILE_MODE });
  try {
    return (await stat(probe)).mtimeMs;
  } finally {
    await unlink(probe).catch(() => undefined);
  }
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** A dispatch read from a shared folder is not trusted: shape, then signature, before any use. */
function asDispatch(raw: unknown, key: Buffer | null): Dispatch | null {
  const d = raw as Partial<Dispatch> | null;
  if (!d || typeof d.id !== "string" || !ULID.test(d.id) || typeof d.url !== "string") return null;
  if (!Array.isArray(d.ids) || d.ids.length === 0 || d.ids.length > 500) return null;
  if (!d.ids.every((id) => typeof id === "string" && ULID.test(id))) return null;
  if (typeof d.at !== "string" || !Array.isArray(d.hashes) || d.hashes.length !== d.ids.length) return null;
  // Verified on the raw fields, before any normalization.
  if (!key || !areStrings(d.hashes) || !sameSig(d.sig, signPayload(key, d as Dispatch))) return null;
  const { threads, threadsSig } = d as { threads?: unknown; threadsSig?: unknown };
  const bound = d.at.endsWith(BOUND);
  if (bound && (!areStrings(threads) || threads.length !== d.ids.length || !sameSig(threadsSig, signThreads(key, d.id, threads)))) return null;
  const signedAt = Date.parse(d.at);
  if (!Number.isFinite(signedAt) || Math.abs(Date.now() - signedAt) > MAX_DISPATCH_AGE_MS) return null;
  const to = typeof d.to === "string" && d.to !== "" ? cleanName(d.to) : undefined;
  const toHost = to && typeof d.toHost === "string" && d.toHost !== "" ? cleanName(d.toHost) : undefined;
  if (d.toDir !== undefined && (typeof d.toDir !== "string" || !PROJECT_DIR.test(d.toDir))) return null;
  if (d.toAgent !== undefined && !AGENTS.includes(d.toAgent)) return null;
  return {
    id: d.id,
    ids: d.ids,
    url: d.url,
    at: d.at,
    ...(to ? { to } : {}),
    ...(toHost ? { toHost } : {}),
    ...(d.toDir ? { toDir: d.toDir } : {}),
    ...(d.toAgent ? { toAgent: d.toAgent } : {}),
    hashes: d.hashes as string[],
    ...(bound ? { threads: threads as string[] } : {}),
    sig: d.sig as string,
  };
}

function asListener(raw: unknown): Listener | null {
  const l = raw as Partial<Listener> | null;
  if (!l || typeof l.id !== "string" || typeof l.startedAt !== "string") return null;
  return {
    id: l.id,
    name: typeof l.name === "string" ? cleanName(l.name) : "",
    urlPrefix: typeof l.urlPrefix === "string" ? l.urlPrefix : "",
    startedAt: l.startedAt,
    pid: typeof l.pid === "number" ? l.pid : 0,
    host: typeof l.host === "string" ? l.host.slice(0, 80) : "",
    ...(typeof l.dir === "string" && PROJECT_DIR.test(l.dir) ? { dir: l.dir } : {}),
    ...(typeof l.parent === "string" ? { parent: cleanName(l.parent) } : {}),
    ...(l.bypass === true ? { bypass: true } : {}),
    ...(l.agent === "codex" ? { agent: l.agent } : {}),
  };
}

/** Claims older than this whose listener is gone go back in the queue. */
const ABANDONED_CLAIM_MS = 60_000;

async function readJsonFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Writes a whole dispatch or nothing: a listener never reads half-written JSON. */
export async function writeDispatch(
  dataDir: string,
  key: Buffer,
  input: { ids: AnnotationId[]; url: string; to: string; toHost?: string; toDir?: string; toAgent?: Agent; hashes: string[]; threads: string[] },
): Promise<Dispatch> {
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.dispatch);
  // The fields are normalized before signing: the reader verifies exactly what is written.
  const fields = {
    id: ulid(),
    ids: input.ids,
    url: input.url.slice(0, 2000),
    at: new Date().toISOString().replace("Z", BOUND),
    to: cleanName(input.to),
    ...(input.toHost ? { toHost: cleanName(input.toHost) } : {}),
    ...(input.toDir ? { toDir: input.toDir } : {}),
    ...(input.toAgent ? { toAgent: input.toAgent } : {}),
    hashes: input.hashes,
  };
  const dispatch: Dispatch = { ...fields, sig: signPayload(key, fields), threads: input.threads };
  const tmp = join(paths.dispatch, `.tmp-${dispatch.id}`);
  await writeFile(tmp, JSON.stringify({ ...dispatch, threadsSig: signThreads(key, dispatch.id, input.threads) }), { mode: FILE_MODE });
  await renameRetry(tmp, join(paths.dispatch, `${dispatch.id}.json`));
  return dispatch;
}

export async function liveListeners(dataDir: string): Promise<Listener[]> {
  const paths = dispatchPaths(dataDir);
  const now = await fsNow(paths.listeners);
  const alive: Listener[] = [];
  for (const name of await readdir(paths.listeners).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const file = join(paths.listeners, name);
    try {
      if (now - (await stat(file)).mtimeMs > LISTENER_ALIVE_MS) continue;
    } catch {
      continue;
    }
    const listener = asListener(await readJsonFile(file));
    if (listener) alive.push(listener);
  }
  return alive;
}

export async function beat(dataDir: string, me: Listener): Promise<void> {
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.listeners);
  const tmp = join(paths.listeners, `.tmp-${me.id}`);
  await writeFile(tmp, JSON.stringify(me), { mode: FILE_MODE });
  await renameRetry(tmp, join(paths.listeners, `${me.id}.json`));
}

export async function removeBeat(dataDir: string, id: string): Promise<void> {
  await rm(join(dispatchPaths(dataDir).listeners, `${id}.json`), { force: true });
}

/** Is this listener the target of the dispatch? Without toAgent, it is for Claude Code: see store.send. */
const isTarget = (d: Dispatch, l: Listener): boolean =>
  (d.to === undefined || d.to === l.name) &&
  (d.toHost === undefined || d.toHost === cleanName(l.host)) &&
  (d.toDir === undefined || d.toDir === l.dir) &&
  (d.toAgent ?? "claude-code") === agentOf(l);

/**
 * Claims the next dispatch for this listener, or null. Only the chosen listener takes it
 * during GRACE_MS; after that, any listener that matches the prefix and the target (isTarget).
 * waiting: the dispatches this listener delivered and keeps until their receipt. Its other old claims are lost ones,
 * whose notes could not be read: they go back in the queue.
 */
export async function claimNext(dataDir: string, me: Listener, auth: DispatchAuth | null, waiting?: { has(id: string): boolean }): Promise<Dispatch | null> {
  if (!auth) return null; // without a key, no dispatch can be verified
  const { key } = auth;
  await pruneConsumed(auth.consumedDir);
  const paths = dispatchPaths(dataDir);
  await privateDir(paths.dispatch);
  await privateDir(paths.claimed);
  const now = await fsNow(paths.dispatch);
  const others = (await liveListeners(dataDir)).filter((l) => l.id !== me.id);
  // Before reading the queue: an abandoned claim comes back to it even if the queue was empty.
  const alive = new Set(others.map((l) => l.id));
  await requeueAbandoned(dataDir, now, (id, owner) => alive.has(owner) || (owner === me.id && waiting?.has(id) === true));
  const names = (await readdir(paths.dispatch).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
  if (names.length === 0) return null;
  for (const name of names) {
    const file = join(paths.dispatch, name);
    const dispatch = asDispatch(await readJsonFile(file), key); // not signed: left in place, the purge removes it
    if (!dispatch || !matches(me.urlPrefix, dispatch.url)) continue;
    if (await isConsumed(auth.consumedDir, dispatch.id)) continue; // already delivered by this computer: a replayed copy
    // Already claimed (the original is waiting for its receipt): a copy dropped beside it is ignored.
    if ((await readdir(paths.claimed).catch(() => [] as string[])).some((n) => n.startsWith(`${dispatch.id}-`))) continue;
    if (!isTarget(dispatch, me)) continue; // even after the grace period
    let age: number;
    try {
      age = now - (await stat(file)).mtimeMs;
    } catch {
      continue;
    }
    const group = others.filter((l) => isTarget(dispatch, l));
    if (chooseListener([...group, me], dispatch.url)?.id !== me.id && age < GRACE_MS) continue;
    const claimed = join(paths.claimed, `${dispatch.id}-${me.id}.json`);
    try {
      await renameRetry(file, claimed);
    } catch {
      continue; // another listener took it (ENOENT): move on
    }
    // rename keeps the time the dispatch was written: the age of a claim starts now, by the clock that measures it (fsNow).
    const at = new Date(now);
    await utimes(claimed, at, at).catch(() => undefined);
    const mine = asDispatch(await readJsonFile(claimed), key);
    if (!mine) {
      // Failed read (share cut off): the dispatch goes back in the queue instead of being lost.
      await rename(claimed, file).catch(() => undefined);
      continue;
    }
    // The file may have been replaced between the read and the rename: only the one that was verified passes.
    if (mine.sig !== dispatch.sig) {
      await rm(claimed, { force: true });
      continue;
    }
    // Another listener may have taken a copy at the same moment: the smallest listener id keeps it.
    const twins = (await readdir(paths.claimed).catch(() => [] as string[])).filter(
      (n) => n.startsWith(`${dispatch.id}-`) && n !== `${dispatch.id}-${me.id}.json`,
    );
    if (twins.some((n) => n < `${dispatch.id}-${me.id}.json`)) {
      await rm(claimed, { force: true });
      continue;
    }
    return mine;
  }
  return null;
}

/**
 * The waiting or claimed dispatches, by name: empty if there are none. Read only: a session that
 * listens all the time runs claimNext (which writes to the share) only if there is work.
 */
export async function pendingWork(dataDir: string): Promise<string> {
  const paths = dispatchPaths(dataDir);
  const names: string[] = [];
  for (const dir of [paths.dispatch, paths.claimed]) {
    for (const n of await readdir(dir).catch(() => [] as string[])) if (n.endsWith(".json")) names.push(n);
  }
  return names.sort().join("\n");
}

/** A listener killed between the claim and the exit, or cut off from the share there, must not lose the dispatch. */
async function requeueAbandoned(dataDir: string, now: number, isHeld: (id: string, owner: string) => boolean): Promise<void> {
  const paths = dispatchPaths(dataDir);
  for (const name of await readdir(paths.claimed).catch(() => [] as string[])) {
    const owner = name.slice(27, -".json".length); // after the dispatch's ULID and its dash: the listener can contain dashes
    const id = name.slice(0, 26);
    if (!owner || isHeld(id, owner)) continue;
    const file = join(paths.claimed, name);
    try {
      if (now - (await stat(file)).mtimeMs < ABANDONED_CLAIM_MS) continue;
      await renameRetry(file, join(paths.dispatch, `${id}.json`));
    } catch {
      // already taken back by another listener
    }
  }
}

/**
 * The notes of a dispatch to give to the session: still open, with a comment and a thread unchanged since the dispatch.
 * An older version does not say what the thread was: a session that acts without asking then gets no note that has one.
 * A session that acts without asking only gets the person's own notes, with a thread whose every message is signed: store.send already refuses the others,
 * but a dispatch can wait for the session to start.
 */
export async function notesToDeliver(store: Pick<ThreadReader, "get">, dispatch: Dispatch, me: Listener): Promise<Thread[]> {
  const open: Thread[] = [];
  for (const [i, id] of dispatch.ids.entries()) {
    const thread = await store.get(id);
    if (!thread || thread.resolution || commentHash(thread.annotation.comment) !== dispatch.hashes[i]) continue;
    if (dispatch.threads && threadHash(thread) !== dispatch.threads[i]) continue;
    if (me.bypass && (!isWhollyTrusted(thread) || (!dispatch.threads && thread.turns?.length))) continue;
    open.push(thread);
  }
  return open;
}

/** The dispatch was delivered to the session: it disappears and can no longer go back in the queue. */
export async function completeClaim(dataDir: string, dispatch: Dispatch, me: Listener, auth: DispatchAuth): Promise<void> {
  await markConsumed(auth.consumedDir, dispatch.id);
  await rm(join(dispatchPaths(dataDir).claimed, `${dispatch.id}-${me.id}.json`), { force: true });
}

/** Refreshes a claim still in progress, so that it is not taken for abandoned or expired. */
export async function touchClaim(dataDir: string, dispatch: Dispatch, me: Listener): Promise<void> {
  const { claimed } = dispatchPaths(dataDir);
  try {
    const at = new Date(await fsNow(claimed));
    await utimes(join(claimed, `${dispatch.id}-${me.id}.json`), at, at);
  } catch {
    // share cut off, or no longer claimed: the next refresh tries again
  }
}

/** The live listeners for this address, as the page may see them. */
export async function publicListeners(dataDir: string, url: string): Promise<PublicListener[]> {
  return (await liveListeners(dataDir))
    .filter((l) => matches(l.urlPrefix, url))
    .sort((a, b) => a.name.localeCompare(b.name) || a.startedAt.localeCompare(b.startedAt))
    .map((l) => ({
      name: l.name,
      host: l.host,
      urlPrefix: l.urlPrefix,
      since: l.startedAt,
      ...(l.dir ? { dir: l.dir } : {}),
      ...(l.parent ? { parent: l.parent } : {}),
      ...(l.bypass ? { bypass: true } : {}),
      ...(l.agent ? { agent: l.agent } : {}),
    }));
}

/** Puts a claimed dispatch back in the queue (the listener could not deliver it). */
export async function releaseClaim(dataDir: string, dispatch: Dispatch, me: Listener): Promise<void> {
  const paths = dispatchPaths(dataDir);
  await rename(join(paths.claimed, `${dispatch.id}-${me.id}.json`), join(paths.dispatch, `${dispatch.id}.json`)).catch(
    () => undefined,
  );
}

/** Removes the dispatches never claimed (24 h), the claimed ones (1 h) and the dead heartbeats. */
export async function purgeDispatch(dataDir: string): Promise<void> {
  const paths = dispatchPaths(dataDir);
  for (const [dir, maxAge] of [
    [paths.dispatch, UNCLAIMED_MAX_MS],
    [paths.claimed, CLAIMED_MAX_MS],
    [paths.listeners, LISTENER_ALIVE_MS],
  ] as const) {
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n !== ".claimed");
    if (names.length === 0) continue;
    const now = await fsNow(dir);
    for (const name of names) {
      const file = join(dir, name);
      try {
        if (now - (await stat(file)).mtimeMs > maxAge) await rm(file, { force: true });
      } catch {
        // already removed by another process
      }
    }
  }
}
