// Messages between the overlay (in the page) and the service worker.

import type { Stroke } from "../../src/core/drawing.ts";
import type { Lang } from "../../src/core/i18n.ts";
import type { Agent, PublicListener, SendTarget, WakeUp } from "../../src/core/protocol.ts";
import type { SetupState } from "../../src/core/setup.ts";
import type { TicketView } from "../../src/core/ticket.ts";
import type { PageEvent, ShownEvent } from "../../src/core/page-events.ts";
import type { RecordedStep, Step } from "../../src/core/steps.ts";
import type { Annotation, AnnotationId, Mark, Priority, Rect, Resolution, Turn, Viewport, ViewportRect } from "../../src/core/model.ts";
import type { MaskReason } from "../../src/core/secrets.ts";

/** A part of the window to cover in the capture, in CSS px. */
export interface MaskBox { rect: Rect; reason: MaskReason }

/**
 * What the page shows of a note. pending: not written by the host yet.
 * copied: the person copied it to paste it elsewhere (kept in this browser).
 * undoable: the person can ask Claude to undo its fix (canUndo).
 */
export interface NoteView {
  annotation: Annotation;
  resolution: Resolution | null;
  /** The messages after the comment. Empty for a queued note: Claude has not answered it yet. */
  turns: Turn[];
  /** Older messages the local program could not send with the note. */
  omittedTurns: number;
  /** A message of the thread cannot be read: it may be the last one. */
  incompleteTurns?: true;
  pending: boolean;
  copied: boolean;
  undoable: boolean;
}

/** The options kept in the notes folder. null: no local program, or one too old to know this option. */
export interface HostOptions { wakeUp: WakeUp | null; desktopSend: boolean | null; alwaysListen: boolean | null }
export type HostOption = { name: "wakeUp"; value: WakeUp } | { name: "desktopSend" | "alwaysListen"; value: boolean };

export type OverlayRequest =
  /** Captures the tab, covers masks (masked: how many in the close-up), keeps the draft, returns the close-up's thumbnail. */
  | { type: "capture"; zone: ViewportRect; pageZone: Mark["rect"]; viewport: Viewport; masks: MaskBox[] }
  | {
      type: "save";
      draftId: string;
      url: string;
      title: string;
      mark: Mark;
      viewport: Viewport;
      comment: string;
      priority: Priority;
      /** Strokes drawn on the close-up, burned in by the service worker. */
      strokes: Stroke[];
      /** The page's errors and failed requests that the person leaves attached. */
      events: PageEvent[];
      /** The recorded steps that the person leaves in the list. */
      steps: Step[];
    }
  /** The steps recorded in this tab, so that they outlive the page. recording: false once stopped, until the next note. */
  | { type: "keepSteps"; steps: RecordedStep[]; recording: boolean }
  /** The recording ends: links the failed requests of the page to the steps, and gives them back. */
  /** until: when the person went on after the last step. */
  | { type: "stopSteps"; steps: RecordedStep[]; until?: number | undefined }
  /** The steps kept for this tab, and whether the recording goes on. */
  | { type: "steps" }
  | { type: "clearSteps" }
  /** The errors and failed requests kept in the page that asks. */
  | { type: "events"; excerpts?: boolean; /** With excerpts: the numbers of the events of the box whose response is asked. */ ids?: number[] }
  | { type: "edit"; id: AnnotationId; comment: string; priority: Priority }
  /** Removes these notes from this site: only the resolved ones, or all with includeOpen. */
  | { type: "clear"; ids: AnnotationId[]; includeOpen: boolean }
  /** The person resolves the note by hand, or reopens it. */
  | { type: "resolve"; id: AnnotationId; reply: string }
  | { type: "reopen"; id: AnnotationId }
  /**
   * The person answers Claude under a resolved note, which is open again. turnId: the same for a second try with
   * the same text, which is then written once. draftId: the new screenshot, or null without one.
   */
  | { type: "reply"; id: AnnotationId; turnId: string; draftId: string | null; resolvedAt: string; text: string }
  /** The repository or the team that receives this site's tickets. */
  | { type: "tracker" }
  /**
   * Opens a ticket filled with this open note in a new tab, and keeps tracker for the site.
   * comment: the one the person has read; changed since, nothing opens. image: the close-up is in the clipboard.
   * The page never sends an address: the worker builds it.
   */
  | { type: "openIssue"; id: AnnotationId; tracker: string; comment: string; image: boolean }
  /** Opens the export page in a new tab. */
  | { type: "openExport" }
  /** Opens the "Setup" page in a new tab. */
  | { type: "openSetup" }
  /** The state of the installation, for the "Setup" page only. full: the doctor steps too. */
  | { type: "setup"; full: boolean }
  /** The link from `markspot link`, pasted in the "Setup" page: notes go to that computer. */
  | { type: "connectRemote"; link: string }
  | { type: "disconnectRemote" }
  /** The local program's options, for the "Options" page only; setOption changes one, then answers the same. */
  | { type: "options" }
  | { type: "setOption"; option: HostOption }
  /** "Send to Claude": these open notes of this site, to the project chosen for it. */
  | { type: "send"; ids: AnnotationId[] }
  /** The sessions that listen to this page, and the project chosen for this site. */
  | { type: "targets" }
  /** The project that receives this site's sends (null: no saved choice any more). */
  | { type: "setTarget"; target: SendTarget | null }
  /** These notes have just been copied to the clipboard. turn: the last message copied, "" for a note without a thread. */
  | { type: "copied"; notes: { id: AnnotationId; turn: string }[] }
  /** A note resolved by Claude has just been opened: should the review link show? True only once. */
  | { type: "rate" }
  | { type: "discard"; draftId: string }
  /** These notes with their whole thread, for a copy: a long one does not reach the page in one piece. */
  | { type: "wholeNotes"; ids: AnnotationId[] }
  /** The notes with a thread, whatever their site, for the "Export" page only. */
  | { type: "exportThreads" }
  /** All the notes of the site of the page that asks. */
  | { type: "list" }
  /** original: only the close-up that Markspot covered when the note was written, or null. */
  | { type: "thumbnail"; id: AnnotationId; original?: true }
  /** Among these resolved notes, the ones whose element has no capture after the fix. */
  | { type: "needAfter"; ids: AnnotationId[] }
  /** One capture of the tab, masks covered, cropped to each zone. Nothing is kept: saveAfter does it once the masks are checked. */
  | { type: "captureZones"; zones: ViewportRect[]; viewport: Viewport; masks: MaskBox[] }
  | { type: "saveAfter"; id: AnnotationId; resolvedAt: string; png: string }
  /** The person asks Claude, in the session that fixed the note, to undo the fix shown in the card (resolvedAt). */
  | { type: "undo"; id: AnnotationId; resolvedAt: string }
  /** The ticket linked to this note. Only the local program talks to GitHub or Linear. */
  | { type: "ticket"; id: AnnotationId }
  /** The address of an issue the person pasted, or null to unlink. */
  | { type: "linkTicket"; id: AnnotationId; address: string | null }
  /** Turns the sync of this site's notes with their tickets on or off, on the computer of the local program. */
  | { type: "setTicketSync"; id: AnnotationId; on: boolean }
  | { type: "status" };

export type OverlayReply =
  | { ok: true; type: "captured"; draftId: string; png: string; masked: number }
  | { ok: true; type: "saved"; note: NoteView }
  /** fromLoad: kept since the page started to load, not only since Alt+C. */
  | { ok: true; type: "events"; events: ShownEvent[]; fromLoad: boolean }
  | { ok: true; type: "steps"; steps: RecordedStep[]; recording: boolean }
  | { ok: true; type: "edited"; note: NoteView }
  /** error: only some were cleared (ids says which). */
  | { ok: true; type: "cleared"; ids: AnnotationId[]; error?: string }
  | { ok: true; type: "state"; note: NoteView }
  | { ok: true; type: "sent"; count: number; to: string; host?: string; agent?: Agent; listening: number }
  /** Several projects listen and none is chosen for this site. */
  | { ok: true; type: "choose"; listeners: PublicListener[] }
  /** codex: Markspot is installed for Codex on this computer, or a Codex session listens. */
  | { ok: true; type: "targets"; listeners: PublicListener[]; chosen: SendTarget | null; codex: boolean }
  | { ok: true; type: "notes"; notes: NoteView[] }
  /** after: the same element once the note was resolved and the page reloaded. */
  | { ok: true; type: "thumbnail"; png: string | null; after: string | null }
  | { ok: true; type: "needAfter"; ids: AnnotationId[] }
  | { ok: true; type: "zones"; pngs: string[] }
  /** The request is note seq. error: it is written, but the session did not get it. */
  | { ok: true; type: "undo"; seq: number; to: string; listening: number; error?: string }
  | { ok: true; type: "rate"; show: boolean }
  /** null: no local program, or one too old to know tickets. */
  | { ok: true; type: "ticket"; ticket: TicketView | null }
  /** As parseTracker reads it; null: none is chosen for this site. */
  | { ok: true; type: "tracker"; tracker: string | null }
  /** The comment changed since the person read it: the ticket is not opened. */
  | { ok: true; type: "changed"; note: NoteView }
  /**
   * missing: the browser does not find the local program (not installed on this computer).
   * lang: the interface language, chosen in the icon's menu.
   */
  | { ok: true; type: "status"; native: boolean; connected: boolean; missing: boolean; lang: Lang }
  | { ok: true; type: "setup"; state: SetupState }
  | { ok: true; type: "options"; options: HostOptions }
  | { ok: true; type: "done" }
  | { ok: false; error: string };

/** Pushed by the service worker on the "overlay" port opened by the page. */
export type OverlayPush =
  | { type: "note"; note: NoteView }
  | { type: "removed"; id: AnnotationId }
  /** The whole list of notes was read again: the page asks for its own. */
  | { type: "refresh" }
  /** A message for the person, shown in the notes menu. */
  | { type: "notice"; text: string }
  /** The interface language has changed: sent to all overlays, on all pages. */
  | { type: "lang"; lang: Lang };

/** From the service worker to the "Setup" page: the keyboard shortcut has just arrived. */
export interface ShortcutPush {
  type: "shortcut";
}

export const OVERLAY_PORT = "markspot-overlay";

/** Port opened by the comment field's iframe to the overlay: this prefix, then the token. */
export const COMPOSE_PORT = "markspot-compose:";

/** From the overlay to the iframe. */
export type ComposeOrder =
  | { type: "init"; value: string; label: string; placeholder: string; enterSubmits: boolean; lang: Lang }
  | { type: "focus" };

/** From the iframe to the overlay. */
export type ComposeEvent =
  | { type: "ready" }
  | { type: "input"; value: string }
  | { type: "height"; height: number }
  | { type: "submit" }
  | { type: "escape" };

export async function ask(request: OverlayRequest): Promise<OverlayReply> {
  try {
    return (await chrome.runtime.sendMessage(request)) as OverlayReply;
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
