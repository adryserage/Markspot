// The extension's service worker.
// - Alt+C or a click on the icon: injects the overlay into the tab (activeTab), which toggles the mode.
// - A saved note enters the send queue (local-store), then goes to the native host if it
//   answers. The host then becomes its only owner, and the note leaves the queue.
// - The host pushes changes (note resolved by Claude, removed): the worker relays them
//   to the overlays open on the page concerned.

import { ulid } from "ulid";
import {
  LOCAL_SCOPE,
  LOCAL_USER,
  UNSIGNED_ID,
  cutText,
  messageCount,
  pageKeyOf,
  priorityField,
  priorityOf,
  redactUrl,
  sameSite,
  type Annotation,
  type AnnotationId,
  type Author,
  type IsoTime,
  type Resolution,
  type Thread,
  type Turn,
} from "../../src/core/model.ts";
import { cleanPageEvents } from "../../src/core/page-events.ts";
import { maskSecrets } from "../../src/core/secrets.ts";
import { attachFailures, cleanRecording, cleanSteps } from "../../src/core/steps.ts";
import { sanitizeStrokes } from "../../src/core/drawing.ts";
import { currentLang, parseLangChoice, setLang, t, type LangChoice } from "../../src/core/i18n.ts";
import { agentOf, type SendTarget } from "../../src/core/protocol.ts";
import { canUndo } from "../../src/core/changes.ts";
import { issueUrl, parseTracker, siteKey, trackerText } from "../../src/core/issue.ts";
import type { SetupState } from "../../src/core/setup.ts";
import { burnStrokes, captureTab, captureZones } from "./capture.ts";
import { LANG_KEY, langOf, readLangChoice } from "./lang.ts";
import { sourceHintFor } from "./source-hint.ts";
import { FROM_LOAD_KEY, followFromLoad, installHook, readFailures, readPageEvents } from "./page-events.ts";
import { pageHook } from "./page-hook-func.js";
import { clearRecording, followRecording, keepRecording, readRecording } from "./recording.ts";
import { createHostLink, nativePort } from "./link.ts";
import { forgetRemote, redeemLink, remotePort, savedRemote } from "./remote.ts";
import { parseLink } from "../../src/core/remote-link.ts";
import {
  afterPng,
  allAnnotations,
  capturePng,
  createFromDraft,
  discardDraft,
  dropAfter,
  copiedNotes,
  editQueued,
  exportAll,
  keepAfter,
  queuedResolutions,
  setAfter,
  setCopied,
  setQueuedResolution,
  outboxPngs,
  purgeOldDrafts,
  putDraft,
  readDraft,
  removeFromOutbox,
  withoutAfter,
} from "./local-store.ts";
import { OVERLAY_PORT, type HostOption, type HostOptions, type NoteView, type OverlayPush, type OverlayReply, type OverlayRequest, type ShortcutPush } from "./messages.ts";
import { createSyncGate } from "./sync-gate.ts";

declare const __MARKSPOT_NATIVE__: boolean;

// --------------------------------------------------------------- host link

const localPort = __MARKSPOT_NATIVE__ ? nativePort : null;
/** The address of the other computer, or null: notes go to the program on this computer. */
let remote: string | null = null;
const host = createHostLink(
  savedRemote().then(
    (url) => ((remote = url) ? remotePort(url as string) : localPort),
    () => localPort,
  ),
);
/** Notes written by the host, kept up to date by sync and by its pushes. */
const threads = new Map<AnnotationId, Thread>();
const overlays = new Set<chrome.runtime.Port>();
/** A reply that reads threads waits for the sync that follows each connection (see sync-gate.ts). */
const threadsSync = createSyncGate(3000);

/** To the overlays of the same site: each one files the note under "This page" or "Whole site". */
function broadcast(push: OverlayPush, url: string): void {
  for (const port of overlays) {
    const portUrl = port.sender?.url;
    if (!portUrl || !sameSite(portUrl, url)) continue;
    // A message opens the menu: only on the note's page.
    if (push.type === "notice" && pageKeyOf(portUrl) !== pageKeyOf(url)) continue;
    port.postMessage(push);
  }
}

/** To all open overlays, whatever their page. */
function broadcastAll(push: OverlayPush): void {
  for (const port of overlays) port.postMessage(push);
}

/** The review link shows once, from this many notes resolved by Claude. Read at startup (see ready). */
const RATE_AFTER = 3;
const RATE_KEY = "rateShown";
let rateShown = true;

/** The notes copied to be pasted elsewhere, with their last message at that time. Read at startup (see ready). */
let copied = new Map<string, string>();

/**
 * An unsigned note does not pass for one written by the person, neither on the page nor once copied.
 * A local program older than 0.6.0 says nothing: the note then keeps its author.
 */
function hostView(thread: Thread): NoteView {
  const unsigned: Author = { kind: "agent", id: UNSIGNED_ID, name: t("overlay.unsigned") };
  const annotation: Annotation = thread.verified === false ? { ...thread.annotation, author: unsigned } : thread.annotation;
  // An answer from Claude can come from a computer without the key: like the resolution, it keeps its author.
  const turns = (thread.turns ?? []).map((turn) => (turn.verified !== true && turn.author.kind === "user" ? { ...turn, author: unsigned } : turn));
  // A message written since, here or on another computer, is not in the copied text.
  const isCopied = copied.get(annotation.id) === (turns.at(-1)?.id ?? "");
  return { annotation, resolution: thread.resolution, turns, omittedTurns: thread.omittedTurns ?? 0, ...(thread.incompleteTurns ? { incompleteTurns: true as const } : {}), pending: false, copied: isCopied, undoable: canUndo(thread) };
}

function outboxView(annotation: Annotation, resolution: Resolution | null): NoteView {
  return { annotation, resolution, turns: [], omittedTurns: 0, pending: true, copied: copied.has(annotation.id), undoable: false };
}

/** With the oldest messages, asked for in slices when they did not fit in a frame. omittedTurns says how many are still missing. */
async function wholeThread(thread: Thread): Promise<Thread> {
  const { turns = [], omittedTurns = 0 } = thread;
  const before = turns[0]?.n;
  const older: Turn[] = [];
  while (before !== undefined && older.length < omittedTurns) {
    const reply = await host.request({ type: "turns", id: thread.annotation.id, after: older.at(-1)?.n ?? 0, before }).catch(() => null);
    if (reply?.type !== "turns" || reply.turns.length === 0) break;
    older.push(...reply.turns);
  }
  // A slice missing in the middle would pass for the start of the thread: all of them, or none.
  return older.length < omittedTurns ? thread : { ...thread, turns: [...older, ...turns], omittedTurns: 0 };
}

/** The notes the local program holds that have a thread: the export takes them besides the queue. */
async function threadsToExport(): Promise<NoteView[]> {
  const notes: NoteView[] = [];
  for (const thread of [...threads.values()]) if (messageCount(thread) > 1 || thread.incompleteTurns) notes.push(hostView(await wholeThread(thread)));
  return notes;
}

async function forgetCopied(ids: AnnotationId[]): Promise<void> {
  const had = ids.filter((id) => copied.delete(id));
  if (had.length > 0) await setCopied(copied);
}

/** Keeps a note the host answered before the cleaning it asks for: a change pushed meanwhile is newer, and is the one shown. */
async function keepAnswer(thread: Thread, clean: () => Promise<void>): Promise<NoteView> {
  const { id, page } = thread.annotation;
  threads.set(id, thread);
  await clean();
  const latest = threads.get(id);
  if (latest) broadcast({ type: "note", note: hostView(latest) }, page.url);
  return hostView(latest ?? thread);
}

host.onPush((push) => {
  if (push.type === "thread") {
    threads.set(push.thread.annotation.id, push.thread);
    broadcast({ type: "note", note: hostView(push.thread) }, push.thread.annotation.page.url);
  } else {
    const known = threads.get(push.id);
    threads.delete(push.id);
    void dropAfter([push.id]);
    if (known) broadcast({ type: "removed", id: push.id }, known.annotation.page.url);
  }
});

let flushing: Promise<void> = Promise.resolve();
/** Changes when the linked computer changes: a send already in progress stops, and its note stays queued for the new computer. */
let hostTurn = 0;
/** Two screenshots through a slow tunnel: much more than the usual timeout. */
const CREATE_TIMEOUT_MS = 120_000;

/**
 * Runs after the queue send in progress. Every write to the queue (editing, resolving,
 * reopening a queued note) goes through here: otherwise the send would read the note before the
 * change and lose the change when it removes the note from the queue.
 */
function afterFlush<T>(fn: () => Promise<T>): Promise<T> {
  const run = flushing.then(fn);
  flushing = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Sends the queue to the host, in order. create is idempotent: a dropped connection duplicates nothing. */
function flushOutbox(): Promise<void> {
  // Through afterFlush: an error during the send does not block the operations that follow.
  return afterFlush(async () => {
    if (!host.connected) return;
    const turn = hostTurn;
    for (const note of await allAnnotations()) {
      const pngs = await outboxPngs(note.id);
      if (!pngs) continue;
      const { schemaVersion: _version, seq: _seq, ...annotation } = note;
      // Before the note: an older host refuses a long resolution, whatever the note, and would keep the note open without it.
      const queuedResolution = (await queuedResolutions()).get(note.id);
      const long = queuedResolution?.reply ?? "";
      const first = long.length > 4000 ? await host.request({ type: "resolve", id: note.id, reply: long }).catch(() => null) : undefined;
      if (first === null || turn !== hostTurn) return;
      const refused = first?.type === "rejected" && first.reason === "invalid message";
      const reply = refused ? first : await host.request({ type: "create", annotation, pngs }, CREATE_TIMEOUT_MS).catch(() => null);
      if (turn !== hostTurn) return;
      // The note stays queued with its long text, says so, and does not hold back the others.
      if (reply?.type === "rejected" && reply.reason === "invalid message") {
        await ready;
        broadcast({ type: "notice", text: t("worker.noteTooNew", { seq: note.seq }) }, note.page.url);
        continue;
      }
      if (reply?.type !== "created") return; // host gone or note refused: we will try again
      // No wait between an answer of the host and threads.set: it would undo a change pushed meanwhile (#199).
      let thread = reply.thread;
      // Resolved by hand while it was queued: the resolution goes too.
      if (queuedResolution && !thread.resolution) {
        const resolved = await host.request({ type: "resolve", id: note.id, reply: queuedResolution.reply }).catch(() => null);
        if (resolved === null || turn !== hostTurn) return; // host gone: the note stays queued with its resolution
        if (resolved.type === "resolved") thread = resolved.thread;
        // Older host that refuses: the note goes as open, and we say so instead of staying silent.
        else void ready.then(() => broadcast({ type: "notice", text: t("worker.arrivedOpen", { seq: thread.annotation.seq }) }, thread.annotation.page.url));
      }
      threads.set(note.id, thread);
      broadcast({ type: "note", note: hostView(thread) }, thread.annotation.page.url);
      await removeFromOutbox(note.id);
      // An older host keeps the note without its priority or its steps, and does not say so.
      const lost: Array<"worker.priorityLost" | "worker.stepsLost"> = [];
      if (priorityOf(thread.annotation) !== priorityOf(note)) lost.push("worker.priorityLost");
      if ((thread.annotation.steps?.length ?? 0) < (note.steps?.length ?? 0)) lost.push("worker.stepsLost");
      if (lost.length > 0) {
        await ready;
        // In one notice: a second one would replace the first.
        broadcast({ type: "notice", text: lost.map((key) => t(key, { seq: thread.annotation.seq })).join(" ") }, thread.annotation.page.url);
      }
    }
  });
}

/** Past this, the list is slow or lost: the queue and the replies no longer wait for it. */
const SYNC_SLOW_MS = 15_000;
const SYNC_LIMIT_MS = 2 * 60_000;
const SYNC_PAUSE_MAX_MS = 60_000;
const after = (ms: number) => new Promise<undefined>((resolve) => setTimeout(resolve, ms));
/** The whole list was read since the last connection: a page that opens its port can ask for it. */
let listed = false;
/** Changes with each connection and each computer: the sync asked before stops. */
let connection = 0;

host.onConnected(async () => {
  const own = ++connection;
  const synced = threadsSync.expect();
  listed = false;
  threads.clear();
  for (let limit = SYNC_LIMIT_MS, pause = SYNC_SLOW_MS;; limit *= 2, pause = Math.min(pause * 2, SYNC_PAUSE_MAX_MS)) {
    const sync = host.request({ type: "sync" }, limit).catch(() => null);
    let reply = await Promise.race([sync, after(SYNC_SLOW_MS)]);
    if (own !== connection) return;
    synced();
    if (reply === undefined) {
      void flushOutbox(); // the queue does not wait for the list
      // The host answers in order: a ping answered before the list says that the list is lost. Asking for the list again
      // while it is only slow would keep the host busy, and the person's own requests would wait behind.
      const ping = host.request({ type: "ping", parts: true }, limit).then(() => undefined, () => undefined);
      reply = await Promise.race([sync, ping]);
      if (own !== connection) return;
    }
    if (reply?.type === "synced") {
      listed = true;
      // Removed or resolved while the connection was cut, or this worker stopped: no push said so.
      broadcastAll({ type: "refresh" });
      // The notes removed or reopened while this browser was closed.
      await keepAfter(resolutionsByClaude());
      await flushOutbox();
      return; // not on listed: another connection may have begun meanwhile, with its own sync
    }
    // Refused, so answered at once: asking again without a pause would never stop.
    if (reply) {
      void flushOutbox();
      await after(pause);
    }
    // A request would open the port again, before its delay.
    if (own !== connection || !host.connected) return;
  }
});
// Without a local program, the first Alt+C does not wait for a sync that never comes.
host.onUnreachable(() => threadsSync.done());

const resolutionsByClaude = () => [...threads.values()].flatMap(({ resolution }) => (resolution?.author.kind === "agent" ? [resolution] : []));

/** Switches computer: the old one's notes leave the pages, the new one's sync brings its own. */
async function changeHost(url: string | null): Promise<void> {
  remote = url;
  hostTurn++;
  connection++;
  listed = false;
  threads.clear();
  threadsSync.expect();
  broadcastAll({ type: "refresh" });
  await host.use(url ? remotePort(url) : localPort);
}

async function connectRemote(text: string): Promise<OverlayReply> {
  const link = parseLink(text);
  if (!link) return { ok: false, error: t("worker.linkInvalid") };
  const outcome = await redeemLink(link);
  if (outcome === "refused") return { ok: false, error: t("worker.linkRefused") };
  if (outcome === "silent") return { ok: false, error: t("worker.linkSilent", { address: link.url }) };
  await changeHost(link.url);
  return { ok: true, type: "done" };
}

/**
 * Removes these notes, only if they belong to this site. Runs after the queue send in
 * progress: otherwise the host would recreate a note on its way right after its removal.
 */
function clearOnSite(
  site: string,
  ids: AnnotationId[],
  includeOpen: boolean,
): Promise<{ ids: AnnotationId[]; error?: string }> {
  return afterFlush(async () => {
    const wanted = new Set(ids);
    const removed: AnnotationId[] = [];
    const resolutions = await queuedResolutions();
    for (const note of await allAnnotations()) {
      if (!wanted.has(note.id) || !sameSite(note.page.url, site)) continue;
      if (!includeOpen && !resolutions.has(note.id)) continue;
      await removeFromOutbox(note.id);
      removed.push(note.id);
      broadcast({ type: "removed", id: note.id }, note.page.url);
    }
    const onHost = ids.filter((id) => {
      const thread = threads.get(id);
      return thread && sameSite(thread.annotation.page.url, site) && (includeOpen || thread.resolution);
    });
    if (onHost.length > 0) {
      const reply = await host.request({ type: "clear", ids: onHost, includeOpen }).catch(() => null);
      // Notes already removed from the queue stay removed: we say which ones, with the error.
      if (reply?.type !== "cleared") return { ids: removed, error: t("worker.noAnswer") };
      for (const id of reply.ids) {
        const known = threads.get(id);
        threads.delete(id);
        removed.push(id);
        if (known) broadcast({ type: "removed", id }, known.annotation.page.url);
      }
    }
    await forgetCopied(removed);
    await dropAfter(removed);
    return { ids: removed };
  });
}

/** View of a note still queued, with its local resolution. Broadcast to the open overlays of its site. */
async function queuedView(id: AnnotationId): Promise<NoteView> {
  const annotation = (await allAnnotations()).find((a) => a.id === id);
  if (!annotation) throw new Error(t("worker.noteNotFound"));
  const note = outboxView(annotation, (await queuedResolutions()).get(id) ?? null);
  broadcast({ type: "note", note }, annotation.page.url);
  return note;
}

async function notesForSite(url: string): Promise<NoteView[]> {
  const resolutions = await queuedResolutions();
  const annotations = await allAnnotations();
  // Read after the queue: a note that leaves it meanwhile is already in threads.
  const fromHost = [...threads.values()].filter((t) => sameSite(t.annotation.page.url, url)).map(hostView);
  const queued = annotations
    .filter((a) => sameSite(a.page.url, url) && !threads.has(a.id))
    .map((annotation) => outboxView(annotation, resolutions.get(annotation.id) ?? null));
  return [...fromHost, ...queued].sort((a, b) => a.annotation.seq - b.annotation.seq);
}

// ----------------------------------------------------- Send to Claude

/** The project that receives a site's sends (never a value from the page). */
const targetKey = (url: string) => siteKey("target", url);

/** The saved choice: { name, host, dir, agent }, or a plain string (name only) from before the choice per computer. */
async function chosenTarget(url: string): Promise<SendTarget | null> {
  const key = await targetKey(url);
  const saved: unknown = (await chrome.storage.local.get(key))[key];
  if (typeof saved === "string" && saved) return { name: saved.slice(0, 80) };
  if (!saved || typeof saved !== "object") return null;
  const { name, host, dir, agent } = saved as { name?: unknown; host?: unknown; dir?: unknown; agent?: unknown };
  if (typeof name !== "string" || !name) return null;
  return {
    name: name.slice(0, 80),
    ...(typeof host === "string" && host ? { host: host.slice(0, 80) } : {}),
    ...(typeof dir === "string" && dir ? { dir } : {}),
    ...(agent === "codex" ? { agent } : {}),
  };
}

async function saveTarget(url: string, target: SendTarget | null): Promise<void> {
  if (target?.name) {
    const value = {
      name: target.name.slice(0, 80),
      ...(target.host ? { host: target.host.slice(0, 80) } : {}),
      ...(target.dir ? { dir: target.dir } : {}),
      ...(target.agent ? { agent: target.agent } : {}),
    };
    await chrome.storage.local.set({ [await targetKey(url)]: value });
  } else await chrome.storage.local.remove(await targetKey(url));
}

/** The repository or the team that receives a site's tickets. */
const trackerKey = (url: string) => siteKey("tracker", url);

/** Sends these notes, already with the local program. The reply is "sent", "choose" or an error. */
async function sendNotes(ids: AnnotationId[], url: string, to: SendTarget | null) {
  const reply = await host.request({
    type: "send",
    ids,
    url,
    // A choice without an agent is Claude Code: say it, or Codex could take its place in the same folder.
    ...(to ? { to: to.name, ...(to.host ? { host: to.host } : {}), ...(to.dir ? { dir: to.dir } : {}), agent: agentOf(to) } : {}),
  });
  if (reply.type === "choose" || reply.type === "sent") return reply;
  const reason = reply.type === "rejected" ? reply.reason : "";
  const error =
    reason === "nobody listens" ? t("worker.nobodyListens")
    : reason === "no dispatch key" ? t("worker.noDispatchKey")
    : reason === "session acts without asking" ? t("worker.unsafeSession")
    : t("worker.refusedUpdate");
  return { type: "error" as const, error };
}

/** Writes the note that asks to undo a fix, then sends it to the project and the agent that made it, whatever the site's choice in "Send to". */
async function askUndo(id: AnnotationId, resolvedAt: string, url: string): Promise<OverlayReply> {
  const origin = threads.get(id);
  const project = origin?.resolution?.project;
  if (!origin || !project || origin.resolution?.resolvedAt !== resolvedAt) return { ok: false, error: t("worker.cannotUndo") };
  const written = await host.request({ type: "undo", id, resolvedAt, comment: t("worker.undoComment", { seq: origin.annotation.seq }) });
  if (written.type !== "created") return { ok: false, error: t("worker.cannotUndo") };
  const { thread } = written;
  threads.set(thread.annotation.id, thread);
  broadcast({ type: "note", note: hostView(thread) }, thread.annotation.page.url);
  const { seq } = thread.annotation;
  try {
    // Signed with the project: a changed author leaves neither a project nor changes to undo.
    const agent = origin.resolution.author.id === "codex" ? "codex" : "claude-code";
    // A session can listen under another name than its folder's.
    const live = await host.request({ type: "listeners", url });
    const same = live.type === "listeners" ? live.listeners.find((l) => l.host === project.host && l.dir === project.dir && agentOf(l) === agent) : undefined;
    const sent = await sendNotes([thread.annotation.id], url, { ...project, name: same?.name || project.name, agent });
    if (sent.type === "sent") return { ok: true, type: "undo", seq, to: sent.to, listening: sent.listening };
    return { ok: true, type: "undo", seq, to: project.name, listening: 0, error: sent.type === "error" ? sent.error : t("worker.nobodyListens") };
  } catch (error) {
    return { ok: true, type: "undo", seq, to: project.name, listening: 0, error: (error as Error).message };
  }
}

// ------------------------------------------------------------------ overlay

const EXPORT_URL = chrome.runtime.getURL("dist/export.html");
const SETUP_URL = chrome.runtime.getURL("dist/setup.html");
const OPTIONS_URL = chrome.runtime.getURL("dist/options.html");

async function putOverlay(tabId: number): Promise<void> {
  // First: the overlay may ask for the events at once. Without the hook, notes work without them.
  await installHook(tabId, pageHook).catch(() => undefined);
  await chrome.scripting.executeScript({ target: { tabId }, files: ["dist/overlay.js"] });
}

/** "!" on the icon, and why in its title: the page itself is out of reach. */
async function sayOnIcon(tabId: number, title: "worker.cannotAnnotate" | "worker.recordingStopped"): Promise<void> {
  await ready;
  await chrome.action.setBadgeText({ tabId, text: "!" });
  await chrome.action.setTitle({ tabId, title: t(title) });
}

async function injectOverlay(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id === undefined) return;
  try {
    await putOverlay(tab.id);
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  } catch {
    await sayOnIcon(tab.id, "worker.cannotAnnotate");
  }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-annotate") return;
  if (tab?.url?.startsWith(SETUP_URL)) {
    const push: ShortcutPush = { type: "shortcut" };
    await chrome.runtime.sendMessage(push).catch(() => undefined);
  } else await injectOverlay(tab);
});
chrome.action.onClicked.addListener(injectOverlay);

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== OVERLAY_PORT) return;
  overlays.add(port);
  // Opened again after the sync: the page may have missed what it changed.
  if (listed) port.postMessage({ type: "refresh" } satisfies OverlayPush);
  port.onDisconnect.addListener(() => {
    overlays.delete(port);
    const tabId = port.sender?.tab?.id;
    if (tabId !== undefined) followRecording(tabId, putOverlay, (tab) => sayOnIcon(tab, "worker.recordingStopped"));
  });
});
chrome.tabs.onRemoved.addListener((tabId) => void clearRecording(tabId));

/**
 * The address and the id come from the page: a tab acts only on the notes of its site. By
 * origin and not by path: a single-page app changes address without reloading.
 */
function fromSite(sender: chrome.runtime.MessageSender, url: string | undefined): boolean {
  return sameSite(sender.url, url);
}

/** Windows starts PowerShell twice for a full check: much more than the usual timeout. */
const FULL_STATUS_TIMEOUT_MS = 60_000;

async function setupState(full: boolean): Promise<SetupState> {
  const pong = await host.request({ type: "ping" }).catch(() => null);
  const reply = pong ? await host.request({ type: "status", full }, full ? FULL_STATUS_TIMEOUT_MS : undefined).catch(() => null) : null;
  const command = (await chrome.commands.getAll()).find((c) => c.name === "toggle-annotate");
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    host: pong?.type === "pong" ? { version: pong.version, status: reply?.type === "status" ? reply.status : null } : null,
    hostError: host.lastError,
    remote,
    shortcut: command?.shortcut ?? "",
  };
}

/** The local program reads the ticket, and may add an answer to it first: more than the usual timeout. */
const TICKET_TIMEOUT_MS = 60_000;

/** A note's page. The queue first: a note that leaves it is already in threads. */
async function pageOf(id: AnnotationId): Promise<string | undefined> {
  const find = async () => ((await allAnnotations()).find((a) => a.id === id) ?? threads.get(id)?.annotation)?.page.url;
  const known = await find();
  if (known) return known;
  // Unknown: the wake-up sync may have run past its timeout (slow share). We read again once.
  await host.request({ type: "sync" }).catch(() => null);
  return find();
}

async function answerSteps(request: Extract<OverlayRequest, { type: "keepSteps" | "stopSteps" | "steps" | "clearSteps" }>, tabId: number | undefined): Promise<OverlayReply> {
  if (tabId === undefined) return { ok: false, error: t("worker.noTab") };
  switch (request.type) {
    case "keepSteps":
      await keepRecording(tabId, request);
      return { ok: true, type: "done" };
    case "stopSteps": {
      const steps = cleanRecording(request.steps);
      // Kept at once: a click on the last step may already have left the page.
      await keepRecording(tabId, { steps, recording: false });
      const linked = attachFailures(steps, await readFailures(tabId), request.until);
      await keepRecording(tabId, { steps: linked, recording: false });
      return { ok: true, type: "steps", steps: linked, recording: false };
    }
    case "steps":
      return { ok: true, type: "steps", ...((await readRecording(tabId)) ?? { steps: [], recording: false }) };
    case "clearSteps":
      await clearRecording(tabId);
      return { ok: true, type: "done" };
  }
}

async function answer(request: OverlayRequest, sender: chrome.runtime.MessageSender): Promise<OverlayReply> {
  await ready; // the language is read before the first text sent back to the page
  if (request.type === "options" || request.type === "setOption") {
    // Same rule as below: a web page neither reads nor changes the options.
    if (!sender.url?.startsWith(OPTIONS_URL)) return { ok: false, error: t("worker.unknownPage") };
    if (request.type === "setOption") await setHostOption(request.option);
    return { ok: true, type: "options", options: await hostOptions() };
  }
  if (request.type === "setup" || request.type === "connectRemote" || request.type === "disconnectRemote") {
    // Only for the extension's page: a web page has no business knowing the computer's state, or choosing where notes go.
    if (!sender.url?.startsWith(SETUP_URL)) return { ok: false, error: t("worker.unknownPage") };
    if (request.type === "connectRemote") return connectRemote(request.link);
    if (request.type === "disconnectRemote") {
      await forgetRemote();
      await changeHost(null);
      return { ok: true, type: "done" };
    }
    return { ok: true, type: "setup", state: await setupState(request.full) };
  }
  // Before any other wait: the page may be about to leave, and the next one asks for its steps.
  if (request.type === "keepSteps" || request.type === "stopSteps" || request.type === "steps" || request.type === "clearSteps") return answerSteps(request, sender.tab?.id);
  if (request.type !== "capture" && request.type !== "captureZones") await threadsSync.ready();
  if (request.type === "exportThreads") {
    // Every site's notes: for the extension's page only.
    if (!sender.url?.startsWith(EXPORT_URL)) return { ok: false, error: t("worker.unknownPage") };
    return { ok: true, type: "notes", notes: await threadsToExport() };
  }
  if ("url" in request && !fromSite(sender, request.url)) return { ok: false, error: t("worker.unknownPage") };
  if ("id" in request && !fromSite(sender, await pageOf(request.id))) return { ok: false, error: t("worker.noteNotFound") };
  switch (request.type) {
    case "capture": {
      if (sender.tab?.id === undefined) return { ok: false, error: t("worker.noTab") };
      const capture = await captureTab({ id: sender.tab.id, windowId: sender.tab.windowId }, request.zone, request.pageZone, request.viewport, request.masks);
      const draftId = ulid();
      await putDraft(draftId, capture);
      return { ok: true, type: "captured", draftId, png: capture.png.zone, masked: capture.meta.zone.redactions?.length ?? 0 };
    }
    case "events": {
      const ids = Array.isArray(request.ids) ? request.ids.filter((id) => Number.isSafeInteger(id)).slice(-50) : [];
      const read = await readPageEvents(sender.tab?.id, request.excerpts === true ? ids : undefined);
      return read ? { ok: true, type: "events", ...read } : { ok: false, error: t("overlay.eventsUnread") };
    }
    case "save": {
      const events = cleanPageEvents(request.events);
      const steps = cleanSteps(request.steps);
      const strokes = sanitizeStrokes(request.strokes);
      const sourceHint = await sourceHintFor(sender.tab?.id, request.mark.anchor.selector);
      const mark = sourceHint ? { ...request.mark, anchor: { ...request.mark.anchor, sourceHint } } : request.mark;
      const annotation = await createFromDraft(request.draftId, (capture) => ({
        id: request.draftId as AnnotationId,
        scope: LOCAL_SCOPE,
        createdAt: new Date().toISOString() as IsoTime,
        author: LOCAL_USER,
        source: { kind: "extension", trust: "owner" },
        page: { url: redactUrl(request.url), title: cutText(maskSecrets(request.title), 300) },
        mark: strokes.length > 0 ? { ...mark, drawing: strokes } : mark,
        viewport: request.viewport,
        comment: request.comment,
        ...priorityField(request.priority),
        captures: capture.meta,
        ...(events.length > 0 ? { events } : {}),
        ...(steps.length > 0 ? { steps } : {}),
      }), strokes.length > 0 ? (png) => burnStrokes(png, strokes) : undefined);
      await flushOutbox();
      const written = threads.get(annotation.id);
      const note: NoteView = written ? hostView(written) : outboxView(annotation, null);
      return { ok: true, type: "saved", note };
    }
    case "edit": {
      const queued = await afterFlush(() => editQueued(request.id, request.comment, request.priority));
      if (queued === "resolved") return { ok: false, error: t("worker.reopenFirst") };
      // The copied text is no longer the note's text: the note is to be handled again.
      if (queued) {
        await forgetCopied([request.id]);
        const note = outboxView(queued, null);
        broadcast({ type: "note", note }, queued.page.url);
        return { ok: true, type: "edited", note };
      }
      const reply = await host.request({ type: "edit", id: request.id, comment: request.comment, priority: request.priority });
      if (reply.type !== "edited") {
        return { ok: false, error: t(reply.type !== "rejected" ? "worker.refused" : reply.reason === "note already resolved" ? "worker.alreadyResolved" : reply.reason === "invalid message" ? "worker.refusedUpdate" : "worker.refused") };
      }
      const note = await keepAnswer(reply.thread, () => forgetCopied([request.id]));
      // An older host saves the comment, ignores the priority and does not say so.
      if (priorityOf(reply.thread.annotation) !== request.priority) return { ok: false, error: t("worker.refusedUpdate") };
      return { ok: true, type: "edited", note };
    }
    case "clear": {
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      const result = await clearOnSite(sender.url, request.ids, request.includeOpen);
      return { ok: true, type: "cleared", ...result };
    }
    case "resolve": {
      // Written in the language chosen at the time the note is resolved.
      const reply = request.reply.trim() || t("worker.resolvedByHand");
      const resolution: Resolution = {
        schemaVersion: 1,
        annotationId: request.id,
        resolvedAt: new Date().toISOString() as IsoTime,
        author: LOCAL_USER,
        reply,
      };
      if (await afterFlush(() => setQueuedResolution(request.id, resolution))) {
        return { ok: true, type: "state", note: await queuedView(request.id) };
      }
      const answer = await host.request({ type: "resolve", id: request.id, reply });
      if (answer.type !== "resolved") return { ok: false, error: t(answer.type === "rejected" && answer.reason === "invalid message" ? "worker.refusedUpdate" : "worker.noteNotFound") };
      threads.set(answer.thread.annotation.id, answer.thread);
      broadcast({ type: "note", note: hostView(answer.thread) }, answer.thread.annotation.page.url);
      return { ok: true, type: "state", note: hostView(answer.thread) };
    }
    case "reopen": {
      await dropAfter([request.id]); // it shows the fix that is taken back
      await forgetCopied([request.id]); // reopened: the fix has to be done again, so copied again
      if (await afterFlush(() => setQueuedResolution(request.id, null))) {
        return { ok: true, type: "state", note: await queuedView(request.id) };
      }
      const known = threads.get(request.id);
      if (!known?.resolution) return { ok: false, error: t("worker.alreadyOpen") };
      const answer = await host.request({ type: "reopen", id: request.id, resolvedAt: known.resolution.resolvedAt });
      if (answer.type !== "reopened") {
        return { ok: false, error: t(answer.type === "rejected" && answer.reason === "resolution changed" ? "worker.claudeReplied" : answer.type === "rejected" && answer.reason === "thread full" ? "worker.threadFull" : answer.type === "rejected" && answer.reason === "thread busy" ? "worker.threadBusy" : "worker.noteNotFound") };
      }
      threads.set(answer.thread.annotation.id, answer.thread);
      broadcast({ type: "note", note: hostView(answer.thread) }, answer.thread.annotation.page.url);
      return { ok: true, type: "state", note: hostView(answer.thread) };
    }
    case "reply": {
      const capture = request.draftId ? await readDraft(request.draftId) : null;
      if (request.draftId && !capture) return { ok: false, error: t("worker.captureExpired") };
      const answer = await host.request(
        {
          type: "reply",
          id: request.id,
          turnId: request.turnId,
          resolvedAt: request.resolvedAt,
          text: request.text,
          ...(capture ? { captures: capture.meta, pngs: capture.png } : {}),
        },
        CREATE_TIMEOUT_MS,
      );
      if (answer.type !== "replied") {
        const reason = answer.type === "rejected" ? answer.reason : "";
        // A local program that does not know threads refuses the message as invalid.
        return { ok: false, error: t(reason === "resolution changed" ? "worker.claudeReplied" : reason === "thread full" ? "worker.threadFull" : reason === "thread busy" ? "worker.threadBusy" : reason === "note not found" ? "worker.noteNotFound" : reason === "request to undo" ? "worker.refused" : "worker.refusedUpdate") };
      }
      const note = await keepAnswer(answer.thread, async () => {
        if (request.draftId) await discardDraft(request.draftId);
        // It shows the fix the person just answered. Resolved again meanwhile: the capture of the new fix stays.
        if (!threads.get(request.id)?.resolution) await dropAfter([request.id]);
        await forgetCopied([request.id]); // a new round: the copied text is no longer the whole note
      });
      return { ok: true, type: "state", note };
    }
    case "send": {
      if (!__MARKSPOT_NATIVE__) return { ok: false, error: t("worker.trialNoHost") };
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      await flushOutbox(); // notes still queued go to the local program first
      const ids = request.ids.filter((id) => {
        const thread = threads.get(id);
        return thread && !thread.resolution && fromSite(sender, thread.annotation.page.url);
      }).slice(0, 500); // beyond that, asDispatch refuses the whole dispatch
      if (ids.length === 0) return { ok: false, error: t("worker.noOpenNote") };
      const to = await chosenTarget(sender.url);
      if (!to) {
        // Without a choice, the local program would prefer Claude Code: with both agents, the person chooses.
        const live = await host.request({ type: "listeners", url: sender.url });
        if (live.type === "listeners" && new Set(live.listeners.map(agentOf)).size > 1) return { ok: true, type: "choose", listeners: live.listeners };
      }
      const reply = await sendNotes(ids, sender.url, to);
      if (reply.type === "choose") return { ok: true, type: "choose", listeners: reply.listeners };
      if (reply.type === "error") return { ok: false, error: reply.error };
      await saveTarget(sender.url, {
        name: reply.to,
        ...(reply.host ? { host: reply.host } : {}),
        ...(reply.dir ? { dir: reply.dir } : {}),
        ...(reply.agent ? { agent: reply.agent } : {}),
      });
      return { ok: true, type: "sent", count: ids.length, to: reply.to, ...(reply.host ? { host: reply.host } : {}), ...(reply.agent ? { agent: reply.agent } : {}), listening: reply.listening };
    }
    case "undo":
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      return askUndo(request.id, request.resolvedAt, sender.url);
    case "ticket": {
      const reply = threads.has(request.id) ? await host.request({ type: "ticket", id: request.id }, TICKET_TIMEOUT_MS).catch(() => null) : null;
      return { ok: true, type: "ticket", ticket: reply?.type === "ticket" ? reply.ticket : null };
    }
    case "linkTicket":
    case "setTicketSync": {
      const reply = await host.request(
        request.type === "linkTicket"
          ? { type: "linkTicket", id: request.id, address: request.address?.slice(0, 2000) ?? null }
          : { type: "setTicketSync", id: request.id, origin: new URL(sender.url!).origin, on: request.on },
        TICKET_TIMEOUT_MS,
      );
      if (reply.type === "ticket") return { ok: true, type: "ticket", ticket: reply.ticket };
      const reason = reply.type === "rejected" ? reply.reason : "";
      return { ok: false, error: t(reason === "not a ticket" ? "worker.notATicket" : reason === "no dispatch key" ? "worker.noDispatchKey" : reason === "note not found" ? "worker.noteNotFound" : "worker.refused") };
    }
    case "targets": {
      if (!__MARKSPOT_NATIVE__ || !sender.url) return { ok: true, type: "targets", listeners: [], chosen: null, codex: false };
      const reply = await host.request({ type: "listeners", url: sender.url }).catch(() => null);
      const listeners = reply?.type === "listeners" ? reply.listeners : [];
      const chosen = await chosenTarget(sender.url);
      // The saved choice counts too: a send waits for the Codex session it names, even when it no longer listens.
      const codex = chosen?.agent === "codex" || (reply?.type === "listeners" && (reply.agents?.includes("codex") === true || reply.listeners.some((l) => l.agent === "codex")));
      return { ok: true, type: "targets", listeners, chosen, codex };
    }
    case "setTarget":
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      await saveTarget(sender.url, request.target);
      return { ok: true, type: "done" };
    case "tracker": {
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      const key = await trackerKey(sender.url);
      const tracker = parseTracker((await chrome.storage.local.get(key))[key]);
      return { ok: true, type: "tracker", tracker: tracker && trackerText(tracker) };
    }
    case "openIssue": {
      const tracker = parseTracker(request.tracker);
      if (!tracker) return { ok: false, error: t("issue.badTracker") };
      const note = (await notesForSite(sender.url!)).find((n) => n.annotation.id === request.id);
      if (!note || note.resolution || note.annotation.undoes) return { ok: false, error: t("worker.noteNotFound") };
      if (note.annotation.comment !== request.comment) return { ok: true, type: "changed", note };
      await chrome.storage.local.set({ [await trackerKey(sender.url!)]: trackerText(tracker) });
      await openPage(issueUrl(tracker, note.annotation, { image: request.image }), sender.tab);
      return { ok: true, type: "done" };
    }
    case "openExport":
      await openExportPage(sender.tab);
      return { ok: true, type: "done" };
    case "copied": {
      const ids: AnnotationId[] = [];
      for (const { id, turn } of request.notes) {
        if (!fromSite(sender, await pageOf(id))) continue;
        ids.push(id);
        copied.delete(id); // the newest last
        copied.set(id, turn);
      }
      await setCopied(copied);
      const site = await notesForSite(sender.url!);
      for (const note of site) if (ids.includes(note.annotation.id)) broadcast({ type: "note", note }, note.annotation.page.url);
      return { ok: true, type: "notes", notes: site };
    }
    case "wholeNotes": {
      const notes: NoteView[] = [];
      for (const id of request.ids) {
        const thread = threads.get(id);
        if (thread && fromSite(sender, thread.annotation.page.url)) notes.push(hostView(await wholeThread(thread)));
      }
      return { ok: true, type: "notes", notes };
    }
    case "openSetup":
      await openSetupPage(sender.tab);
      return { ok: true, type: "done" };
    case "discard":
      await discardDraft(request.draftId);
      return { ok: true, type: "done" };
    case "list":
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      return { ok: true, type: "notes", notes: await notesForSite(sender.url) };
    case "thumbnail": {
      const queued = await capturePng(request.id, "zone");
      if (queued) return { ok: true, type: "thumbnail", png: queued, after: null };
      const reply = await host.request({ type: "capture", id: request.id, ...(request.original ? { original: true } : {}) }).catch(() => null);
      if (request.original) return { ok: true, type: "thumbnail", png: reply?.type === "capture" && reply.original ? reply.png : null, after: null };
      const resolvedAt = threads.get(request.id)?.resolution?.resolvedAt;
      return {
        ok: true,
        type: "thumbnail",
        png: reply?.type === "capture" ? reply.png : null,
        after: resolvedAt ? await afterPng(request.id, resolvedAt) : null,
      };
    }
    case "needAfter": {
      const wanted = new Set(request.ids);
      const missing = await withoutAfter(resolutionsByClaude().filter((r) => wanted.has(r.annotationId)));
      return { ok: true, type: "needAfter", ids: missing.map((r) => r.annotationId) };
    }
    case "captureZones": {
      if (sender.tab?.id === undefined) return { ok: false, error: t("worker.noTab") };
      return { ok: true, type: "zones", pngs: await captureZones({ id: sender.tab.id, windowId: sender.tab.windowId }, request.zones, request.viewport, request.masks) };
    }
    case "saveAfter":
      // Reopened or removed during the capture: it no longer shows the current fix.
      if (threads.get(request.id)?.resolution?.resolvedAt === request.resolvedAt) await setAfter(request.id, request.resolvedAt, request.png);
      return { ok: true, type: "done" };
    case "rate": {
      const byClaude = [...threads.values()].filter((thread) => thread.resolution?.author.kind === "agent");
      if (rateShown || byClaude.length < RATE_AFTER) return { ok: true, type: "rate", show: false };
      rateShown = true; // before the write: two cards opened together show only one
      await chrome.storage.local.set({ [RATE_KEY]: true });
      return { ok: true, type: "rate", show: true };
    }
    case "status":
      return {
        ok: true,
        type: "status",
        native: __MARKSPOT_NATIVE__,
        connected: host.connected,
        // Chrome's message when no local program is declared: not just a slow wake-up.
        missing: __MARKSPOT_NATIVE__ && /native messaging host not found/i.test(host.lastError ?? ""),
        lang: currentLang(),
      };
  }
}

chrome.runtime.onMessage.addListener((request: OverlayRequest, sender, sendResponse) => {
  answer(request, sender).then(sendResponse, (error: Error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

// --------------------------------------------------------- icon menu

const SETUP_MENU = "markspot-setup";
const EXPORT_MENU = "markspot-export";

/** The choice kept in storage ("auto": the browser's language). */
let langChoice: LangChoice = "auto";
let menus: Promise<void> = Promise.resolve();

/** Rebuilds the icon's menu in the current language; Chrome adds "Options" to it by itself. Queued: two rebuilds never overlap. */
function buildMenus(): Promise<void> {
  const create = (props: chrome.contextMenus.CreateProperties) =>
    new Promise<void>((resolve) => {
      chrome.contextMenus.create(props, () => {
        void chrome.runtime.lastError; // already there: nothing to do
        resolve();
      });
    });
  menus = menus
    .then(async () => {
      await chrome.contextMenus.removeAll();
      if (__MARKSPOT_NATIVE__) await create({ id: SETUP_MENU, title: t("worker.setupMenu"), contexts: ["action"] });
      await create({ id: EXPORT_MENU, title: t("worker.exportMenu"), contexts: ["action"] });
    })
    .catch(() => undefined);
  return menus;
}

/** Applies a language choice: the worker's texts, the icon's menu and title, open overlays. */
async function applyLangChoice(choice: LangChoice): Promise<void> {
  const lang = langOf(choice);
  const changed = lang !== currentLang();
  langChoice = choice;
  setLang(lang);
  if (changed) broadcastAll({ type: "lang", lang });
  await chrome.action.setTitle({ title: t("worker.actionTitle") }).catch(() => undefined);
  await buildMenus();
}

async function hostOptions(): Promise<HostOptions> {
  // Without the local program, or with an older one that refuses the request: null, and the page hides the option.
  const [wake, desktop, listen] = await Promise.all([
    host.request({ type: "getWakeUp" }).catch(() => null),
    host.request({ type: "getDesktopSend" }).catch(() => null),
    host.request({ type: "getAlwaysListen" }).catch(() => null),
  ]);
  return {
    wakeUp: wake?.type === "wakeUp" ? wake.wakeUp : null,
    desktopSend: desktop?.type === "desktopSend" ? desktop.on : null,
    alwaysListen: listen?.type === "alwaysListen" ? listen.on : null,
  };
}

async function setHostOption(option: HostOption): Promise<void> {
  const request =
    option.name === "wakeUp"
      ? ({ type: "setWakeUp", wakeUp: option.value } as const)
      : ({ type: option.name === "desktopSend" ? "setDesktopSend" : "setAlwaysListen", on: option.value } as const);
  await host.request(request).catch(() => undefined); // the page then shows the value read back
}

/** The language and the copied notes are read when the worker starts: answer() waits for them before producing any text. */
const ready: Promise<void> = Promise.all([
  readLangChoice().then(applyLangChoice).catch(() => undefined),
  copiedNotes().then((notes) => (copied = notes), () => undefined),
  chrome.storage.local.get(RATE_KEY).then((kept) => void (rateShown = kept[RATE_KEY] === true), () => undefined),
]).then(() => undefined);

// Changed elsewhere (another worker, a test over CDP): we follow the storage.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[FROM_LOAD_KEY]) void followFromLoad();
  const change = changes[LANG_KEY];
  if (!change) return;
  const choice = parseLangChoice(change.newValue);
  if (choice !== langChoice) void ready.then(() => applyLangChoice(choice));
});

async function openPage(url: string, nextTo?: chrome.tabs.Tab): Promise<void> {
  await chrome.tabs.create({ url, ...(nextTo?.index !== undefined ? { index: nextTo.index + 1 } : {}) });
}
const openExportPage = (nextTo?: chrome.tabs.Tab) => openPage(EXPORT_URL, nextTo);
const openSetupPage = (nextTo?: chrome.tabs.Tab) => openPage(SETUP_URL, nextTo);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === EXPORT_MENU) return openExportPage(tab);
  if (info.menuItemId === SETUP_MENU) return openSetupPage(tab);
});

// ---------------------------------------------------- doctor and tests

/** Access point for `markspot doctor` and the tests, over CDP. */
const api = {
  ping: () => host.request({ type: "ping" }),
  status: () => ({ native: __MARKSPOT_NATIVE__, connected: host.connected, lastError: host.lastError }),
  exportAll: async () => exportAll(new Date(), await threadsToExport()),
  threads: () => [...threads.values()],
};

declare global {
  // eslint-disable-next-line no-var
  var markspot: typeof api;
}
globalThis.markspot = api;

chrome.runtime.onStartup.addListener(host.connect);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  host.connect();
  // Only when the extension is added: never on an update of the extension or the browser.
  if (reason === "install" && __MARKSPOT_NATIVE__) void openSetupPage();
});
// On wake-up, replies wait for this connection's sync; without a host, nothing to wait for.
if (__MARKSPOT_NATIVE__) threadsSync.expect();
host.connect();
void purgeOldDrafts(Date.now());
void followFromLoad();
