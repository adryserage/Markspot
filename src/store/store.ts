// The notes, their resolutions and the options in the notes folder. dispatch.ts handles .dispatch and .listeners.
//
//   <dataDir>/<scope>/<id>/annotation.json   created once, replaced when the comment or the priority is edited
//                         /zone.png, context.png
//                         /resolution.json   created once (exclusive link)
//                         /turns/<n>.json    one message of the thread, created once (exclusive link)
//                         /turns/<id>-zone.png, <id>-context.png   screenshots of a reply
//                         /ticket.json       the GitHub or Linear issue linked to the note, signed, replaced by rename
//                         /ticket-<mark>.<n>.json   an answer on its way to the ticket, or there (exclusive link)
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
// no file has two kinds of writers: no lock. A thread is a file per message for the same reason: a message is
// added, never rewritten, and versions before 0.6.1 ignore the folder instead of losing it. Two hosts (Brave and Chrome open together)
// can create at the same time: the number is reserved with an exclusive file.
// Removing a note (MCP server or host) goes through an atomic rename
// of the folder to .trash: of two concurrent deletions, the second finds nothing left.

import { randomBytes } from "node:crypto";
import { constants, watch as fsWatch, type FSWatcher } from "node:fs";
import { link, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { ulid } from "ulid";
import type {
  Annotation,
  AnnotationId,
  Author,
  CaptureKind,
  CaptureMeta,
  IsoTime,
  NewAnnotation,
  Priority,
  Resolution,
  ScopeId,
  Thread,
  ThreadState,
  Turn,
} from "../core/model.ts";
import { CAPTURE_KINDS, LOCAL_SCOPE, LOCAL_USER, isWhollyTrusted, priorityField, priorityOf, redactUrl, stateOf, underUrl } from "../core/model.ts";
import { consumedDirOf, currentPlatform, pathsFor, ticketsDirOf } from "../core/paths.ts";
import { agentOf, type Agent, type WakeUp } from "../core/protocol.ts";
import { shortenEvents, trustEvents } from "../core/page-events.ts";
import { AnnotationSchema, FeaturesSchema, ListeningSchema, ResolutionSchema, SettingsSchema, TURNS_MAX, TicketClaimSchema, TicketConsentSchema, TicketLinkSchema, TicketTrySchema, TurnSchema, parseAnnotationId, scopeDir } from "../core/schema.ts";
import type { PublicListener } from "./dispatch.ts";
import { isTicketMark, optionSigned, replyTicket, resolutionSigned, sha256, signNote, signOption, signReply, signResolution, signTicketAccount, signTicketLink, signTicketSent, ticketLinkSigned, ticketMark, ticketSent, verifyNote, type AnswerTicket, type PngHashes } from "./integrity.ts";

export interface StoreConfig {
  dataDir: string;
  scope: ScopeId;
  /** For the tests: replaces fs.link (an SMB share seen from Windows can refuse it). */
  linkFile?: (existing: string, target: string) => Promise<void>;
  /** Key that signs and verifies the notes, the options and the dispatches; null: no dispatch is written or taken. */
  dispatchKey?: Buffer | null;
  /** Dispatches already delivered by this computer (against a replayed copy), next to the key. */
  consumedDir?: string;
  /** What the person chose on this computer about tickets (ticketsDirOf), next to the key; absent: an answer is written for no ticket. */
  ticketsDir?: string;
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
  return { dataDir, scope: LOCAL_SCOPE, dispatchKey: await readDispatchKey(paths.keyFile), consumedDir: consumedDirOf(paths.keyFile), ticketsDir: ticketsDirOf(paths.keyFile) };
}

interface ThreadFilter {
  state?: ThreadState;
  /** Address prefix (underUrl): "http://localhost:3000" takes the whole app. */
  urlPrefix?: string;
  /** A note without a priority counts as normal. */
  priority?: Priority;
}

export interface ThreadReader {
  list(filter?: ThreadFilter): Promise<Thread[]>;
  get(id: AnnotationId): Promise<Thread | null>;
  /** null if it is missing, or if it changed since the note was signed. mustBeSigned: the note was already verified, it must still be. */
  capture(id: AnnotationId, kind: CaptureKind, mustBeSigned?: boolean, turn?: Turn): Promise<Uint8Array | null>;
  /** Path of the capture file, to give it to Claude. turn: a message of the thread instead of the comment. */
  capturePath(id: AnnotationId, kind: CaptureKind, turn?: Turn): string;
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

/** What the person writes under an answer from Claude. */
export interface Reply {
  /** ULID of the message: the same one twice writes one message. */
  turnId: string;
  /** The answer the person saw. */
  resolvedAt: string;
  text: string;
  captures?: Partial<Record<CaptureKind, CaptureMeta>>;
  pngs?: CapturePngs;
}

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
  /** Replaces the comment of an open note, and its priority when given. A resolved note no longer changes. */
  editComment(id: AnnotationId, comment: string, priority?: Priority): Promise<EditOutcome>;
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
  /** The person answers a resolved note: their message joins the thread and the note is open again. Same rule as reopen for resolvedAt. */
  reply(id: AnnotationId, reply: Reply): Promise<ReplyOutcome>;
  /** Calls onChange for each note created, edited, resolved, reopened or removed, by this process or another; and onScan each time the folder was read again. */
  watch(onChange: (change: ThreadChange) => void, onScan?: () => void): { close(): void };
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
  /** The session acts without asking, and one of the notes, or a message of its thread, is not from the person. */
  | { kind: "unsafe" };

type ReopenOutcome =
  | { kind: "reopened"; thread: Thread }
  | { kind: "changed"; thread: Thread }
  | { kind: "not_found" };

type ReplyOutcome =
  | { kind: "replied"; thread: Thread }
  /** Claude answered before the message was published: nothing is written. */
  | { kind: "changed"; thread: Thread }
  /** Claude answered while the message was published: it is in the thread, and the note is not open for it. */
  | { kind: "kept"; thread: Thread }
  /** As in EditOutcome: a reply would open a request to undo again with another text. */
  | { kind: "locked"; thread: Thread }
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
    turns: (id: AnnotationId) => join(scope, id, "turns"),
  };
}

type Layout = ReturnType<typeof layout>;

function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // file being written, or damaged
  }
}

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    return parseJson(await readFile(path, "utf8"));
  } catch (error) {
    if (code(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** No link followed, and no wait on a pipe. Both are 0 on Windows, which does not have them. */
const OPEN_PLAIN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * An ordinary file of the notes folder. Throws for a folder, a pipe or a link: someone who can only write to the share
 * must not have this computer read a file from elsewhere. inside: the folder it must really be in, links resolved.
 */
async function readPlain(path: string, inside?: { root: string; at: string[] }): Promise<Buffer> {
  const file = await open(path, OPEN_PLAIN);
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile()) throw new Error(`${path} is not a file`);
    if (inside) {
      // After opening, and on the file that was opened: a folder swapped for a link in between is seen.
      const real = join(await realpath(inside.root), ...inside.at);
      const there = await lstat(real, { bigint: true });
      if ((await realpath(path)) !== real || there.dev !== opened.dev || there.ino !== opened.ino) throw new Error(`${path} is a link`);
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** Is this message the copy of the answer in resolution.json? */
const isCopyOf = (turn: Turn, resolution: Resolution | null): boolean =>
  turn.author.kind === "agent" && turn.at === resolution?.resolvedAt && turn.text === resolution.reply;

/** The numbers of the messages. stray: a file is named like a message, with a number none can have. Throws if turns/ is not a real folder. */
async function turnNumbers(paths: Layout, id: AnnotationId): Promise<{ numbers: number[]; stray: boolean }> {
  const dir = paths.turns(id);
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error(`${dir} is not a folder`);
    const names = (await readdir(dir)).flatMap((name) => /^(\d+)\.json$/.exec(name)?.[1] ?? []);
    const numbers = names.filter((name) => /^[1-9]\d{0,8}$/.test(name)).map(Number).sort((a, b) => a - b);
    return { numbers, stray: numbers.length < names.length };
  } catch (error) {
    if (code(error) === "ENOENT") return { numbers: [], stray: false }; // no reply yet
    throw error;
  }
}

/** Message files open at once, over all the notes being read: past the limit of the computer, a whole message would pass for a damaged one. */
let turnReadsFree = READS_AT_ONCE;
const turnReadsWaiting: (() => void)[] = [];
async function readTurnFile(path: string): Promise<Buffer> {
  if (turnReadsFree > 0) turnReadsFree--;
  else await new Promise<void>((go) => turnReadsWaiting.push(go));
  try {
    return await readPlain(path);
  } finally {
    const next = turnReadsWaiting.shift();
    if (next) next();
    else turnReadsFree++;
  }
}

type ReadTurn = { turn: Turn; hashes: PngHashes | null };
/** What the last reading of each message of a note gave, by number. */
type KnownTurns = Map<number, { bytes: Buffer; value: ReadTurn }>;

/** One message, or null if it is unreadable: the note and the rest of the thread still show. Read each time, but checked only when its bytes changed (known). */
async function readTurn(paths: Layout, id: AnnotationId, n: number, key: Buffer | null | undefined, known?: KnownTurns): Promise<ReadTurn | null> {
  let bytes: Buffer | undefined;
  let raw: unknown;
  try {
    bytes = await readTurnFile(join(paths.turns(id), `${n}.json`));
    const last = known?.get(n);
    if (last?.bytes.equals(bytes)) return last.value;
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    // damaged, being written, a folder, a link, no access: the same as another shape
  }
  const parsed = TurnSchema.safeParse(raw);
  if (!parsed.success || !bytes) {
    known?.delete(n);
    sayOnce(`skipped unreadable message ${n} of note ${id}`);
    return null;
  }
  const { data } = parsed;
  // Signed for this note and this place: a message copied elsewhere is not one of the person's.
  const hashes = data.annotationId === id && data.n === n ? verifyNote(key, raw, data.id) : null;
  const value = { turn: { ...(data as Turn), annotationId: id, n, verified: hashes !== null }, hashes };
  known?.set(n, { bytes, value });
  return value;
}

/** One reading of the folder. incomplete: a message is missing, or cannot be read. last: the highest number taken, readable or not. unreadable: the numbers of the messages skipped. */
async function readTurns(paths: Layout, id: AnnotationId, key: Buffer | null | undefined, known?: KnownTurns): Promise<{ turns: Turn[]; incomplete: boolean; last: number; unreadable: number[] }> {
  const { numbers, stray } = await turnNumbers(paths, id);
  const read = await Promise.all(numbers.map((n) => readTurn(paths, id, n, key, known)));
  const turns = read.flatMap((found) => (found ? [found.turn] : []));
  const unreadable = numbers.filter((_, i) => !read[i]);
  const last = numbers.at(-1) ?? 0;
  return { turns, incomplete: stray || unreadable.length > 0 || numbers.length < last, last, unreadable };
}

/** What the last reading of a file gave, by note. */
type Known<T> = Map<AnnotationId, { text: string; value: T }>;
interface KnownNotes {
  notes: Known<{ annotation: Annotation; verified: boolean }>;
  resolutions: Known<{ resolution: Resolution; signed: boolean }>;
  turns: Map<AnnotationId, KnownTurns>;
}

/** Once each: the folder is read again every 5 s. */
const said = new Set<string>();
function sayOnce(line: string): void {
  if (said.has(line)) return;
  said.add(line);
  process.stderr.write(`markspot: ${line}\n`);
}

/** A folder, a file or a link in the place of another, or a file of another account: it stays so. On Windows, an antivirus refuses a file for a moment. */
const UNREADABLE = ["EISDIR", "ENOTDIR", "ELOOP", ...(process.platform === "win32" ? [] : ["EACCES", "EPERM"])];

/** The file is read each time, but checked only when its text changed: the folder is read again every 5 s. undefined: missing, damaged, or refused by check. */
async function readChecked<T>(known: Known<T>, id: AnnotationId, path: string, check: (raw: unknown) => T | undefined): Promise<T | undefined> {
  const text = await readFile(path, "utf8").catch((error) => {
    // One note that cannot be read does not hide the others. A share that does not answer still throws: its notes are not removed.
    if (UNREADABLE.includes(code(error) ?? "")) sayOnce(`skipped ${path} (${code(error)})`);
    else if (code(error) !== "ENOENT") throw error;
  });
  const last = known.get(id);
  if (last && last.text === text) return last.value;
  const raw = text === undefined ? undefined : parseJson(text);
  const value = raw === undefined ? undefined : check(raw);
  if (text === undefined || value === undefined) known.delete(id);
  else known.set(id, { text, value });
  return value;
}

async function readThread(paths: Layout, id: AnnotationId, key: Buffer | null | undefined, known: KnownNotes): Promise<Thread | null> {
  const note = await readChecked(known.notes, id, join(paths.note(id), "annotation.json"), (raw) => {
    const verified = verifyNote(key, raw, id) !== null;
    const events = (raw as { events?: unknown } | null)?.events;
    if (verified) trustEvents(events);
    else if (key) shortenEvents(events); // without a key, no note is signed
    const annotation = AnnotationSchema.safeParse(raw);
    if (annotation.success) return { annotation: annotation.data as Annotation, verified };
    sayOnce(`skipped unreadable note ${id}`);
    return undefined;
  });
  if (!note) return null;
  const resolved = await readChecked(known.resolutions, id, join(paths.note(id), "resolution.json"), (raw) => {
    const parsed = ResolutionSchema.safeParse(raw);
    return parsed.success ? { resolution: parsed.data as Resolution, signed: resolutionSigned(key, id, raw) } : undefined;
  });
  const resolution = resolved?.resolution ?? null;
  // A thread that cannot be read hides neither its note nor the others.
  const knownTurns: KnownTurns = known.turns.get(id) ?? new Map();
  known.turns.set(id, knownTurns);
  const { turns, incomplete } = await readTurns(paths, id, key, knownTurns).catch(() => ({ turns: [], incomplete: true }));
  return {
    annotation: note.annotation,
    resolution: resolved ? resolutionOf(resolved.resolution, resolved.signed) : null,
    turns: turns.filter((turn) => !isCopyOf(turn, resolution)),
    ...(incomplete ? { incompleteTurns: true as const } : {}),
    verified: note.verified,
  };
}

/** Unsigned, the changes are not shown and cannot be undone: only the reply stays. */
function resolutionOf({ changes, project, ...reply }: Resolution, signed: boolean): Resolution {
  return { ...reply, ...(signed && changes ? { changes } : {}), ...(signed && project ? { project } : {}) };
}

function reader(paths: Layout, key: Buffer | null | undefined): ThreadReader {
  const capturePath = (id: AnnotationId, kind: CaptureKind, turn?: Turn) =>
    turn ? join(paths.turns(id), `${turn.id}-${kind}.png`) : join(paths.note(id), `${kind}.png`);
  const known: KnownNotes = { notes: new Map(), resolutions: new Map(), turns: new Map() };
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
      const there = new Set(ids);
      for (const kept of [known.notes, known.resolutions, known.turns]) for (const id of kept.keys()) if (!there.has(id)) kept.delete(id);
      const threads: Thread[] = [];
      // Several at a time: on a network share, each read waits for the network.
      for (let at = 0; at < ids.length; at += READS_AT_ONCE) {
        for (const thread of await Promise.all(ids.slice(at, at + READS_AT_ONCE).map((id) => readThread(paths, id, key, known)))) {
          if (!thread) continue;
          if (filter.state && stateOf(thread) !== filter.state) continue;
          if (filter.priority && priorityOf(thread.annotation) !== filter.priority) continue;
          if (filter.urlPrefix && !underUrl(filter.urlPrefix, thread.annotation.page.url)) continue;
          threads.push(thread);
        }
      }
      return threads.sort((a, b) => a.annotation.seq - b.annotation.seq);
    },
    get: (id) => readThread(paths, id, key, known),
    async capture(id, kind, mustBeSigned, turn) {
      const path = capturePath(id, kind, turn);
      const png = await readPlain(path, { root: paths.scope, at: relative(paths.scope, path).split(sep) }).catch(() => null);
      if (!png) return null;
      const signed = turn
        ? (await readTurn(paths, id, turn.n, key))?.hashes
        : verifyNote(key, await readJson(join(paths.note(id), "annotation.json")), id);
      if (!signed) return mustBeSigned ? null : new Uint8Array(png);
      return signed[kind] === sha256(png) ? new Uint8Array(png) : null;
    },
    capturePath,
  };
}

async function reserveSeq(paths: Layout, id: AnnotationId): Promise<number> {
  await mkdir(paths.seq, { recursive: true, mode: DIR_MODE });
  // A longer number was not written here: after 2^53, adding 1 changes nothing and the search would never end.
  const taken = (await readdir(paths.seq)).filter((name) => /^\d{1,9}$/.test(name)).map(Number);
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

type LinkFile = (existing: string, target: string) => Promise<void>;

/**
 * Creates target only if it does not exist yet. "gone": the folder of the note was removed.
 * First by link (atomic, complete content). If the file system refuses it
 * (SMB share seen from Windows), falls back to an exclusive creation (wx).
 */
async function writeOnce(tmp: string, target: string, body: string, linkFile: LinkFile): Promise<"written" | "taken" | "gone"> {
  try {
    await writeFile(tmp, body, { mode: FILE_MODE });
    try {
      await linkFile(tmp, target);
    } catch (error) {
      if (["EEXIST", "ENOENT"].includes(code(error) ?? "")) throw error;
      // link refused (EPERM, ENOTSUP, EISDIR, UNKNOWN… depending on the system): exclusive creation.
      await writeFile(target, body, { flag: "wx", mode: FILE_MODE });
    }
    return "written";
  } catch (error) {
    if (code(error) === "EEXIST") return "taken";
    if (code(error) === "ENOENT") return "gone";
    throw error;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

const tmpName = (what: string) => `.${what}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

/** Another writer may be in the middle of a message (wx fallback): how many times it is read again, 100 ms apart. */
const REREADS = 10;
/**
 * In a message cut while being written, is this field already whole, with another value? Then the message is another one.
 * Not told from the date of the file: a slow share or another clock makes a write in progress look old.
 */
const hasOther = (cut: string, field: "id" | "at", value: string): boolean => {
  const found = new RegExp(`"${field}"\\s*:\\s*"([^"]*)"`).exec(cut);
  return found !== null && found[1] !== value;
};

/** May one of these unreadable messages, once its writer is done, be the one to add? */
async function mayBeThere(dir: string, numbers: number[], isOther: (cut: string) => boolean): Promise<boolean> {
  for (const n of numbers) {
    const file = join(dir, `${n}.json`);
    // A folder or a link never becomes a message.
    if (!(await lstat(file).catch(() => null))?.isFile()) continue;
    const cut = await readTurnFile(file).then((bytes) => bytes.toString("utf8"), () => "");
    if (!isOther(cut)) return true;
  }
  return false;
}

/** turns/ and its note are real folders, not links out of the notes folder. Which folder turns/ is, or null: the note was removed. */
async function turnsFolder(paths: Layout, id: AnnotationId): Promise<string | null> {
  try {
    for (const dir of [paths.note(id), paths.turns(id)]) if (!(await lstat(dir)).isDirectory()) throw new Error(`${dir} is not a folder`);
    const { dev, ino } = await lstat(paths.turns(id), { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw error;
  }
}

/**
 * Adds a message at the end of the thread, unless isThere finds it already. key: signs it; null leaves it unsigned.
 * "gone": the note was removed. "changed": isCurrent, asked just before the message is published, said no; nothing is
 * left of it. Throws "thread full" when no number is left after the last one, and "thread busy"
 * as long as a message cut in its writing may be this one (isOther cannot tell): writing it again would show it twice.
 */
async function appendTurn(
  paths: Layout,
  id: AnnotationId,
  message: Omit<Turn, "schemaVersion" | "annotationId" | "n" | "verified">,
  isThere: (turn: Turn) => boolean,
  isOther: (cut: string) => boolean,
  key: Buffer | null | undefined,
  linkFile: LinkFile,
  pngs: CapturePngs = {},
  isCurrent: () => Promise<boolean> = async () => true,
): Promise<"written" | "gone" | "changed"> {
  const dir = paths.turns(id);
  try {
    // A note that is a link leads out of the notes folder: nothing is created or written through it.
    if (!(await lstat(paths.note(id))).isDirectory()) throw new Error(`${paths.note(id)} is not a folder`);
    // Not recursive: a note removed at this moment must not come back as an empty folder.
    await mkdir(dir, { mode: DIR_MODE });
  } catch (error) {
    if (code(error) === "ENOENT") return "gone";
    if (code(error) !== "EEXIST") throw error;
  }
  const folder = await turnsFolder(paths, id);
  if (folder === null) return "gone";
  // Before each reading and each write: someone who writes to the share may swap a folder for a link during a wait.
  const stillThere = async (): Promise<boolean> => {
    const now = await turnsFolder(paths, id);
    if (now !== null && now !== folder) throw new Error(`${dir} is not the same folder`);
    return now !== null;
  };
  const hashes: PngHashes = {};
  let imagesWritten = false;
  for (let rereads = 0; ; ) {
    if (!(await stillThere())) return "gone";
    // The search and the number come from one reading: a message written since then has taken this number.
    const { turns, last, unreadable } = await readTurns(paths, id, key);
    if (turns.some(isThere)) return "written";
    if (await mayBeThere(dir, unreadable, isOther)) {
      if (rereads++ >= REREADS) throw new Error("thread busy");
      await sleep(100); // the unreadable message may be this one
      continue;
    }
    if (last >= TURNS_MAX) throw new Error("thread full");
    if (!imagesWritten) {
      for (const kind of CAPTURE_KINDS) {
        const png = pngs[kind];
        if (!png) continue;
        hashes[kind] = sha256(png);
        if (!(await stillThere())) return "gone";
        try {
          // By rename: the same reply sent twice at once never leaves half an image, and no link is followed.
          const tmp = join(dir, tmpName(kind));
          await writeFile(tmp, png, { mode: FILE_MODE });
          await renameRetry(tmp, join(dir, `${message.id}-${kind}.png`));
        } catch (error) {
          if (code(error) === "ENOENT") return "gone";
          throw error;
        }
      }
      imagesWritten = true;
    }
    if (!(await isCurrent())) {
      if (!(await stillThere())) return "gone";
      if ((await readTurns(paths, id, key)).turns.some(isThere)) return "written"; // sent twice at once: the other one went through
      for (const kind of CAPTURE_KINDS) if (pngs[kind]) await unlink(join(dir, `${message.id}-${kind}.png`)).catch(() => undefined);
      return "changed";
    }
    const n = last + 1;
    const { id: turnId, ...rest } = message;
    const turn = { schemaVersion: 1, id: turnId, annotationId: id, n, ...rest };
    if (!(await stillThere())) return "gone";
    const outcome = await writeOnce(join(dir, tmpName("turn")), join(dir, `${n}.json`), JSON.stringify(key ? signNote(key, turn, hashes) : turn, null, 2), linkFile);
    if (outcome !== "taken") return outcome;
    rereads = 0; // taken: another message has this number, all is read again
  }
}

/** Keeps Claude's answer in the thread. What the person says when resolving by hand is not a message. */
async function keepAnswer(paths: Layout, id: AnnotationId, answer: Resolution, key: Buffer | null | undefined, linkFile: LinkFile): Promise<boolean> {
  if (answer.author.kind !== "agent") return true;
  const message = { id: ulid(), at: answer.resolvedAt, author: answer.author, text: answer.reply };
  return (await appendTurn(paths, id, message, (turn) => isCopyOf(turn, answer), (cut) => hasOther(cut, "at", answer.resolvedAt), key, linkFile)) !== "gone";
}

/** Writes the resolution of a note exclusively: the first reply wins. */
async function writeResolution(
  paths: Layout,
  read: ThreadReader,
  key: Buffer | null | undefined,
  id: AnnotationId,
  reply: string,
  by: Author,
  linkFile: LinkFile,
  ticketOf: (id: AnnotationId) => Promise<AnswerTicket | null>,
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
  // The ticket followed here and now: a link taken away, then put back in the share, gets no answer written meanwhile or elsewhere.
  const ticket = key ? await ticketOf(id).catch(() => null) : null;
  const signed = key && { ...resolution, ...(resolution.changes ? { sig: signResolution(key, id, resolution) } : {}), ...(ticket ? { ticket } : {}), replySig: signReply(key, id, resolution, ticket) };
  const body = JSON.stringify(signed || resolution, null, 2);
  const lost = async (): Promise<ResolveOutcome> => {
    // The other writer may be in the middle of writing (wx fallback): read again a little later.
    let now = await read.get(id);
    if (now && !now.resolution) {
      await sleep(200);
      now = await read.get(id);
    }
    return now ? (now.resolution ? decide(now) : { kind: "already_resolved", thread: now }) : { kind: "not_found" };
  };
  const outcome = await writeOnce(join(paths.note(id), tmpName("resolution")), target, body, linkFile);
  if (outcome === "taken") return lost();
  if (outcome === "gone") return { kind: "not_found" };
  // Now, and not when the note is reopened: only this process knows the answer is really Claude's, and a
  // version before 0.6.1 reopens a note without keeping it. The note is resolved even if this fails: reopen copies it.
  await keepAnswer(paths, id, resolution, key, linkFile).catch(() => undefined);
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
  const { priority, ...rest } = input;
  const annotation: Annotation = { ...rest, ...priorityField(priority), schemaVersion: 1, seq };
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
      const { cleanName, commentHash, publicListeners, purgeDispatch, threadHash, writeDispatch } = await import("./dispatch.ts");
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
      // Read once: what is checked is what is signed.
      const threads: (Thread | null)[] = [];
      for (const id of ids) threads.push(await read.get(id));
      if (targets.some((l) => l.bypass) && threads.some((thread) => thread && !isWhollyTrusted(thread))) return { kind: "unsafe" };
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
      await writeDispatch(config.dataDir, key, {
        ids,
        url,
        to: aimed.to,
        ...(aimed.host ? { toHost: aimed.host } : {}),
        ...(aimed.dir ? { toDir: aimed.dir } : {}),
        // Without it, a dispatch is for Claude Code: a session still on a version that does not know Codex takes it too.
        ...(chosen === "codex" ? { toAgent: chosen } : {}),
        // Each note's comment and thread are signed with the dispatch: if they change later on the share, the note does not go out.
        hashes: threads.map((thread) => commentHash(thread?.annotation.comment ?? "")),
        threads: threads.map((thread) => threadHash(thread ?? {})),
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

/**
 * Calls onEvent when a file of the notes changes. Only a trigger: it can miss an event, hence the regular rescan.
 * On Linux, the recursive watch of Node stops the whole program at a folder it cannot read: the folders of the notes
 * are watched one by one instead. follow: to call before each reading, so that no later change to a new note is missed.
 */
function watchNotes(paths: Layout, onEvent: () => void): { follow(): Promise<void>; close(): void } {
  const recursive = process.platform !== "linux";
  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  const add = (dir: string) => {
    if (watchers.has(dir)) return;
    try {
      const watcher = fsWatch(dir, { recursive }, onEvent);
      // Network share cut off: the regular rescan goes on instead of bringing the host down.
      watcher.on("error", () => undefined);
      watchers.set(dir, watcher);
    } catch {
      // no such folder, no access, or no watch left on this computer
    }
  };
  add(paths.scope);
  return {
    async follow() {
      if (recursive) return;
      // No folder any more: nothing is watched, and the one that comes back will be.
      const names = await readdir(paths.scope).catch(() => null);
      if (closed) return;
      const ids = (names ?? []).map(parseAnnotationId).filter((id) => id !== null);
      const wanted = new Set(names ? [paths.scope, ...ids.flatMap((id) => [paths.note(id), paths.turns(id)])] : []);
      for (const [dir, watcher] of watchers) {
        if (wanted.has(dir)) continue;
        watcher.close();
        watchers.delete(dir);
      }
      wanted.forEach(add);
    },
    close() {
      closed = true;
      for (const watcher of watchers.values()) watcher.close();
    },
  };
}

export async function openHostStore(config: StoreConfig): Promise<HostStore> {
  const paths = layout(config);
  const linkFile = config.linkFile ?? link;
  await mkdir(paths.scope, { recursive: true, mode: DIR_MODE });
  await mkdir(paths.staging, { recursive: true, mode: DIR_MODE });
  await purgeStale(paths.staging);
  await purgeStale(paths.trash);
  const read = reader(paths, config.dispatchKey);

  /**
   * Opens the note again, with Claude's answer kept in the thread. That copy is not signed: resolution.json is not
   * either. The answer the person saw is checked again just before the file goes. false: another one took its place.
   */
  const dropResolution = async (id: AnnotationId, seen: Resolution): Promise<boolean> => {
    if (!(await keepAnswer(paths, id, seen, null, linkFile))) return true; // note removed: nothing to reopen
    const now = (await read.get(id))?.resolution;
    if (now?.resolvedAt !== seen.resolvedAt) return !now;
    await unlink(join(paths.note(id), "resolution.json")).catch((error) => {
      if (code(error) !== "ENOENT") throw error;
    });
    return true;
  };

  return {
    ...read,
    ...noteWriter(config, paths, read),

    resolve: (id, reply, by) => writeResolution(paths, read, config.dispatchKey, id, reply, by, linkFile, followedTicket(config)),

    async reopen(id, resolvedAt) {
      const thread = await read.get(id);
      if (!thread) return { kind: "not_found" };
      if (!thread.resolution) return { kind: "reopened", thread };
      if (thread.resolution.resolvedAt !== resolvedAt) return { kind: "changed", thread };
      const dropped = await dropResolution(id, thread.resolution);
      const now = await read.get(id);
      return now ? { kind: dropped ? "reopened" : "changed", thread: now } : { kind: "not_found" };
    },

    async reply(id, { turnId, resolvedAt, text, captures, pngs = {} }) {
      const thread = await read.get(id);
      if (!thread) return { kind: "not_found" };
      if (thread.annotation.undoes) return { kind: "locked", thread };
      const { resolution } = thread;
      // Replayed after a lost connection: the message is there, and a newer answer from Claude stays.
      const sent = thread.turns?.some((turn) => turn.id === turnId);
      if (resolution && resolution.resolvedAt !== resolvedAt) return { kind: sent ? "replied" : "changed", thread };
      // Claude's answer comes before the person's in the thread.
      if (resolution && !(await keepAnswer(paths, id, resolution, null, linkFile))) return { kind: "not_found" };
      const message = { id: turnId, at: new Date().toISOString() as IsoTime, author: LOCAL_USER, text, ...(captures ? { captures } : {}) };
      // Another computer can open the note and have it fixed again while this one writes.
      const isCurrent = async () => [undefined, resolvedAt].includes((await read.get(id))?.resolution?.resolvedAt);
      const outcome = await appendTurn(paths, id, message, (turn) => turn.id === turnId, (cut) => hasOther(cut, "id", turnId), config.dispatchKey, linkFile, pngs, isCurrent);
      if (outcome === "written" && resolution) await dropResolution(id, resolution);
      const now = await read.get(id);
      if (outcome === "gone" || !now) return { kind: "not_found" };
      if (outcome === "changed") return { kind: "changed", thread: now };
      // Fixed again just after isCurrent: the message is in the thread, but the note is not open for it.
      return { kind: now.resolution ? "kept" : "replied", thread: now };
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

    async editComment(id, comment, priority) {
      const thread = await read.get(id);
      if (!thread) return { kind: "not_found" };
      if (thread.resolution) return { kind: "already_resolved", thread };
      if (thread.annotation.undoes) return { kind: "locked", thread };
      const { priority: before, ...rest } = thread.annotation;
      const wanted = priorityField(priority ?? before);
      if (rest.comment === comment && wanted.priority === before) return { kind: "edited", thread };
      const file = join(paths.note(id), "annotation.json");
      // The hashes already signed are reused: a capture or a note changed in the meantime is not signed here.
      const hashes = verifyNote(config.dispatchKey, await readJson(file), id);
      const next: Annotation = {
        ...rest,
        comment,
        ...wanted,
        revision: (rest.revision ?? 0) + 1,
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

    watch(onChange, onScan) {
      const known = new Map<string, string>();
      const fingerprint = (t: Thread) =>
        JSON.stringify([t.annotation.seq, t.annotation.revision, t.resolution?.resolvedAt, t.resolution?.reply, t.incompleteTurns, t.turns?.map((turn) => [turn.n, turn.id, turn.verified])]);
      let timer: NodeJS.Timeout | null = null;
      let running = Promise.resolve();
      let waiting = false;
      const rescan = () => {
        // On a slow share, a reading can last longer than RESCAN_MS: the next ones do not pile up behind it.
        if (waiting) return;
        waiting = true;
        running = running.then(async () => {
          waiting = false;
          await watcher.follow();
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
          onScan?.();
        }).catch(() => undefined);
      };
      let initialized = false;
      const schedule = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(rescan, 150);
      };
      const watcher = watchNotes(paths, schedule);
      rescan();
      const interval = setInterval(rescan, RESCAN_MS);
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
    resolve: (id, reply, by, work) => writeResolution(paths, read, config.dispatchKey, id, reply, by, linkFile, followedTicket(config), work),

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

export interface TicketLink {
  url: string;
  /** The site of the note when it was linked. */
  origin: string;
  at: string;
  /** The person made this link on this computer. Otherwise it is only shown: a file of the share cannot say which link is the last one. */
  here: boolean;
}

/** One try to add an answer to a ticket. Until release, or for 10 minutes, no other browser or computer tries. */
export interface TicketClaim {
  /** From now on, this account may have added the answer. */
  startAs(account: string): Promise<void>;
  /** An earlier try, whose end is unknown, was made with this account. */
  triedAs(account: string): boolean;
  /** The same, with another account. */
  triedAsOther(account: string): boolean;
  /** Nobody took over since. */
  holds(): Promise<boolean>;
  /** The answer is on the ticket: nobody adds it again. */
  sent(): Promise<void>;
  /** The answer is surely not on the ticket: anyone may try again. */
  release(): Promise<void>;
}

/** The ticket files of the notes. Apart from Thread: nothing of a ticket reaches Claude, a copy or an export. */
export interface TicketFiles {
  /** null: no link, or one that this person's computers did not sign. */
  link(id: AnnotationId): Promise<TicketLink | null>;
  setLink(id: AnnotationId, link: Omit<TicketLink, "here"> | null): Promise<"written" | "gone" | "nokey">;
  /** The answer in place. signed: written by one of the person's computers. ticket: the one that computer followed for the note then. mark: names it on this ticket. isBack: this computer saw it leave the note, reopened since. */
  answer(id: AnnotationId, url: string): Promise<{ resolution: Resolution; signed: boolean; ticket: AnswerTicket | null; mark: string; isBack: boolean } | null>;
  isSent(id: AnnotationId, mark: string): Promise<boolean>;
  claim(id: AnnotationId, mark: string, now: number): Promise<TicketClaim | "sent" | "busy">;
  /** Does this mark name an answer of one of the notes, deleted ones included? */
  isMark(mark: string): boolean;
  /** Looks at each followed note as a card does, and forgets what this computer kept about the deleted ones. */
  prune(now: number): Promise<void>;
}

/** A try that did not end: its computer stopped, or the network did in the middle. Longer than any try. */
export const STALE_CLAIM_MS = 10 * 60_000;
const OLD_TRY_MS = 24 * 60 * 60_000;

/** Whole or not at all, even if the program stops. */
export async function replaceJson(file: string, value: object): Promise<void> {
  const tmp = join(dirname(file), tmpName("ticket"));
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: FILE_MODE });
  await renameRetry(tmp, file).catch(async (error) => {
    await unlink(tmp).catch(() => undefined);
    throw error;
  });
}

/** The ticket that this computer follows for a note, to write an answer for it. */
const followedTicket = (config: StoreConfig) => {
  const files = config.ticketsDir === undefined ? null : openTicketFiles(config, config.ticketsDir);
  return async (id: AnnotationId): Promise<AnswerTicket | null> => {
    const link = await files?.link(id);
    return link?.here ? { url: link.url, origin: link.origin } : null;
  };
};

/** ticketsDir: tickets/ next to the key (ticketsDirOf), on this computer only. */
export function openTicketFiles(config: StoreConfig, ticketsDir: string): TicketFiles {
  const paths = layout(config);
  const key = config.dispatchKey;
  const linkFile = config.linkFile ?? link;
  /** Never through a link out of the notes folder, and never waiting on a pipe. */
  const readBytes = (id: AnnotationId, name: string) => readPlain(join(paths.note(id), name), { root: paths.scope, at: [id, name] });
  const parse = (bytes: Buffer): unknown => {
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      return undefined;
    }
  };
  const read = (id: AnnotationId, name: string): Promise<unknown> => readBytes(id, name).then(parse, () => undefined);
  const isNote = (id: AnnotationId) => lstat(paths.note(id)).then((found) => found.isDirectory(), () => false);
  const replace = (id: AnnotationId, name: string, value: object) => replaceJson(join(paths.note(id), name), value);

  /**
   * What this computer keeps of a note: <random>.json, a link the person made; <mark>.seen, .gone and .sent, an answer
   * seen in place, seen gone, and added. No name is used again for something else, so what one program takes away,
   * another one cannot put back.
   */
  const keptDir = (id: string) => join(ticketsDir, "links", id);
  const namesIn = (dir: string) =>
    readdir(dir).catch((error): string[] => {
      if (code(error) === "ENOENT") return [];
      throw error;
    });
  const keep = (id: string, name: string, value: object = {}) => writeLocal(join(keptDir(id), name), value);
  const forget = (id: string, names: string[]) => Promise.all(names.map((name) => rm(join(keptDir(id), name), { force: true })));
  const consentNames = async (id: string) => (await namesIn(keptDir(id))).filter((name) => /^[0-9a-f]{16}\.json$/.test(name));
  const tryFile = (mark: string) => join(ticketsDir, "tries", `${mark}.json`);
  const readLocal = (file: string): Promise<unknown> => readFile(file).then(parse, () => undefined);
  async function writeLocal(file: string, value: object): Promise<void> {
    await mkdir(dirname(file), { recursive: true, mode: DIR_MODE });
    await replaceJson(file, { schemaVersion: 1, ...value });
  }

  /** The number of each ticket-<mark>.<n>.json of the note. */
  const tries = async (id: AnnotationId, mark: string) =>
    (await readdir(paths.note(id)).catch(() => []))
      .flatMap((name) => {
        const found = /^ticket-([0-9a-f]{32})\.([1-9]\d{0,8})\.json$/.exec(name);
        return found?.[1] === mark ? [Number(found[2])] : [];
      })
      .sort((a, b) => a - b);
  const nameOf = (mark: string, n: number) => `ticket-${mark}.${n}.json`;
  const readClaim = async (id: AnnotationId, mark: string, n: number) => TicketClaimSchema.safeParse(await read(id, nameOf(mark, n))).data;

  /** Kept here too: the share can lose it. */
  async function isSent(id: AnnotationId, mark: string): Promise<boolean> {
    if ((await namesIn(keptDir(id))).includes(`${mark}.sent`)) return true;
    const claims = await Promise.all((await tries(id, mark)).map((n) => readClaim(id, mark, n)));
    if (!claims.some((claim) => ticketSent(key, mark, claim?.sent))) return false;
    await keep(id, `${mark}.sent`).catch(() => undefined);
    return true;
  }

  /** Is this answer (null: none) back after it left the note? Notes that the others left it. names: listed before the note was read, or a newer answer would pass for one that left. */
  async function isBack(id: AnnotationId, mark: string | null, names: string[]): Promise<boolean> {
    for (const name of names) {
      const seen = /^([0-9a-f]{32})\.seen$/.exec(name)?.[1];
      if (!seen || seen === mark) continue;
      await keep(id, `${seen}.gone`);
      await forget(id, [name]);
    }
    if (mark === null || names.includes(`${mark}.gone`)) return mark !== null;
    if (!names.includes(`${mark}.seen`)) await keep(id, `${mark}.seen`);
    return false;
  }

  return {
    async link(id) {
      const names = await consentNames(id);
      const consents = await Promise.all(names.map(async (name) => TicketConsentSchema.safeParse(await readLocal(join(keptDir(id), name))).data));
      // Two of them: a link is being changed, or was when its program stopped. Only the last one counts.
      const consent = consents.reduce((last, one) => (one && (!last || one.at > last.at) ? one : last), undefined);
      let raw: unknown;
      try {
        raw = parse(await readBytes(id, "ticket.json"));
      } catch (error) {
        // Taken away by the person's other computer. A share that does not answer takes nothing away.
        if (code(error) === "ENOENT" && (await isNote(id))) await forget(id, names);
        return null;
      }
      const parsed = TicketLinkSchema.safeParse(raw);
      const found = parsed.success && ticketLinkSigned(key, id, parsed.data) ? parsed.data : null;
      const here = consent !== undefined && found?.url === consent.url && found.origin === consent.origin;
      // Another link took its place: put back later, the old one does not count as chosen.
      if (!here) await forget(id, names);
      return found && { url: found.url, origin: found.origin, at: here ? consent.at : found.at, here };
    },

    async setLink(id, wanted) {
      if (!key) return "nokey";
      if (!(await isNote(id))) return "gone";
      const before = await consentNames(id);
      if (wanted) {
        const { url, origin, at } = wanted;
        await replace(id, "ticket.json", { schemaVersion: 1, url, origin, at, sig: signTicketLink(key, id, wanted) });
        await keep(id, `${randomBytes(8).toString("hex")}.json`, { url, origin, at });
        await forget(id, before);
      } else {
        await forget(id, before);
        await rm(join(paths.note(id), "ticket.json"), { force: true });
      }
      return "written";
    },

    async answer(id, url) {
      if (!key) return null;
      const names = await namesIn(keptDir(id));
      let raw: unknown;
      try {
        raw = parse(await readBytes(id, "resolution.json"));
      } catch (error) {
        if (code(error) === "ENOENT" && (await isNote(id))) await isBack(id, null, names);
        return null;
      }
      const parsed = ResolutionSchema.safeParse(raw);
      if (!parsed.success) return null;
      const resolution = parsed.data as Resolution;
      const ticket = replyTicket(key, id, raw);
      const mark = ticketMark(key, id, resolution.resolvedAt, url);
      return { resolution, signed: ticket !== undefined, ticket: ticket ?? null, mark, isBack: await isBack(id, ticket?.url === url ? mark : null, names) };
    },

    isSent,

    async claim(id, mark, now) {
      if (!key || !(await isNote(id))) return "busy";
      const numbers = await tries(id, mark);
      const claims = await Promise.all(numbers.map((n) => readClaim(id, mark, n)));
      if (await isSent(id, mark)) return "sent";
      const last = numbers.at(-1) ?? 0;
      const seen = TicketTrySchema.safeParse(await readLocal(tryFile(mark))).data;
      if (last > 0) {
        // Timed here since this computer first saw it: the clock of the one that wrote it may be wrong.
        const of = claims.at(-1)?.id ?? "";
        if (!seen || seen.n !== last || seen.id !== of || seen.at > now) {
          await writeLocal(tryFile(mark), { n: last, id: of, at: now });
          return "busy";
        }
        if (now - seen.at < STALE_CLAIM_MS) return "busy";
      }
      // A stale try is not taken away but followed by the next number: of two that see it, only one creates that file.
      const n = last + 1;
      const name = nameOf(mark, n);
      let claim: { schemaVersion: 1; id: string; by?: string; sent?: string } = { schemaVersion: 1, id: randomBytes(16).toString("hex") };
      if ((await writeOnce(join(paths.note(id), tmpName("ticket")), join(paths.note(id), name), JSON.stringify(claim), linkFile)) !== "written") return "busy";
      // Without this file, the wait only starts at the next look.
      await writeLocal(tryFile(mark), { n, id: claim.id, at: now }).catch(() => undefined);
      const accounts = claims.flatMap((earlier) => (earlier?.by === undefined ? [] : [earlier.by]));
      const change = (more: object) => replace(id, name, (claim = { ...claim, ...more }));
      return {
        startAs: (account) => change({ by: signTicketAccount(key, mark, account) }),
        triedAs: (account) => accounts.includes(signTicketAccount(key, mark, account)),
        triedAsOther: (account) => accounts.some((by) => by !== signTicketAccount(key, mark, account)),
        holds: async () => (await tries(id, mark)).at(-1) === n && (await readClaim(id, mark, n))?.id === claim.id,
        async sent() {
          await keep(id, `${mark}.sent`).catch(() => undefined);
          await change({ sent: signTicketSent(key, mark) });
        },
        async release() {
          await rm(join(paths.note(id), name), { force: true });
          // The stale try before this one stays stale.
          if (last > 0 && seen) await writeLocal(tryFile(mark), seen);
        },
      };
    },

    isMark: (mark) => isTicketMark(key, mark),

    async prune(now) {
      const names = (dir: string) => readdir(join(ticketsDir, dir)).catch(() => []);
      // Only the files in place: one on its way to its name (replaceJson) is not left over.
      for (const name of (await names("tries")).filter((name) => /^[0-9a-f]{32}\.json$/.test(name))) {
        const file = join(ticketsDir, "tries", name);
        const seen = TicketTrySchema.safeParse(await readLocal(file)).data;
        if (!seen || Math.abs(now - seen.at) > OLD_TRY_MS) await rm(file, { force: true });
      }
      for (const id of (await names("links")).map(parseAnnotationId)) {
        if (!id) continue;
        const isGone = await lstat(paths.note(id)).then(() => false, (error) => code(error) === "ENOENT");
        // Not when the whole folder is away, as with a share that is cut off.
        if (isGone && (await lstat(paths.scope).then(() => true, () => false))) await rm(keptDir(id), { recursive: true, force: true });
        // Changed meanwhile by the person's other computer: a link or an answer that left is noted, in case someone puts
        // it back; an answer that was added too, in case someone wipes the tries.
        else if (!isGone) {
          const followed = await this.link(id).catch(() => null);
          const answer = followed?.here ? await this.answer(id, followed.url).catch(() => null) : null;
          if (answer) await isSent(id, answer.mark).catch(() => false);
        }
      }
    },
  };
}
