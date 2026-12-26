// The notes, their resolutions and the options in the notes folder. dispatch.ts handles .dispatch and .listeners.
//
//   <dataDir>/<scope>/<id>/annotation.json   created once, replaced when the comment is edited
//                         /zone.png, context.png
//                         /resolution.json   created once (exclusive link)
//   <dataDir>/<scope>/.seq/<n>               reserved pin number (exclusive creation)
//   <dataDir>/.staging/<pid>-<id>-<r>/           note being written, invisible to readers
//   <dataDir>/.trash/                        notes being deleted
//   <dataDir>/settings.json                  settings of the folder (automatic wake-up), replaced by rename
//   <dataDir>/features.json                  "Claude Desktop and Claude Code can send notes" option, replaced by rename
//   <dataDir>/listening.json                 "Permanent listening" option, replaced by rename
//
// A note is created by a host (the extension) or by an MCP server (review tools, only
// if features.json allows it): same write in .staging, then rename.
//
// resolution.json has two possible writers, an MCP server (Claude) or the host (the person
// resolves the note by hand): it is created by exclusive link, the first one wins. For the rest,
// no file has two kinds of writers: no lock. Two hosts (Brave and Chrome open together)
// can create at the same time: the number is reserved with an exclusive file.
// Removing a note (MCP server or host) goes through an atomic rename
// of the folder to .trash: of two concurrent deletions, the second finds nothing left.

import { randomBytes } from "node:crypto";
import { watch as fsWatch } from "node:fs";
import { link, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  Annotation,
  AnnotationId,
  Author,
  CaptureKind,
  IsoTime,
  NewAnnotation,
  Resolution,
  ScopeId,
  Thread,
  ThreadState,
} from "../core/model.ts";
import { CAPTURE_KINDS, LOCAL_SCOPE, isUsersOwn, redactUrl, stateOf, underUrl } from "../core/model.ts";
import { consumedDirOf, currentPlatform, pathsFor } from "../core/paths.ts";
import { agentOf, type Agent, type WakeUp } from "../core/protocol.ts";
import { AnnotationSchema, FeaturesSchema, ListeningSchema, ResolutionSchema, SettingsSchema, parseAnnotationId, scopeDir } from "../core/schema.ts";
import type { PublicListener } from "./dispatch.ts";
import { optionSigned, resolutionSigned, sha256, signNote, signOption, signResolution, verifyNote } from "./integrity.ts";

export interface StoreConfig {
  dataDir: string;
  scope: ScopeId;
  /** For the tests: replaces fs.link (an SMB share seen from Windows can refuse it). */
  linkFile?: (existing: string, target: string) => Promise<void>;
  /** Key that signs and verifies the notes, the options and the dispatches; null: no dispatch is written or taken. */
  dispatchKey?: Buffer | null;
  /** Dispatches already delivered by this computer (against a replayed copy), next to the key. */
  consumedDir?: string;
}

/** The folder comes from config.json (dataDir key) if given, otherwise from the system. */
export async function loadConfig(): Promise<StoreConfig> {
  const paths = pathsFor(currentPlatform(), process.env, homedir());
  let dataDir = paths.dataDir;
  try {
    const saved = JSON.parse(await readFile(join(paths.configDir, "config.json"), "utf8")) as { dataDir?: unknown };
    if (typeof saved.dataDir === "string" && saved.dataDir !== "") dataDir = saved.dataDir;
  } catch {
    // no setting: default folder
  }
  const { readDispatchKey } = await import("./dispatch.ts");
  return { dataDir, scope: LOCAL_SCOPE, dispatchKey: await readDispatchKey(paths.keyFile), consumedDir: consumedDirOf(paths.keyFile) };
}

interface ThreadFilter {
  state?: ThreadState;
  /** Address prefix (underUrl): "http://localhost:3000" takes the whole app. */
  urlPrefix?: string;
}

export interface ThreadReader {
  list(filter?: ThreadFilter): Promise<Thread[]>;
  get(id: AnnotationId): Promise<Thread | null>;
  /** null if it is missing, or if it changed since the note was signed. mustBeSigned: the note was already verified, it must still be. */
  capture(id: AnnotationId, kind: CaptureKind, mustBeSigned?: boolean): Promise<Uint8Array | null>;
  /** Path of the capture file, to give it to Claude. */
  capturePath(id: AnnotationId, kind: CaptureKind): string;
}

export type ThreadChange = { kind: "upserted"; thread: Thread } | { kind: "removed"; id: AnnotationId };

type EditOutcome =
  | { kind: "edited"; thread: Thread }
  | { kind: "already_resolved"; thread: Thread }
  /** A request to undo a fix: with another text, Claude would still be told to undo it. */
  | { kind: "locked"; thread: Thread }
  | { kind: "not_found" };

/** One image per capture described in annotation.captures, no more and no less. */
export type CapturePngs = Partial<Record<CaptureKind, Uint8Array>>;

/** What the host (the page) and the MCP server (Claude Desktop, Claude Code) write the same way. */
interface NoteWriter {
  /** Idempotent on annotation.id. The note appears whole or not at all. */
  create(annotation: NewAnnotation, pngs: CapturePngs): Promise<Thread>;
  /**
   * "Send to Claude": drops a dispatch for the project `to`. Without `to`, the only project
   * listening to this address; if there are several, or none, nothing is dropped. Nothing is dropped
   * either if `to` matches two folders with the same name, or if the chosen folder is not
   * listening while another one with the same name is. Without `agent` (an older extension), Claude Code
   * comes before Codex in the same folder.
   */
  send(ids: AnnotationId[], url: string, to?: string, host?: string, dir?: string, agent?: Agent): Promise<SendOutcome>;
  /** The sessions listening to this address, for the choice in the page. */
  listeners(url: string): Promise<PublicListener[]>;
  /** The "Claude Desktop and Claude Code can send notes" option of this folder. */
  desktopSend(): Promise<boolean>;
  /** The "Permanent listening" option of this folder. */
  alwaysListen(): Promise<boolean>;
}

export interface HostStore extends ThreadReader, NoteWriter {
  /** Replaces the comment of an open note. A resolved note no longer changes. */
  editComment(id: AnnotationId, comment: string): Promise<EditOutcome>;
  /**
   * Removes these notes (menu buttons in the page): only the resolved ones, or all of them with
   * includeOpen. Returns the removed ids.
   */
  clearNotes(ids: AnnotationId[], options: { includeOpen: boolean }): Promise<AnnotationId[]>;
  /** The person resolves the note by hand (same rule: the first reply wins). */
  resolve(id: AnnotationId, reply: string, by: Author): Promise<ResolveOutcome>;
  /**
   * Reopens a resolved note. resolvedAt is the resolution the person saw: if another reply
   * replaced it in the meantime, nothing is removed (changed).
   */
  reopen(id: AnnotationId, resolvedAt: string): Promise<ReopenOutcome>;
  /** Calls onChange for each note created, edited, resolved, reopened or removed, by this process or another. */
  watch(onChange: (change: ThreadChange) => void): { close(): void };
  wakeUp(): Promise<WakeUp>;
  /** Writes the choice for the whole folder, then returns the value read back. */
  setWakeUp(value: WakeUp): Promise<WakeUp>;
  /** Checks or unchecks the option for the whole folder, then returns the value read back. */
  setDesktopSend(on: boolean): Promise<boolean>;
  setAlwaysListen(on: boolean): Promise<boolean>;
}

type SendOutcome =
  /** agent: only for Codex, or when both agents listen in this folder. */
  | { kind: "sent"; to: string; host?: string; dir?: string; agent?: Agent; listening: number }
  | { kind: "choose"; listeners: PublicListener[] }
  | { kind: "nobody" }
  /** No key on this computer: markspot install creates it. */
  | { kind: "nokey" }
  /** The session acts without asking, and one of the notes is not from the person. */
  | { kind: "unsafe" };

type ReopenOutcome =
  | { kind: "reopened"; thread: Thread }
  | { kind: "changed"; thread: Thread }
  | { kind: "not_found" };

type ResolveOutcome =
  | { kind: "resolved"; thread: Thread }
  | { kind: "unchanged"; thread: Thread }
  | { kind: "already_resolved"; thread: Thread }
  | { kind: "not_found" };

type Work = Pick<Resolution, "changes" | "project">;

export interface AgentStore extends ThreadReader, NoteWriter {
  /** work: the files changed and the session's project, for the card and for a request to undo. */
  resolve(id: AnnotationId, reply: string, by: Author, work?: Work): Promise<ResolveOutcome>;
  /** Returns the removed ids. Run again, it removes nothing more. */
  clear(filter: { state: ThreadState | "all"; urlPrefix?: string }): Promise<AnnotationId[]>;
}

export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;
const STALE_STAGING_MS = 60 * 60 * 1000;
const RESCAN_MS = 5_000;
const READS_AT_ONCE = 16;

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

function layout(config: StoreConfig) {
  const scope = join(config.dataDir, scopeDir(config.scope));
  return {
    scope,
    seq: join(scope, ".seq"),
    staging: join(config.dataDir, ".staging"),
    trash: join(config.dataDir, ".trash"),
    note: (id: AnnotationId) => join(scope, id),
  };
}

type Layout = ReturnType<typeof layout>;

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (code(error) === "ENOENT") return undefined;
    if (error instanceof SyntaxError) return undefined; // file being written, or damaged
    throw error;
  }
}

async function readThread(paths: Layout, id: AnnotationId, key: Buffer | null | undefined): Promise<Thread | null> {
  const rawAnnotation = await readJson(join(paths.note(id), "annotation.json"));
  if (rawAnnotation === undefined) return null;
  const annotation = AnnotationSchema.safeParse(rawAnnotation);
  if (!annotation.success) {
    process.stderr.write(`markspot: skipped unreadable note ${id}\n`);
    return null;
  }
  const rawResolution = await readJson(join(paths.note(id), "resolution.json"));
  const resolution = rawResolution === undefined ? null : ResolutionSchema.safeParse(rawResolution);
  return {
    annotation: annotation.data as unknown as Annotation,
    resolution: resolution?.success ? resolutionOf(resolution.data as unknown as Resolution, resolutionSigned(key, id, rawResolution)) : null,
    verified: verifyNote(key, rawAnnotation, id) !== null,
  };
}

/** Unsigned, the changes are not shown and cannot be undone: only the reply stays. */
function resolutionOf({ changes, project, ...reply }: Resolution, signed: boolean): Resolution {
  return { ...reply, ...(signed && changes ? { changes } : {}), ...(signed && project ? { project } : {}) };
}

function reader(paths: Layout, key: Buffer | null | undefined): ThreadReader {
  return {
    async list(filter = {}) {
      let names: string[];
      try {
        names = await readdir(paths.scope);
      } catch (error) {
        if (code(error) === "ENOENT") return [];
        throw error;
      }
      const ids = names.map(parseAnnotationId).filter((id) => id !== null);
      const threads: Thread[] = [];
      // Several at a time: on a network share, each read waits for the network.
      for (let at = 0; at < ids.length; at += READS_AT_ONCE) {
        for (const thread of await Promise.all(ids.slice(at, at + READS_AT_ONCE).map((id) => readThread(paths, id, key)))) {
          if (!thread) continue;
          if (filter.state && stateOf(thread) !== filter.state) continue;
          if (filter.urlPrefix && !underUrl(filter.urlPrefix, thread.annotation.page.url)) continue;
          threads.push(thread);
        }
      }
      return threads.sort((a, b) => a.annotation.seq - b.annotation.seq);
    },
    get: (id) => readThread(paths, id, key),
    async capture(id, kind, mustBeSigned) {
      try {
        const png = new Uint8Array(await readFile(join(paths.note(id), `${kind}.png`)));
        const signed = verifyNote(key, await readJson(join(paths.note(id), "annotation.json")), id);
        if (!signed) return mustBeSigned ? null : png;
        return signed[kind] === sha256(png) ? png : null;
      } catch (error) {
        if (code(error) === "ENOENT") return null;
        throw error;
      }
    },
    capturePath: (id, kind) => join(paths.note(id), `${kind}.png`),
  };
}

async function reserveSeq(paths: Layout, id: AnnotationId): Promise<number> {
  await mkdir(paths.seq, { recursive: true, mode: DIR_MODE });
  const taken = (await readdir(paths.seq)).map(Number).filter(Number.isInteger);
  for (let n = 1 + Math.max(0, ...taken); ; n++) {
    try {
      await writeFile(join(paths.seq, String(n)), id, { flag: "wx", mode: FILE_MODE });
      return n;
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Generous: the clock of the share's server can differ from this computer's. */
const STALE_RESOLUTION_MS = 60_000;

/**
 * Rename with three tries: on Windows, a file in use (antivirus, indexing) returns
 * EPERM, EBUSY or EACCES for a few moments.
 */
export async function renameRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const transient = ["EPERM", "EBUSY", "EACCES"].includes(code(error) ?? "");
      if (!transient || attempt >= 2) throw error;
      await sleep(100 * (attempt + 1));
    }
  }
}

/**
 * An old, unreadable resolution.json is left by a process that stopped during the fallback write:
 * it is removed, otherwise nobody could resolve the note any more.
 */
async function dropStaleResolution(file: string): Promise<void> {
  let text: string;
  let age: number;
  try {
    age = Date.now() - (await stat(file)).mtimeMs;
    text = await readFile(file, "utf8");
  } catch {
    return; // absent, or a passing error of the share: remove nothing
  }
  if (age < STALE_RESOLUTION_MS) return;
  try {
    JSON.parse(text);
  } catch {
    // Only an old file that is empty or unreadable is removed.
    await unlink(file).catch(() => undefined);
  }
}

/**
 * Writes the resolution of a note exclusively: the first reply wins.
 * First by link (atomic, complete content). If the file system refuses it
 * (SMB share seen from Windows), falls back to an exclusive creation (wx).
 */
async function writeResolution(
  paths: Layout,
  read: ThreadReader,
  id: AnnotationId,
  reply: string,
  by: Author,
  linkFile: (existing: string, target: string) => Promise<void>,
  key?: Buffer | null,
  work: Work = {},
): Promise<ResolveOutcome> {
  const target = join(paths.note(id), "resolution.json");
  await dropStaleResolution(target);
  const thread = await read.get(id);
  if (!thread) return { kind: "not_found" };
  const decide = (t: Thread): ResolveOutcome =>
    t.resolution?.reply === reply ? { kind: "unchanged", thread: t } : { kind: "already_resolved", thread: t };
  if (thread.resolution) return decide(thread);

  const resolution: Resolution = {
    schemaVersion: 1,
    annotationId: id,
    resolvedAt: new Date().toISOString() as IsoTime,
    author: by,
    reply,
    ...(key && work.changes ? work : {}),
  };
  const body = JSON.stringify(key && resolution.changes ? { ...resolution, sig: signResolution(key, id, resolution) } : resolution, null, 2);
  const lost = async (): Promise<ResolveOutcome> => {
    // The other writer may be in the middle of writing (wx fallback): read again a little later.
    let now = await read.get(id);
    if (now && !now.resolution) {
      await sleep(200);
      now = await read.get(id);
    }
    return now ? (now.resolution ? decide(now) : { kind: "already_resolved", thread: now }) : { kind: "not_found" };
  };
  const tmp = join(paths.note(id), `.resolution.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFile(tmp, body, { mode: FILE_MODE });
    try {
      await linkFile(tmp, target);
    } catch (error) {
      if (code(error) === "EEXIST") return await lost();
      if (code(error) === "ENOENT") return { kind: "not_found" };
      // link refused (EPERM, ENOTSUP, EISDIR, UNKNOWN… depending on the system): exclusive creation.
      try {
        await writeFile(target, body, { flag: "wx", mode: FILE_MODE });
      } catch (fallback) {
        if (code(fallback) === "EEXIST") return await lost();
        if (code(fallback) === "ENOENT") return { kind: "not_found" };
        throw fallback;
      }
    }
  } catch (error) {
    if (code(error) === "ENOENT") return { kind: "not_found" };
    throw error;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
  const done = await read.get(id);
  return done ? { kind: "resolved", thread: done } : { kind: "not_found" };
}

/** Removes a note: rename to .trash, then deletion. false if it no longer existed. */
async function removeNote(paths: Layout, id: AnnotationId): Promise<boolean> {
  await mkdir(paths.trash, { recursive: true, mode: DIR_MODE });
  const trashed = join(paths.trash, `${id}-${randomBytes(4).toString("hex")}`);
  try {
    await renameRetry(paths.note(id), trashed);
  } catch (error) {
    if (code(error) === "ENOENT") return false; // removed by another process
    throw error;
  }
  await rm(trashed, { recursive: true, force: true });
  return true;
}

/** Removes the write folders abandoned for more than an hour (another host may be writing). */
async function purgeStale(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (Date.now() - (await stat(path)).mtimeMs > STALE_STAGING_MS) await rm(path, { recursive: true, force: true });
    } catch {
      // already removed by another process
    }
  }
}

const settingsFile = (dataDir: string) => join(dataDir, "settings.json");
const featuresFile = (dataDir: string) => join(dataDir, "features.json");
const listeningFile = (dataDir: string) => join(dataDir, "listening.json");

/** Replaces a file of the folder with a temporary one from .staging (purged if left behind): a reader sees the old or the new one. */
async function replaceFile(paths: Layout, file: string, body: string): Promise<void> {
  await mkdir(paths.staging, { recursive: true, mode: DIR_MODE });
  const tmp = join(paths.staging, `replace.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await writeFile(tmp, body, { mode: FILE_MODE });
  try {
    await renameRetry(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

/** The "Claude Desktop and Claude Code can send notes" option. Absent, unreadable, of another shape or not signed: unchecked. */
export async function readDesktopSend(dataDir: string, key: Buffer | null | undefined): Promise<boolean> {
  const raw = await readJson(featuresFile(dataDir)).catch(() => undefined);
  const features = FeaturesSchema.safeParse(raw);
  return features.success && features.data.desktopSend && optionSigned(key, "desktopSend", true, features.data.sig);
}

/** The "Permanent listening" option: `markspot listen` waits without a limit. Read like the one above. */
export async function readAlwaysListen(dataDir: string, key: Buffer | null | undefined): Promise<boolean> {
  const raw = await readJson(listeningFile(dataDir)).catch(() => undefined);
  const listening = ListeningSchema.safeParse(raw);
  return listening.success && listening.data.alwaysListen && optionSigned(key, "alwaysListen", true, listening.data.sig);
}

async function createNote(paths: Layout, read: ThreadReader, key: Buffer | null | undefined, input: NewAnnotation, pngs: CapturePngs): Promise<Thread> {
  for (const kind of CAPTURE_KINDS) {
    if ((input.captures[kind] === undefined) !== (pngs[kind] === undefined)) {
      throw new Error(`capture ${kind} of note ${input.id}: description and image must come together`);
    }
  }
  const existing = await read.get(input.id);
  if (existing) return existing;
  await mkdir(paths.scope, { recursive: true, mode: DIR_MODE });
  await mkdir(paths.staging, { recursive: true, mode: DIR_MODE });
  const seq = await reserveSeq(paths, input.id);
  const annotation: Annotation = { ...input, schemaVersion: 1, seq };
  // Random: two computers that create the same note on a share can have the same pid.
  const staging = join(paths.staging, `${process.pid}-${input.id}-${randomBytes(4).toString("hex")}`);
  await mkdir(staging, { mode: DIR_MODE });
  const hashes = Object.fromEntries(CAPTURE_KINDS.flatMap((kind) => (pngs[kind] ? [[kind, sha256(pngs[kind])]] : [])));
  const written = key ? signNote(key, annotation, hashes) : annotation;
  await writeFile(join(staging, "annotation.json"), JSON.stringify(written, null, 2), { mode: FILE_MODE });
  for (const kind of CAPTURE_KINDS) {
    const png = pngs[kind];
    if (png) await writeFile(join(staging, `${kind}.png`), png, { mode: FILE_MODE });
  }
  try {
    await renameRetry(staging, paths.note(input.id));
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    // On Windows, a target that is already there returns EPERM: the note exists, this is a replay.
    if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code(error) ?? "") || !(await read.get(input.id))) {
      throw error;
    }
  }
  const thread = await read.get(input.id);
  if (!thread) throw new Error(`note ${input.id} vanished after creation`);
  return thread;
}

function noteWriter(config: StoreConfig, paths: Layout, read: ThreadReader): NoteWriter {
  return {
    create: (input, pngs) => createNote(paths, read, config.dispatchKey, input, pngs),

    async send(ids, rawUrl, to, host, dir, agent) {
      // The address comes from the tab as is: its secrets do not go in the folder, which can be shared.
      const url = redactUrl(rawUrl);
      const { cleanName, commentHash, publicListeners, purgeDispatch, writeDispatch } = await import("./dispatch.ts");
      const key = config.dispatchKey;
      if (!key) return { kind: "nokey" };
      await purgeDispatch(config.dataDir);
      const live = await publicListeners(config.dataDir, url);
      const name = to ? cleanName(to) : "";
      const onHost = host ? cleanName(host) : "";
      const named = live.filter((l) => (!name || l.name === name) && (!onHost || l.host === onHost));
      const here = dir ? named.filter((l) => l.dir === dir) : named;
      const folderOf = (l: PublicListener) => `${l.name}\n${l.host}\n${l.dir ?? ""}`;
      const withClaude = new Set(here.filter((l) => agentOf(l) === "claude-code").map(folderOf));
      const targets = here.filter((l) => (agent ? agentOf(l) === agent : agentOf(l) === "claude-code" || !withClaude.has(folderOf(l))));
      if (!name && targets.length === 0) return { kind: "nobody" };
      // One listener = one folder on one computer. Several, or a namesake of the chosen folder: the person chooses.
      // Only the other agent listens in the chosen folder: the dispatch waits for the one that was chosen.
      const waits = dir !== undefined && here.length > 0;
      if (new Set(targets.map(folderOf)).size > 1 || (targets.length === 0 && named.length > 0 && !waits)) {
        return { kind: "choose", listeners: live };
      }
      if (targets.some((l) => l.bypass)) {
        for (const id of ids) {
          const thread = await read.get(id);
          if (thread && !isUsersOwn(thread)) return { kind: "unsafe" };
        }
      }
      // The dispatch names the computer and the folder: neither a copy nor a project with the same name can take it.
      const target = targets[0];
      const chosen = target ? agentOf(target) : (agent ?? "claude-code");
      const folder = target ?? here[0];
      const isShared = folder !== undefined && live.some((l) => agentOf(l) === "codex" && folderOf(l) === folderOf(folder));
      const aimed = {
        to: target?.name ?? name,
        ...(target?.host || onHost ? { host: target?.host || onHost } : {}),
        ...(target?.dir || dir ? { dir: (target?.dir || dir)! } : {}),
        ...(chosen === "codex" || isShared ? { agent: chosen } : {}),
      };
      // Each note's comment is signed with the dispatch: if it is changed later on the share, the note does not go out.
      const hashes: string[] = [];
      for (const id of ids) hashes.push(commentHash((await read.get(id))?.annotation.comment ?? ""));
      await writeDispatch(config.dataDir, key, {
        ids,
        url,
        to: aimed.to,
        ...(aimed.host ? { toHost: aimed.host } : {}),
        ...(aimed.dir ? { toDir: aimed.dir } : {}),
        // Without it, a dispatch is for Claude Code: a session still on a version that does not know Codex takes it too.
        ...(chosen === "codex" ? { toAgent: chosen } : {}),
        hashes,
      });
      return { kind: "sent", ...aimed, listening: targets.length };
    },

    async listeners(url) {
      const { publicListeners } = await import("./dispatch.ts");
      return publicListeners(config.dataDir, redactUrl(url)); // the same address as in the dispatch
    },

    desktopSend: () => readDesktopSend(config.dataDir, config.dispatchKey),
    alwaysListen: () => readAlwaysListen(config.dataDir, config.dispatchKey),
  };
}

/**
 * The automatic wake-up of this folder. Absent, unreadable or of another shape: "ask".
 * Others may be able to write to the share: a value the key did not sign also reads as "ask".
 */
export async function readWakeUp(dataDir: string, key: Buffer | null | undefined): Promise<WakeUp> {
  const raw = await readJson(settingsFile(dataDir)).catch(() => undefined);
  const settings = SettingsSchema.safeParse(raw);
  return settings.success && optionSigned(key, "wakeUp", settings.data.wakeUp, settings.data.sig) ? settings.data.wakeUp : "ask";
}

export async function openHostStore(config: StoreConfig): Promise<HostStore> {
  const paths = layout(config);
  const linkFile = config.linkFile ?? link;
  await mkdir(paths.scope, { recursive: true, mode: DIR_MODE });
  await mkdir(paths.staging, { recursive: true, mode: DIR_MODE });
  await purgeStale(paths.staging);
  await purgeStale(paths.trash);
  const read = reader(paths, config.dispatchKey);

  return {
    ...read,
    ...noteWriter(config, paths, read),

    resolve: (id, reply, by) => writeResolution(paths, read, id, reply, by, linkFile),

    async reopen(id, resolvedAt) {
      const thread = await read.get(id);
      if (!thread) return { kind: "not_found" };
      if (!thread.resolution) return { kind: "reopened", thread };
      if (thread.resolution.resolvedAt !== resolvedAt) return { kind: "changed", thread };
      try {
        await unlink(join(paths.note(id), "resolution.json"));
      } catch (error) {
        if (code(error) !== "ENOENT") throw error;
      }
      const now = await read.get(id);
      return now ? { kind: "reopened", thread: now } : { kind: "not_found" };
    },

    async clearNotes(ids, { includeOpen }) {
      const removed: AnnotationId[] = [];
      for (const id of ids) {
        const thread = await read.get(id);
        if (!thread || (!includeOpen && !thread.resolution)) continue;
        // Atomic rename: a resolve or an editComment at the same time fails with "not found".
        if (await removeNote(paths, id)) removed.push(id);
      }
      return removed;
    },

    async editComment(id, comment) {
      const thread = await read.get(id);
      if (!thread) return { kind: "not_found" };
      if (thread.resolution) return { kind: "already_resolved", thread };
      if (thread.annotation.undoes) return { kind: "locked", thread };
      if (thread.annotation.comment === comment) return { kind: "edited", thread };
      const file = join(paths.note(id), "annotation.json");
      // The hashes already signed are reused: a capture or a note changed in the meantime is not signed here.
      const hashes = verifyNote(config.dispatchKey, await readJson(file), id);
      const next: Annotation = {
        ...thread.annotation,
        comment,
        revision: (thread.annotation.revision ?? 0) + 1,
        updatedAt: new Date().toISOString() as IsoTime,
      };
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      const written = thread.verified && hashes && config.dispatchKey ? signNote(config.dispatchKey, next, hashes) : next;
      await writeFile(tmp, JSON.stringify(written, null, 2), { mode: FILE_MODE });
      await renameRetry(tmp, file);
      const now = await read.get(id);
      return now ? { kind: "edited", thread: now } : { kind: "not_found" };
    },

    wakeUp: () => readWakeUp(config.dataDir, config.dispatchKey),

    async setWakeUp(value) {
      const sig = config.dispatchKey ? signOption(config.dispatchKey, "wakeUp", value) : "";
      await replaceFile(paths, settingsFile(config.dataDir), JSON.stringify({ schemaVersion: 1, wakeUp: value, sig }, null, 2));
      return readWakeUp(config.dataDir, config.dispatchKey);
    },

    async setDesktopSend(on) {
      const sig = config.dispatchKey ? signOption(config.dispatchKey, "desktopSend", on) : "";
      await replaceFile(paths, featuresFile(config.dataDir), JSON.stringify({ schemaVersion: 1, desktopSend: on, sig }, null, 2));
      return readDesktopSend(config.dataDir, config.dispatchKey);
    },

    async setAlwaysListen(on) {
      const sig = config.dispatchKey ? signOption(config.dispatchKey, "alwaysListen", on) : "";
      await replaceFile(paths, listeningFile(config.dataDir), JSON.stringify({ schemaVersion: 1, alwaysListen: on, sig }, null, 2));
      return readAlwaysListen(config.dataDir, config.dispatchKey);
    },

    watch(onChange) {
      const known = new Map<string, string>();
      const fingerprint = (t: Thread) =>
        `${t.annotation.seq}|${t.annotation.revision ?? 0}|${t.resolution?.resolvedAt ?? ""}|${t.resolution?.reply ?? ""}`;
      let timer: NodeJS.Timeout | null = null;
      let running = Promise.resolve();
      const rescan = () =>
        (running = running.then(async () => {
          const threads = await read.list();
          const seen = new Set<string>();
          for (const thread of threads) {
            const id = thread.annotation.id;
            seen.add(id);
            const print = fingerprint(thread);
            if (known.get(id) !== print) {
              const isNew = !known.has(id);
              known.set(id, print);
              if (!isNew || initialized) onChange({ kind: "upserted", thread });
            }
          }
          for (const id of [...known.keys()]) {
            if (!seen.has(id)) {
              known.delete(id);
              onChange({ kind: "removed", id: id as AnnotationId });
            }
          }
          initialized = true;
        }).catch(() => undefined));
      let initialized = false;
      const schedule = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void rescan(), 150);
      };
      void rescan();
      // fs.watch is only a trigger: it can miss an event, hence the regular rescan.
      const watcher = fsWatch(paths.scope, { recursive: true }, schedule);
      // Network share cut off: the regular rescan goes on instead of bringing the host down.
      watcher.on("error", () => undefined);
      const interval = setInterval(() => void rescan(), RESCAN_MS);
      return {
        close() {
          watcher.close();
          clearInterval(interval);
          if (timer) clearTimeout(timer);
        },
      };
    },
  };
}

export async function openAgentStore(config: StoreConfig): Promise<AgentStore> {
  const paths = layout(config);
  const linkFile = config.linkFile ?? link;
  const read = reader(paths, config.dispatchKey);

  return {
    ...read,
    ...noteWriter(config, paths, read),
    resolve: (id, reply, by, work) => writeResolution(paths, read, id, reply, by, linkFile, config.dispatchKey, work),

    async clear(filter) {
      const threads = await read.list({
        ...(filter.state === "all" ? {} : { state: filter.state }),
        ...(filter.urlPrefix ? { urlPrefix: filter.urlPrefix } : {}),
      });
      const removed: AnnotationId[] = [];
      for (const { annotation } of threads) {
        if (await removeNote(paths, annotation.id)) removed.push(annotation.id);
      }
      return removed;
    },
  };
}
