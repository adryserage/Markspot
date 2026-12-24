// Service worker de l'extension.
// - Alt+C ou clic sur l'icône : injecte l'overlay dans l'onglet (activeTab), qui bascule le mode.
// - Une note enregistrée entre dans la file d'envoi (local-store), puis part à l'hôte natif
//   s'il répond. L'hôte devient alors son seul propriétaire, et la note quitte la file.
// - L'hôte pousse les changements (note réglée par Claude, retirée) : le worker les relaie
//   aux overlays ouverts sur la page concernée.

import { ulid } from "ulid";
import {
  LOCAL_SCOPE,
  LOCAL_USER,
  pageKeyOf,
  redactUrl,
  sameSite,
  type Annotation,
  type AnnotationId,
  type IsoTime,
  type Resolution,
  type Thread,
} from "../../src/core/model.ts";
import { maskSecrets } from "../../src/core/secrets.ts";
import { sanitizeStrokes } from "../../src/core/drawing.ts";
import { currentLang, parseLangChoice, setLang, t, type Key, type LangChoice } from "../../src/core/i18n.ts";
import type { SendTarget, WakeUp } from "../../src/core/protocol.ts";
import type { SetupState } from "../../src/core/setup.ts";
import { burnStrokes, captureTab } from "./capture.ts";
import { LANG_KEY, langOf, readLangChoice } from "./lang.ts";
import { sourceHintFor } from "./source-hint.ts";
import { createHostLink, nativePort } from "./link.ts";
import { forgetRemote, redeemLink, remotePort, savedRemote } from "./remote.ts";
import { parseLink } from "../../src/core/remote-link.ts";
import {
  allAnnotations,
  capturePng,
  createFromDraft,
  discardDraft,
  copiedNotes,
  editQueued,
  exportAll,
  queuedResolutions,
  setCopied,
  setQueuedResolution,
  outboxPngs,
  purgeOldDrafts,
  putDraft,
  removeFromOutbox,
} from "./local-store.ts";
import { OVERLAY_PORT, type NoteView, type OverlayPush, type OverlayReply, type OverlayRequest, type ShortcutPush } from "./messages.ts";
import { createSyncGate } from "./sync-gate.ts";

declare const __MARKSPOT_NATIVE__: boolean;

// --------------------------------------------------------------- host link

const localPort = __MARKSPOT_NATIVE__ ? nativePort : null;
/** L'adresse de l'autre ordinateur, ou null : les notes vont au programme de ce poste. */
let remote: string | null = null;
const host = createHostLink(
  savedRemote().then(
    (url) => ((remote = url) ? remotePort(url as string) : localPort),
    () => localPort,
  ),
);
/** Notes écrites par l'hôte, tenues à jour par sync et par ses poussées. */
const threads = new Map<AnnotationId, Thread>();
const overlays = new Set<chrome.runtime.Port>();
/** Une réponse qui lit threads attend le sync qui suit chaque connexion (voir sync-gate.ts). */
const threadsSync = createSyncGate(3000);

/** Aux overlays du même site : chacun range la note dans « Cette page » ou « Tout le site ». */
function broadcast(push: OverlayPush, url: string): void {
  for (const port of overlays) {
    const portUrl = port.sender?.url;
    if (!portUrl || !sameSite(portUrl, url)) continue;
    // Un message ouvre le menu : seulement sur la page de la note.
    if (push.type === "notice" && pageKeyOf(portUrl) !== pageKeyOf(url)) continue;
    port.postMessage(push);
  }
}

/** À tous les overlays ouverts, quelle que soit leur page. */
function broadcastAll(push: OverlayPush): void {
  for (const port of overlays) port.postMessage(push);
}

/** Le lien d'avis se montre une fois, à partir de cette note réglée par Claude. Lu au démarrage (voir ready). */
const RATE_AFTER = 3;
const RATE_KEY = "rateShown";
let rateShown = true;

/** Les notes copiées pour être collées ailleurs. Lues au démarrage (voir ready). */
let copied = new Set<string>();

/**
 * Une note non signée ne passe pas pour celle de la personne, ni dans la page ni une fois copiée.
 * Un programme local d'avant la 0.6.0 ne dit rien : la note garde alors son auteur.
 */
function hostView(thread: Thread): NoteView {
  const annotation: Annotation =
    thread.verified === false
      ? { ...thread.annotation, author: { kind: "agent", id: "unsigned", name: t("overlay.unsigned") } }
      : thread.annotation;
  return { annotation, resolution: thread.resolution, pending: false, copied: copied.has(thread.annotation.id) };
}

function outboxView(annotation: Annotation, resolution: Resolution | null): NoteView {
  return { annotation, resolution, pending: true, copied: copied.has(annotation.id) };
}

async function markCopied(ids: AnnotationId[], on: boolean): Promise<void> {
  const changed = ids.filter((id) => copied.has(id) !== on);
  if (changed.length === 0) return;
  for (const id of changed) on ? copied.add(id) : copied.delete(id);
  await setCopied([...copied]);
}

host.onPush((push) => {
  if (push.type === "thread") {
    threads.set(push.thread.annotation.id, push.thread);
    broadcast({ type: "note", note: hostView(push.thread) }, push.thread.annotation.page.url);
  } else {
    const known = threads.get(push.id);
    threads.delete(push.id);
    if (known) broadcast({ type: "removed", id: push.id }, known.annotation.page.url);
  }
});

let flushing: Promise<void> = Promise.resolve();
/** Change avec l'ordinateur relié : un envoi commencé avant s'arrête, la note reste en file pour le nouveau. */
let hostTurn = 0;
/** Deux captures par un tunnel lent : bien plus que le délai habituel. */
const CREATE_TIMEOUT_MS = 120_000;

/**
 * Passe après l'envoi de la file en cours. Toute écriture dans la file (modifier, régler,
 * rouvrir une note en file) y passe : sinon l'envoi lirait la note avant le changement et le
 * perdrait en la retirant de la file.
 */
function afterFlush<T>(fn: () => Promise<T>): Promise<T> {
  const run = flushing.then(fn);
  flushing = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Envoie la file à l'hôte, dans l'ordre. create est idempotent : une coupure ne double rien. */
function flushOutbox(): Promise<void> {
  // Par afterFlush : une erreur pendant l'envoi ne bloque pas les opérations suivantes.
  return afterFlush(async () => {
    if (!host.connected) return;
    const turn = hostTurn;
    for (const note of await allAnnotations()) {
      const pngs = await outboxPngs(note.id);
      if (!pngs) continue;
      const { schemaVersion: _version, seq: _seq, ...annotation } = note;
      const reply = await host.request({ type: "create", annotation, pngs }, CREATE_TIMEOUT_MS).catch(() => null);
      if (reply?.type !== "created" || turn !== hostTurn) return; // hôte parti ou note refusée : on réessaiera
      let thread = reply.thread;
      // Réglée à la main pendant qu'elle était en file : la résolution part aussi.
      const queuedResolution = (await queuedResolutions()).get(note.id);
      if (turn !== hostTurn) return;
      if (queuedResolution && !thread.resolution) {
        const resolved = await host.request({ type: "resolve", id: note.id, reply: queuedResolution.reply }).catch(() => null);
        if (resolved === null || turn !== hostTurn) return; // hôte parti : la note reste en file avec sa résolution
        if (resolved.type === "resolved") thread = resolved.thread;
        else {
          // Hôte plus ancien qui refuse : la note part ouverte, et on le dit au lieu de se taire.
          await ready;
          broadcast({ type: "notice", text: t("worker.arrivedOpen", { seq: thread.annotation.seq }) }, thread.annotation.page.url);
        }
      }
      threads.set(thread.annotation.id, thread);
      await removeFromOutbox(note.id);
      broadcast({ type: "note", note: hostView(thread) }, thread.annotation.page.url);
    }
  });
}

host.onConnected(async () => {
  threadsSync.expect();
  threads.clear();
  await host.request({ type: "sync" }).catch(() => null);
  threadsSync.done();
  await flushOutbox();
  await loadHostMenus();
});
host.onDisconnected(() => void showHostMenus(null, null));

/** Change d'ordinateur : les notes de l'ancien quittent les pages, le sync du nouveau amène les siennes. */
async function changeHost(url: string | null): Promise<void> {
  remote = url;
  hostTurn++;
  for (const [id, thread] of threads) broadcast({ type: "removed", id }, thread.annotation.page.url);
  threads.clear();
  threadsSync.expect();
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
 * Retire ces notes, seulement si elles sont de ce site. Passe après l'envoi de la file en
 * cours : sinon une note en route serait recréée par l'hôte juste après son retrait.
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
      // Les notes déjà retirées de la file le restent : on dit lesquelles, avec l'erreur.
      if (reply?.type !== "cleared") return { ids: removed, error: t("worker.noAnswer") };
      for (const id of reply.ids) {
        const known = threads.get(id);
        threads.delete(id);
        removed.push(id);
        if (known) broadcast({ type: "removed", id }, known.annotation.page.url);
      }
    }
    await markCopied(removed, false);
    return { ids: removed };
  });
}

/** Vue d'une note encore en file, avec sa résolution locale. Diffusée aux onglets de sa page. */
async function queuedView(id: AnnotationId): Promise<NoteView> {
  const annotation = (await allAnnotations()).find((a) => a.id === id);
  if (!annotation) throw new Error(t("worker.noteNotFound"));
  const note = outboxView(annotation, (await queuedResolutions()).get(id) ?? null);
  broadcast({ type: "note", note }, annotation.page.url);
  return note;
}

async function notesForSite(url: string): Promise<NoteView[]> {
  const fromHost = [...threads.values()].filter((t) => sameSite(t.annotation.page.url, url)).map(hostView);
  const resolutions = await queuedResolutions();
  const queued = (await allAnnotations())
    .filter((a) => sameSite(a.page.url, url) && !threads.has(a.id))
    .map((annotation) => outboxView(annotation, resolutions.get(annotation.id) ?? null));
  return [...fromHost, ...queued].sort((a, b) => a.annotation.seq - b.annotation.seq);
}

// ----------------------------------------------------- Envoyer à Claude

/** Le projet qui reçoit les envois d'un site, gardé par origine (jamais une valeur venue de la page). */
const targetKey = (url: string) => `target:${new URL(url).origin}`;

/** Le choix gardé : { name, host }, ou une simple chaîne (nom seul) avant le choix par poste. */
async function chosenTarget(url: string): Promise<SendTarget | null> {
  const key = targetKey(url);
  const saved: unknown = (await chrome.storage.local.get(key))[key];
  if (typeof saved === "string" && saved) return { name: saved.slice(0, 80) };
  if (!saved || typeof saved !== "object") return null;
  const { name, host, dir } = saved as { name?: unknown; host?: unknown; dir?: unknown };
  if (typeof name !== "string" || !name) return null;
  return {
    name: name.slice(0, 80),
    ...(typeof host === "string" && host ? { host: host.slice(0, 80) } : {}),
    ...(typeof dir === "string" && dir ? { dir } : {}),
  };
}

async function saveTarget(url: string, target: SendTarget | null): Promise<void> {
  if (target?.name) {
    const value = {
      name: target.name.slice(0, 80),
      ...(target.host ? { host: target.host.slice(0, 80) } : {}),
      ...(target.dir ? { dir: target.dir } : {}),
    };
    await chrome.storage.local.set({ [targetKey(url)]: value });
  } else await chrome.storage.local.remove(targetKey(url));
}

// ------------------------------------------------------------------ overlay

const SETUP_URL = chrome.runtime.getURL("dist/setup.html");

async function injectOverlay(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id === undefined) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["dist/overlay.js"] });
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  } catch {
    await ready;
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    await chrome.action.setTitle({ tabId: tab.id, title: t("worker.cannotAnnotate") });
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
  port.onDisconnect.addListener(() => overlays.delete(port));
});

/**
 * L'adresse et l'id viennent de la page : un onglet n'agit que sur les notes de son site. Par
 * origine et non par chemin : une application d'une seule page change d'adresse sans se recharger.
 */
function fromSite(sender: chrome.runtime.MessageSender, url: string | undefined): boolean {
  return sameSite(sender.url, url);
}

/** Windows lance PowerShell deux fois pour un contrôle complet : bien plus que le délai habituel. */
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

/** La page d'une note. La file d'abord : une note qui la quitte est déjà dans threads. */
async function pageOf(id: AnnotationId): Promise<string | undefined> {
  const find = async () => ((await allAnnotations()).find((a) => a.id === id) ?? threads.get(id)?.annotation)?.page.url;
  const known = await find();
  if (known) return known;
  // Inconnue : le sync du réveil a pu dépasser son délai (partage lent). On relit une fois.
  await host.request({ type: "sync" }).catch(() => null);
  return find();
}

async function answer(request: OverlayRequest, sender: chrome.runtime.MessageSender): Promise<OverlayReply> {
  await ready; // la langue est lue avant le premier texte rendu à la page
  if (request.type === "setup" || request.type === "connectRemote" || request.type === "disconnectRemote") {
    // Réservé à la page de l'extension : une page web n'a ni à connaître l'état du poste, ni à choisir où vont les notes.
    if (!sender.url?.startsWith(SETUP_URL)) return { ok: false, error: t("worker.unknownPage") };
    if (request.type === "connectRemote") return connectRemote(request.link);
    if (request.type === "disconnectRemote") {
      await forgetRemote();
      await changeHost(null);
      return { ok: true, type: "done" };
    }
    return { ok: true, type: "setup", state: await setupState(request.full) };
  }
  if (request.type !== "capture") await threadsSync.ready();
  if ("url" in request && !fromSite(sender, request.url)) return { ok: false, error: t("worker.unknownPage") };
  if ("id" in request && !fromSite(sender, await pageOf(request.id))) return { ok: false, error: t("worker.noteNotFound") };
  switch (request.type) {
    case "capture": {
      const windowId = sender.tab?.windowId;
      // La capture prend l'onglet visible : un onglet passé derrière aurait l'image d'un autre site.
      if (windowId === undefined || !sender.tab?.active) return { ok: false, error: t("worker.noTab") };
      const capture = await captureTab(windowId, request.zone, request.pageZone, request.viewport, request.masks);
      const draftId = ulid();
      await putDraft(draftId, capture);
      return { ok: true, type: "captured", draftId, png: capture.png.zone, masked: capture.meta.zone.redactions?.length ?? 0 };
    }
    case "save": {
      const strokes = sanitizeStrokes(request.strokes);
      const sourceHint = await sourceHintFor(sender.tab?.id, request.mark.anchor.selector);
      const mark = sourceHint ? { ...request.mark, anchor: { ...request.mark.anchor, sourceHint } } : request.mark;
      const annotation = await createFromDraft(request.draftId, (capture) => ({
        id: request.draftId as AnnotationId,
        scope: LOCAL_SCOPE,
        createdAt: new Date().toISOString() as IsoTime,
        author: LOCAL_USER,
        source: { kind: "extension", trust: "owner" },
        page: { url: redactUrl(request.url), title: maskSecrets(request.title).slice(0, 300) },
        mark: strokes.length > 0 ? { ...mark, drawing: strokes } : mark,
        viewport: request.viewport,
        comment: request.comment.slice(0, 4000),
        captures: capture.meta,
      }), strokes.length > 0 ? (png) => burnStrokes(png, strokes) : undefined);
      await flushOutbox();
      const written = threads.get(annotation.id);
      const note: NoteView = written ? hostView(written) : outboxView(annotation, null);
      return { ok: true, type: "saved", note };
    }
    case "edit": {
      const wasCopied = copied.has(request.id);
      const queued = await afterFlush(() => editQueued(request.id, request.comment.slice(0, 4000)));
      if (queued === "resolved") return { ok: false, error: t("worker.reopenFirst") };
      // Le texte copié n'est plus celui de la note : elle redevient à traiter.
      if (queued) {
        if (wasCopied) await markCopied([request.id], false);
        const note = outboxView(queued, null);
        broadcast({ type: "note", note }, queued.page.url);
        return { ok: true, type: "edited", note };
      }
      const reply = await host.request({ type: "edit", id: request.id, comment: request.comment.slice(0, 4000) });
      if (reply.type !== "edited") {
        return { ok: false, error: t(reply.type === "rejected" && reply.reason === "note already resolved" ? "worker.alreadyResolved" : "worker.refused") };
      }
      if (wasCopied) await markCopied([request.id], false);
      threads.set(reply.thread.annotation.id, reply.thread);
      broadcast({ type: "note", note: hostView(reply.thread) }, reply.thread.annotation.page.url);
      return { ok: true, type: "edited", note: hostView(reply.thread) };
    }
    case "clear": {
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      const result = await clearOnSite(sender.url, request.ids, request.includeOpen);
      return { ok: true, type: "cleared", ...result };
    }
    case "resolve": {
      // Écrite dans la langue choisie au moment où la note est réglée.
      const reply = request.reply.trim().slice(0, 4000) || t("worker.resolvedByHand");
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
      if (answer.type !== "resolved") return { ok: false, error: t("worker.noteNotFound") };
      threads.set(answer.thread.annotation.id, answer.thread);
      broadcast({ type: "note", note: hostView(answer.thread) }, answer.thread.annotation.page.url);
      return { ok: true, type: "state", note: hostView(answer.thread) };
    }
    case "reopen": {
      await markCopied([request.id], false); // rouverte : la correction est à refaire, donc à recopier
      if (await afterFlush(() => setQueuedResolution(request.id, null))) {
        return { ok: true, type: "state", note: await queuedView(request.id) };
      }
      const known = threads.get(request.id);
      if (!known?.resolution) return { ok: false, error: t("worker.alreadyOpen") };
      const answer = await host.request({ type: "reopen", id: request.id, resolvedAt: known.resolution.resolvedAt });
      if (answer.type !== "reopened") {
        return { ok: false, error: t(answer.type === "rejected" && answer.reason === "resolution changed" ? "worker.claudeReplied" : "worker.noteNotFound") };
      }
      threads.set(answer.thread.annotation.id, answer.thread);
      broadcast({ type: "note", note: hostView(answer.thread) }, answer.thread.annotation.page.url);
      return { ok: true, type: "state", note: hostView(answer.thread) };
    }
    case "send": {
      if (!__MARKSPOT_NATIVE__) return { ok: false, error: t("worker.trialNoHost") };
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      await flushOutbox(); // les notes encore en file partent d'abord au programme local
      const ids = request.ids.filter((id) => {
        const thread = threads.get(id);
        return thread && !thread.resolution && fromSite(sender, thread.annotation.page.url);
      }).slice(0, 500); // au-delà, asDispatch refuse tout l'envoi
      if (ids.length === 0) return { ok: false, error: t("worker.noOpenNote") };
      const to = await chosenTarget(sender.url);
      const reply = await host.request({
        type: "send",
        ids,
        url: sender.url,
        ...(to ? { to: to.name, ...(to.host ? { host: to.host } : {}), ...(to.dir ? { dir: to.dir } : {}) } : {}),
      });
      if (reply.type === "choose") return { ok: true, type: "choose", listeners: reply.listeners };
      if (reply.type === "rejected" && reply.reason === "nobody listens") {
        return { ok: false, error: t("worker.nobodyListens") };
      }
      if (reply.type === "rejected" && reply.reason === "no dispatch key") {
        return { ok: false, error: t("worker.noDispatchKey") };
      }
      if (reply.type === "rejected" && reply.reason === "session acts without asking") {
        return { ok: false, error: t("worker.unsafeSession") };
      }
      if (reply.type !== "sent") return { ok: false, error: t("worker.refusedUpdate") };
      await saveTarget(sender.url, {
        name: reply.to,
        ...(reply.host ? { host: reply.host } : {}),
        ...(reply.dir ? { dir: reply.dir } : {}),
      });
      return { ok: true, type: "sent", count: ids.length, to: reply.to, ...(reply.host ? { host: reply.host } : {}), listening: reply.listening };
    }
    case "targets": {
      if (!__MARKSPOT_NATIVE__ || !sender.url) return { ok: true, type: "targets", listeners: [], chosen: null };
      const reply = await host.request({ type: "listeners", url: sender.url }).catch(() => null);
      const listeners = reply?.type === "listeners" ? reply.listeners : [];
      return { ok: true, type: "targets", listeners, chosen: await chosenTarget(sender.url) };
    }
    case "setTarget":
      if (!sender.url) return { ok: false, error: t("worker.unknownPage") };
      await saveTarget(sender.url, request.target);
      return { ok: true, type: "done" };
    case "openExport":
      await openExportPage(sender.tab);
      return { ok: true, type: "done" };
    case "copied": {
      const ids: AnnotationId[] = [];
      for (const id of request.ids) if (fromSite(sender, await pageOf(id))) ids.push(id);
      await markCopied(ids, true);
      const site = await notesForSite(sender.url!);
      for (const note of site) if (ids.includes(note.annotation.id)) broadcast({ type: "note", note }, note.annotation.page.url);
      return { ok: true, type: "notes", notes: site };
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
      if (queued) return { ok: true, type: "thumbnail", png: queued };
      const reply = await host.request({ type: "capture", id: request.id }).catch(() => null);
      return { ok: true, type: "thumbnail", png: reply?.type === "capture" ? reply.png : null };
    }
    case "rate": {
      const byClaude = [...threads.values()].filter((thread) => thread.resolution?.author.kind === "agent");
      if (rateShown || byClaude.length < RATE_AFTER) return { ok: true, type: "rate", show: false };
      rateShown = true; // avant l'écriture : deux fiches ouvertes ensemble n'en montrent qu'un
      await chrome.storage.local.set({ [RATE_KEY]: true });
      return { ok: true, type: "rate", show: true };
    }
    case "status":
      return {
        ok: true,
        type: "status",
        native: __MARKSPOT_NATIVE__,
        connected: host.connected,
        // Message de Chrome quand aucun programme local n'est déclaré : pas un simple réveil lent.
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
const LANG_MENU = "markspot-lang";
const LANG_ITEMS: ReadonlyArray<{ id: string; choice: LangChoice; title: Key }> = [
  { id: "markspot-lang-auto", choice: "auto", title: "worker.langAuto" },
  { id: "markspot-lang-en", choice: "en", title: "worker.langEn" },
  { id: "markspot-lang-fr", choice: "fr", title: "worker.langFr" },
];
const WAKE_MENU = "markspot-wake";
const WAKE_ITEMS: ReadonlyArray<{ id: string; choice: WakeUp; title: Key }> = [
  { id: "markspot-wake-ask", choice: "ask", title: "worker.wakeAsk" },
  { id: "markspot-wake-on", choice: "on", title: "worker.wakeOn" },
  { id: "markspot-wake-off", choice: "off", title: "worker.wakeOff" },
];
const DESKTOP_MENU = "markspot-desktop-send";

/** Le choix gardé dans le stockage (« auto » : la langue du navigateur). */
let langChoice: LangChoice = "auto";
/** Le réveil automatique lu par le programme local ; null : pas de programme local, pas de sous-menu. */
let wakeUp: WakeUp | null = null;
/** L'option « Claude Desktop peut envoyer des notes » lue par le programme local ; null : pas de case à cocher. */
let desktopSend: boolean | null = null;
let menus: Promise<void> = Promise.resolve();

/** Refait le menu de l'icône dans la langue courante. En file : deux reconstructions ne se croisent pas. */
function buildMenus(): Promise<void> {
  const create = (props: chrome.contextMenus.CreateProperties) =>
    new Promise<void>((resolve) => {
      chrome.contextMenus.create(props, () => {
        void chrome.runtime.lastError; // déjà là : rien à faire
        resolve();
      });
    });
  menus = menus
    .then(async () => {
      await chrome.contextMenus.removeAll();
      if (__MARKSPOT_NATIVE__) await create({ id: SETUP_MENU, title: t("worker.setupMenu"), contexts: ["action"] });
      await create({ id: EXPORT_MENU, title: t("worker.exportMenu"), contexts: ["action"] });
      await create({ id: LANG_MENU, title: t("worker.langMenu"), contexts: ["action"] });
      for (const item of LANG_ITEMS) {
        await create({ id: item.id, parentId: LANG_MENU, type: "radio", title: t(item.title), checked: item.choice === langChoice, contexts: ["action"] });
      }
      if (wakeUp !== null) {
        await create({ id: WAKE_MENU, title: t("worker.wakeMenu"), contexts: ["action"] });
        for (const item of WAKE_ITEMS) {
          await create({ id: item.id, parentId: WAKE_MENU, type: "radio", title: t(item.title), checked: item.choice === wakeUp, contexts: ["action"] });
        }
      }
      if (desktopSend !== null) {
        await create({ id: DESKTOP_MENU, type: "checkbox", title: t("worker.desktopSend"), checked: desktopSend, contexts: ["action"] });
      }
    })
    .catch(() => undefined);
  return menus;
}

/** Applique un choix de langue : textes du worker, menu et titre de l'icône, overlays ouverts. */
async function applyLangChoice(choice: LangChoice): Promise<void> {
  const lang = langOf(choice);
  const changed = lang !== currentLang();
  langChoice = choice;
  setLang(lang);
  if (changed) broadcastAll({ type: "lang", lang });
  await chrome.action.setTitle({ title: t("worker.actionTitle") }).catch(() => undefined);
  await buildMenus();
}

/** Montre les réglages du programme local avec ces valeurs cochées, ou les cache (null). */
async function showHostMenus(wake: WakeUp | null, desktop: boolean | null): Promise<void> {
  await ready;
  wakeUp = wake;
  desktopSend = desktop;
  await buildMenus();
}

async function loadHostMenus(): Promise<void> {
  // Un programme local plus ancien refuse la demande : pas de sous-menu, pas de case.
  const wake = await host.request({ type: "getWakeUp" }).catch(() => null);
  const desktop = await host.request({ type: "getDesktopSend" }).catch(() => null);
  await showHostMenus(wake?.type === "wakeUp" ? wake.wakeUp : null, desktop?.type === "desktopSend" ? desktop.on : null);
}

/** Chrome coche l'élément cliqué tout de suite : le menu est refait avec la valeur gardée, ou l'ancienne en cas d'échec. */
async function chooseWakeUp(choice: WakeUp): Promise<void> {
  const reply = await host.request({ type: "setWakeUp", wakeUp: choice }).catch(() => null);
  await showHostMenus(reply?.type === "wakeUp" ? reply.wakeUp : wakeUp, desktopSend);
}

async function chooseDesktopSend(on: boolean): Promise<void> {
  const reply = await host.request({ type: "setDesktopSend", on }).catch(() => null);
  await showHostMenus(wakeUp, reply?.type === "desktopSend" ? reply.on : desktopSend);
}

/** La langue et les notes copiées sont lues au démarrage du worker : answer() les attend avant de produire un texte. */
const ready: Promise<void> = Promise.all([
  readLangChoice().then(applyLangChoice).catch(() => undefined),
  copiedNotes().then((ids) => (copied = ids), () => undefined),
  chrome.storage.local.get(RATE_KEY).then((kept) => void (rateShown = kept[RATE_KEY] === true), () => undefined),
]).then(() => undefined);

// Changé ailleurs (un autre worker, un essai par CDP) : on suit le stockage.
chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[LANG_KEY];
  if (area !== "local" || !change) return;
  const choice = parseLangChoice(change.newValue);
  if (choice !== langChoice) void ready.then(() => applyLangChoice(choice));
});

async function openPage(url: string, nextTo?: chrome.tabs.Tab): Promise<void> {
  await chrome.tabs.create({ url, ...(nextTo?.index !== undefined ? { index: nextTo.index + 1 } : {}) });
}
const openExportPage = (nextTo?: chrome.tabs.Tab) => openPage(chrome.runtime.getURL("dist/export.html"), nextTo);
const openSetupPage = (nextTo?: chrome.tabs.Tab) => openPage(SETUP_URL, nextTo);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === EXPORT_MENU) return openExportPage(tab);
  if (info.menuItemId === SETUP_MENU) return openSetupPage(tab);
  const wake = WAKE_ITEMS.find((i) => i.id === info.menuItemId);
  if (wake) return chooseWakeUp(wake.choice);
  if (info.menuItemId === DESKTOP_MENU) return chooseDesktopSend(info.checked === true);
  const item = LANG_ITEMS.find((i) => i.id === info.menuItemId);
  if (!item) return;
  await ready;
  // Appliqué avant d'écrire : onChanged voit alors le même choix et ne refait rien.
  if (item.choice !== langChoice) await applyLangChoice(item.choice);
  await chrome.storage.local.set({ [LANG_KEY]: item.choice });
});

// ---------------------------------------------------- doctor and tests

/** Point d'accès pour `markspot doctor` et les tests, par CDP. */
const api = {
  ping: () => host.request({ type: "ping" }),
  status: () => ({ native: __MARKSPOT_NATIVE__, connected: host.connected, lastError: host.lastError }),
  exportAll: () => exportAll(new Date()),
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
  // À l'ajout seulement : jamais à une mise à jour de l'extension ou du navigateur.
  if (reason === "install" && __MARKSPOT_NATIVE__) void openSetupPage();
});
// Au réveil, les réponses attendent le sync de cette connexion ; sans hôte, rien à attendre.
if (__MARKSPOT_NATIVE__) threadsSync.expect();
host.connect();
void purgeOldDrafts(Date.now());
