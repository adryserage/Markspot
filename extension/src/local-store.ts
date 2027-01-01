// The extension's send queue, in chrome.storage.local. A note waits there until the native
// host writes it to files (the host then becomes its only owner). Without a host
// (trial version, host not installed yet), notes stay there and can be exported.
//
// Keys: ann:<id> -> Annotation; png:<id>:<kind> -> PNG in base64;
//       res:<id> -> Resolution, when the person resolves a note still queued;
//       copied -> notes copied to be pasted elsewhere, with their last message then: <id> or <id>:<turn id>;
//       after:<id>:<resolvedAt> -> PNG of the element after the fix, taken once the page is reloaded;
//       draft:<id> -> screenshots waiting for the comment (the worker can stop in the meantime).

import {
  CAPTURE_KINDS,
  priorityField,
  type Annotation,
  type AnnotationId,
  type CaptureKind,
  type IsoTime,
  type Priority,
  type Resolution,
  type NewAnnotation,
} from "../../src/core/model.ts";
import { decodeTime } from "ulid";
import { t } from "../../src/core/i18n.ts";
import { buildExport, type ExportFile } from "../../src/core/export.ts";
import type { CaptureResult } from "./capture.ts";
import type { NoteView } from "./messages.ts";

const ANN = "ann:";
const RES = "res:";
const DRAFT = "draft:";
const AFTER = "after:";
const pngKey = (id: string, kind: CaptureKind) => `png:${id}:${kind}`;

export async function allAnnotations(): Promise<Annotation[]> {
  const keys = (await chrome.storage.local.getKeys()).filter((k) => k.startsWith(ANN));
  if (keys.length === 0) return [];
  const items = await chrome.storage.local.get(keys);
  return Object.values(items as Record<string, Annotation>).sort((a, b) => a.seq - b.seq);
}

export async function putDraft(id: string, capture: CaptureResult): Promise<void> {
  await chrome.storage.local.set({ [DRAFT + id]: capture });
}

/** The screenshots of a draft, or null once it is gone. */
export async function readDraft(id: string): Promise<CaptureResult | null> {
  return ((await chrome.storage.local.get(DRAFT + id))[DRAFT + id] as CaptureResult | undefined) ?? null;
}

export async function discardDraft(id: string): Promise<void> {
  await chrome.storage.local.remove(DRAFT + id);
}

const DRAFT_MAX_AGE_MS = 60 * 60 * 1000;

/** A tab closed while a note is being written leaves its draft: we remove it after an hour. */
export async function purgeOldDrafts(now: number): Promise<void> {
  const stale = (await chrome.storage.local.getKeys()).filter((key) => {
    if (!key.startsWith(DRAFT)) return false;
    try {
      return now - decodeTime(key.slice(DRAFT.length)) > DRAFT_MAX_AGE_MS;
    } catch {
      return true;
    }
  });
  if (stale.length > 0) await chrome.storage.local.remove(stale);
}

/** Idempotent on the draft's id, which becomes the annotation's id. */
export async function createFromDraft(
  draftId: string,
  build: (capture: CaptureResult, seq: number) => NewAnnotation,
  /** Edit of the close-up (drawing burned in), done here so that a replayed save does not do it again. */
  retouchZone?: (png: string) => Promise<string>,
): Promise<Annotation> {
  const existing = (await chrome.storage.local.get(ANN + draftId))[ANN + draftId] as Annotation | undefined;
  if (existing) return existing;
  const capture = await readDraft(draftId);
  if (!capture) throw new Error(t("worker.draftExpired"));
  const seq = 1 + Math.max(0, ...(await allAnnotations()).map((a) => a.seq));
  if (retouchZone) capture.png.zone = await retouchZone(capture.png.zone);
  const annotation: Annotation = { ...build(capture, seq), schemaVersion: 1, seq };
  const items: Record<string, unknown> = { [ANN + annotation.id]: annotation };
  for (const kind of CAPTURE_KINDS) items[pngKey(annotation.id, kind)] = capture.png[kind];
  await chrome.storage.local.set(items);
  await discardDraft(draftId);
  return annotation;
}

/**
 * The queued notes with their screenshots, without the drafts, and the notes with a thread, which the local program
 * holds (their screenshots stay in its folder). A note in both, on its way out of the queue, is there once.
 */
export async function exportAll(now: Date, withThread: NoteView[]): Promise<ExportFile> {
  const threads = new Map(withThread.map((note) => [note.annotation.id, note]));
  const annotations = [...(await allAnnotations()).filter((a) => !threads.has(a.id)), ...withThread.map((note) => note.annotation)];
  const keys = annotations.flatMap((a) => CAPTURE_KINDS.map((kind) => pngKey(a.id, kind)));
  const pngs = keys.length > 0 ? ((await chrome.storage.local.get(keys)) as Record<string, string>) : {};
  const resolutions = await queuedResolutions();
  return buildExport(annotations, (a, kind) => pngs[pngKey(a.id, kind)] ?? null, now, (a) => (threads.get(a.id) ?? { resolution: resolutions.get(a.id) }).resolution ?? null, (a) => threads.get(a.id));
}

/** The two images of a queued note, or null if one is missing. */
export async function outboxPngs(id: AnnotationId): Promise<Record<CaptureKind, string> | null> {
  const keys = CAPTURE_KINDS.map((kind) => pngKey(id, kind));
  const items = (await chrome.storage.local.get(keys)) as Record<string, string | undefined>;
  const zone = items[pngKey(id, "zone")];
  const context = items[pngKey(id, "context")];
  return zone && context ? { zone, context } : null;
}

/** Resolutions of the queued notes, by id. */
export async function queuedResolutions(): Promise<Map<AnnotationId, Resolution>> {
  const keys = (await chrome.storage.local.getKeys()).filter((k) => k.startsWith(RES));
  const items = keys.length > 0 ? ((await chrome.storage.local.get(keys)) as Record<string, Resolution>) : {};
  return new Map(Object.values(items).map((r) => [r.annotationId, r]));
}

/** The person resolves (resolution) or reopens (null) a note still queued. false if it is no longer there. */
export async function setQueuedResolution(id: AnnotationId, resolution: Resolution | null): Promise<boolean> {
  if (!(await chrome.storage.local.get(ANN + id))[ANN + id]) return false;
  if (resolution) await chrome.storage.local.set({ [RES + id]: resolution });
  else await chrome.storage.local.remove(RES + id);
  return true;
}

/** Changes the comment and the priority of a note still queued. null if it is no longer there, "resolved" if it is resolved. */
export async function editQueued(id: AnnotationId, comment: string, priority: Priority): Promise<Annotation | "resolved" | null> {
  const key = ANN + id;
  const note = (await chrome.storage.local.get(key))[key] as Annotation | undefined;
  if (!note) return null;
  if ((await chrome.storage.local.get(RES + id))[RES + id]) return "resolved";
  const { priority: _before, ...rest } = note;
  const next: Annotation = { ...rest, comment, ...priorityField(priority), revision: (note.revision ?? 0) + 1, updatedAt: new Date().toISOString() as IsoTime };
  await chrome.storage.local.set({ [key]: next });
  return next;
}

const COPIED = "copied";

/** The notes copied to the clipboard, queued or already with the host, and the id of the last message copied ("": no thread). */
export async function copiedNotes(): Promise<Map<string, string>> {
  const saved: unknown = (await chrome.storage.local.get(COPIED))[COPIED];
  return new Map((Array.isArray(saved) ? saved : []).filter((entry) => typeof entry === "string").map((entry: string) => {
    const [id = "", turn = ""] = entry.split(":");
    return [id, turn];
  }));
}

/** The oldest ones leave the list: it does not grow forever. */
export async function setCopied(copied: Map<string, string>): Promise<void> {
  await chrome.storage.local.set({ [COPIED]: [...copied].slice(-2000).map(([id, turn]) => (turn ? `${id}:${turn}` : id)) });
}

/** Removes a note from the queue once the host has written it. */
export async function removeFromOutbox(id: AnnotationId): Promise<void> {
  await chrome.storage.local.remove([ANN + id, RES + id, ...CAPTURE_KINDS.map((kind) => pngKey(id, kind))]);
}

export async function capturePng(id: AnnotationId, kind: CaptureKind): Promise<string | null> {
  const key = pngKey(id, kind);
  return ((await chrome.storage.local.get(key))[key] as string | undefined) ?? null;
}

/** The resolution is in the key: a note reopened, then fixed again, needs a new capture. */
const afterKey = (id: string, resolvedAt: string) => `${AFTER}${id}:${resolvedAt}`;

export async function setAfter(id: AnnotationId, resolvedAt: string, png: string): Promise<void> {
  await chrome.storage.local.set({ [afterKey(id, resolvedAt)]: png });
}

export async function afterPng(id: AnnotationId, resolvedAt: string): Promise<string | null> {
  const key = afterKey(id, resolvedAt);
  return ((await chrome.storage.local.get(key))[key] as string | undefined) ?? null;
}

/** Of these resolutions, the ones without a capture after the fix. */
export async function withoutAfter<T extends Pick<Resolution, "annotationId" | "resolvedAt">>(resolutions: T[]): Promise<T[]> {
  const keys = new Set(await chrome.storage.local.getKeys());
  return resolutions.filter((r) => !keys.has(afterKey(r.annotationId, r.resolvedAt)));
}

/** Removes the captures of these notes. */
export async function dropAfter(ids: string[]): Promise<void> {
  const gone = new Set(ids);
  await removeAfter((key) => gone.has(key.split(":")[1] ?? ""));
}

/** Removes the captures of every other resolution than these. */
export async function keepAfter(resolutions: Pick<Resolution, "annotationId" | "resolvedAt">[]): Promise<void> {
  const known = new Set(resolutions.map((r) => afterKey(r.annotationId, r.resolvedAt)));
  await removeAfter((key) => !known.has(key));
}

async function removeAfter(gone: (key: string) => boolean): Promise<void> {
  const keys = (await chrome.storage.local.getKeys()).filter((key) => key.startsWith(AFTER) && gone(key));
  if (keys.length > 0) await chrome.storage.local.remove(keys);
}
