// Messages between the extension and the native host.
// JSON frames preceded by their length on 4 little-endian bytes (Chrome's format).
// Chrome refuses a message over 1 MB from the host to the extension: threads go
// one by one, a longer one in parts, and a screenshot is sent back only if it fits within the limit.
// Each request carries a requestId that its reply repeats; pushes have none.

import type { AnnotationId, CaptureKind, CaptureMeta, NewAnnotation, Priority, Thread, Turn } from "./model.ts";
import type { TicketView } from "./ticket.ts";

/** The coding agents that can listen. Absent wherever it is optional: Claude Code. */
export const AGENTS = ["claude-code", "codex"] as const;
export type Agent = (typeof AGENTS)[number];
export const agentOf = (from: { agent?: Agent | undefined }): Agent => from.agent ?? "claude-code";
export const AGENT_NAMES: Record<Agent, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** The session that receives "Send to Claude": a project, and its computer when they must be told apart. */
export interface SendTarget {
  name: string;
  host?: string;
  /** Fingerprint of the project's folder: two folders with the same name on one computer stay two choices. */
  dir?: string;
  /** Two agents can listen in the same folder. */
  agent?: Agent;
}

/** What the page sees of a session that listens (same shape as in src/store/dispatch.ts). */
export interface PublicListener {
  name: string;
  host: string;
  urlPrefix: string;
  since: string;
  /** Fingerprint of the folder, and name of the parent folder for display. Absent before 0.6.0. */
  dir?: string;
  parent?: string;
  /** Started with --dangerously-skip-permissions: it acts without asking. */
  bypass?: boolean;
  /** Only for another agent than Claude Code. */
  agent?: Agent;
}

/**
 * Automatic wake-up, chosen in the icon's menu and kept in the notes folder:
 * ask asks the question when claude starts, on starts with Markspot, off without.
 */
export const WAKE_UPS = ["ask", "on", "off"] as const;
export type WakeUp = (typeof WAKE_UPS)[number];

export const HOST_NAME = "com.markspot.host";
export const MAX_FRAME_TO_EXTENSION = 1024 * 1024;
export const MAX_FRAME_TO_HOST = 64 * 1024 * 1024;
/** A larger screenshot is not sent back to the extension (base64 + envelope < 1 MB). */
export const MAX_CAPTURE_TO_EXTENSION = 700 * 1024;

/** The state of the installation, shown by the extension's "Setup" page. */
export interface InstallStatus {
  notesWritable: boolean;
  /** Sessions that listen, whatever the page. */
  sessions: number;
  /** The agents Markspot is installed for. Absent: Claude Code only. */
  agents?: Agent[];
  /** The doctor steps; null when the full check was not requested. */
  steps: { name: string; ok: boolean }[] | null;
}

export type ExtensionToHost =
  /** parts: this extension puts together a message that comes in several "part". */
  | { type: "ping"; requestId: number; parts?: boolean }
  /** The state of the installation. full runs the doctor steps again, which are slower. */
  | { type: "status"; requestId: number; full: boolean }
  /** Returns one "thread" per note, then "synced". */
  | { type: "sync"; requestId: number }
  /** Idempotent on annotation.id. The PNGs are in base64. */
  | { type: "create"; requestId: number; annotation: NewAnnotation; pngs: Record<CaptureKind, string> }
  /** original: the close-up signed with the note itself, covered by the extension; never the one of a reply. */
  | { type: "capture"; requestId: number; id: AnnotationId; original?: boolean }
  /** The messages of a thread numbered between after and before, both excluded: as many as fit in a frame, oldest first. */
  | { type: "turns"; requestId: number; id: AnnotationId; after: number; before: number }
  /**
   * New comment and priority; refused if the note is already resolved, or asks to undo a fix. Without priority, the
   * note keeps its own. An older local program ignores the priority without saying so: compare the one returned.
   */
  | { type: "edit"; requestId: number; id: AnnotationId; comment: string; priority?: Priority }
  /** Removes these notes: only the resolved ones, or all with includeOpen. */
  | { type: "clear"; requestId: number; ids: AnnotationId[]; includeOpen?: boolean }
  /** The person resolves the note by hand. */
  | { type: "resolve"; requestId: number; id: AnnotationId; reply: string }
  /** The person asks to undo the fix of this note, as shown to them (resolvedAt): writes the open note that asks for it, or returns the one already open ("created"). */
  | { type: "undo"; requestId: number; id: AnnotationId; resolvedAt: string; comment: string }
  /** Reopens the note if its resolution is still the one from resolvedAt. */
  | { type: "reopen"; requestId: number; id: AnnotationId; resolvedAt: string }
  /**
   * The person answers Claude under the resolution from resolvedAt: the note is open again, with its thread.
   * Idempotent on turnId. captures and pngs come together, or not at all when the element is not on screen.
   */
  | {
      type: "reply";
      requestId: number;
      id: AnnotationId;
      turnId: string;
      resolvedAt: string;
      text: string;
      captures?: Record<CaptureKind, CaptureMeta>;
      pngs?: Record<CaptureKind, string>;
    }
  /** "Send to Claude": these notes, from this page, to the project `to` (or to the only one that listens). */
  | { type: "send"; requestId: number; ids: AnnotationId[]; url: string; to?: string; host?: string; dir?: string; agent?: Agent }
  /** The sessions that listen to this address. */
  | { type: "listeners"; requestId: number; url: string }
  /** The automatic wake-up kept in the notes folder; "wakeUp" answers both. */
  | { type: "getWakeUp"; requestId: number }
  | { type: "setWakeUp"; requestId: number; wakeUp: WakeUp }
  /** The "Claude Desktop and Claude Code can send notes" option, kept in the notes folder; "desktopSend" answers both. */
  | { type: "getDesktopSend"; requestId: number }
  | { type: "setDesktopSend"; requestId: number; on: boolean }
  /** The "Permanent listening" option, kept in the notes folder; "alwaysListen" answers both. */
  | { type: "getAlwaysListen"; requestId: number }
  | { type: "setAlwaysListen"; requestId: number; on: boolean }
  /** The ticket of this note: read on GitHub or Linear only if its site is turned on. "ticket" answers the three. */
  | { type: "ticket"; requestId: number; id: AnnotationId }
  /** The address of an issue, or null to unlink. */
  | { type: "linkTicket"; requestId: number; id: AnnotationId; address: string | null }
  /** origin: the site of the tab, which must also be the one of the note. The choice stays on the computer of the local program. */
  | { type: "setTicketSync"; requestId: number; id: AnnotationId; origin: string; on: boolean };

export type HostReply =
  | { type: "pong"; requestId: number; version: string; node: string }
  | { type: "status"; requestId: number; status: InstallStatus }
  | { type: "synced"; requestId: number }
  | { type: "created"; requestId: number; thread: Thread }
  /** original: the request was understood. A local program from before it sends the last close-up, signed or not. */
  | { type: "capture"; requestId: number; png: string | null; original?: true }
  | { type: "turns"; requestId: number; turns: Turn[] }
  | { type: "edited"; requestId: number; thread: Thread }
  | { type: "cleared"; requestId: number; ids: AnnotationId[] }
  | { type: "resolved"; requestId: number; thread: Thread }
  | { type: "reopened"; requestId: number; thread: Thread }
  | { type: "replied"; requestId: number; thread: Thread }
  | { type: "sent"; requestId: number; to: string; host?: string; dir?: string; agent?: Agent; listening: number }
  /** Several projects listen and none is chosen; or the requested list. */
  | { type: "choose"; requestId: number; listeners: PublicListener[] }
  /** agents: those Markspot is installed for. Absent: Claude Code only. */
  | { type: "listeners"; requestId: number; listeners: PublicListener[]; agents?: Agent[] }
  /** The value read back from the folder, after the write for setWakeUp. */
  | { type: "wakeUp"; requestId: number; wakeUp: WakeUp }
  | { type: "desktopSend"; requestId: number; on: boolean }
  | { type: "alwaysListen"; requestId: number; on: boolean }
  /** Never pushed: an older extension takes an unknown push for a removed note. */
  | { type: "ticket"; requestId: number; ticket: TicketView }
  | { type: "rejected"; requestId: number | null; reason: string };

export type HostPush =
  | { type: "thread"; thread: Thread }
  | { type: "removed"; id: AnnotationId };

/** A piece of a message too long for one frame: its JSON, in base64. The pieces follow each other, with nothing in between. */
export interface MessagePart { type: "part"; data: string; last: boolean }

export type HostToExtension = HostReply | HostPush;

export function isReply(message: HostToExtension): message is HostReply {
  return "requestId" in message;
}
