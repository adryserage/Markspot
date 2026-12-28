// Native host: Chrome or Brave starts it when the extension calls connectNative, and
// kills it when the port closes. It writes the notes that the page sends and pushes to
// the extension the changes made by the MCP servers (note resolved, removed).

import type { Readable, Writable } from "node:stream";
import { encodeTime } from "ulid";
import { fromBase64 } from "../core/base64.ts";
import { canUndo, lastUndo, undoState } from "../core/changes.ts";
import { LOCAL_SCOPE, LOCAL_USER, isUsersOwn, type AnnotationId, type IsoTime, type NewAnnotation, type Thread, type Turn } from "../core/model.ts";
import {
  MAX_CAPTURE_TO_EXTENSION,
  MAX_FRAME_TO_EXTENSION,
  MAX_FRAME_TO_HOST,
  type Agent,
  type ExtensionToHost,
  type HostToExtension,
  type InstallStatus,
  type MessagePart,
} from "../core/protocol.ts";
import { ExtensionToHostSchema } from "../core/schema.ts";
import { sha256 } from "../store/integrity.ts";
import type { HostStore } from "../store/store.ts";
import type { Tickets } from "./tickets.ts";

/** Bytes of a message in each of its parts: in base64, with the envelope, they stay under the limit. */
const PART_BYTES = 768_000;

/** parts: a message too long for one frame goes in several. An extension that did not say it knows them gets an error instead. */
export function encodeFrame(message: HostToExtension | MessagePart, parts = false): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > MAX_FRAME_TO_EXTENSION) {
    if (!parts) throw new Error(`frame of ${body.length} bytes exceeds the 1 MB limit to the extension`);
    const frames: Buffer[] = [];
    for (let at = 0; at < body.length; at += PART_BYTES) {
      frames.push(encodeFrame({ type: "part", data: body.toString("base64", at, at + PART_BYTES), last: at + PART_BYTES >= body.length }));
    }
    return Buffer.concat(frames);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8") + 1;
/** Some room for the envelope of the message and for omittedTurns. */
const TURNS_ROOM = MAX_FRAME_TO_EXTENSION - 1024;

/** For an extension that does not know the parts: a thread too long for one frame loses its oldest messages, and says how many. */
export function fitThread(thread: Thread): Thread {
  const turns = thread.turns ?? [];
  if (turns.length === 0) return thread;
  let left = TURNS_ROOM - jsonBytes({ ...thread, turns: [] });
  let first = turns.length;
  while (first > 0 && (left -= jsonBytes(turns[first - 1])) >= 0) first--;
  return first === 0 ? thread : { ...thread, turns: turns.slice(first), omittedTurns: first };
}

/** The first of these messages, as many as fit in a frame. */
function firstTurns(turns: Turn[]): Turn[] {
  let left = TURNS_ROOM;
  const cut = turns.findIndex((turn) => (left -= jsonBytes(turn)) < 0);
  return cut < 0 ? turns : turns.slice(0, cut);
}

type Decoded = { ok: true; value: unknown } | { ok: false; error: string };

/** Joins the frames split over several chunks of stdin. Never throws. */
export class FrameDecoder {
  /** The bytes not decoded yet. Joined only once a frame is complete: joining at each chunk copies a large frame over and over. */
  #chunks: Buffer[] = [];
  #size = 0;
  /** Bytes to have before the next step: a header, then a whole frame. */
  #needed = 4;
  #broken = false;

  get broken(): boolean {
    return this.#broken;
  }

  push(chunk: Buffer): Decoded[] {
    if (this.#broken) return [];
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    if (this.#size < this.#needed) return [];
    let buffer = Buffer.concat(this.#chunks);
    const out: Decoded[] = [];
    this.#needed = 4;
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > MAX_FRAME_TO_HOST) {
        // Stream out of sync: impossible to find the start of the next frame.
        this.#broken = true;
        this.#chunks = [];
        out.push({ ok: false, error: `frame of ${length} bytes exceeds the 64 MB limit` });
        return out;
      }
      if (buffer.length < 4 + length) {
        this.#needed = 4 + length;
        break;
      }
      const body = buffer.toString("utf8", 4, 4 + length);
      buffer = buffer.subarray(4 + length);
      try {
        out.push({ ok: true, value: JSON.parse(body) });
      } catch {
        out.push({ ok: false, error: "invalid JSON frame" });
      }
    }
    this.#chunks = [buffer];
    this.#size = buffer.length;
    return out;
  }
}

export interface HostOptions {
  /** chrome-extension://<id>/ expected; the browser passes the real origin as the first argument. */
  expectedOrigin: string;
  origin: string | undefined;
  version: string;
  input: Readable;
  output: Writable;
  /** Opened only after the origin check. */
  openStore: () => Promise<HostStore>;
  /** The state of the installation, with the doctor steps when full is true. */
  status: (full: boolean) => Promise<InstallStatus>;
  /** The agents Markspot is installed for, read at each request; undefined: Claude Code only. */
  agents?: () => Promise<Agent[] | undefined>;
  /** The tickets linked to the notes (tickets.ts); absent: their requests are refused. */
  tickets?: (store: HostStore) => Tickets;
}

type TicketRequest = Extract<ExtensionToHost, { type: "ticket" | "linkTicket" | "setTicketSync" }>;
const isTicketRequest = (message: ExtensionToHost): message is TicketRequest => ["ticket", "linkTicket", "setTicketSync"].includes(message.type);

async function handleTicket(message: TicketRequest, tickets: Tickets | undefined): Promise<HostToExtension> {
  const { requestId, id } = message;
  if (!tickets) return { type: "rejected", requestId, reason: "no tickets here" };
  const outcome = await (message.type === "ticket" ? tickets.view(id) : message.type === "linkTicket" ? tickets.link(id, message.address) : tickets.setSync(id, message.origin, message.on));
  return outcome.ok ? { type: "ticket", requestId, ticket: outcome.ticket } : { type: "rejected", requestId, reason: outcome.reason };
}

function requestIdOf(raw: unknown): number | null {
  const id = (raw as { requestId?: unknown } | null)?.requestId;
  return typeof id === "number" ? id : null;
}

const ULID_CHARS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/**
 * The id of a request to undo is drawn from the fix and from the last refused request. Two hosts asked at the
 * same time (two browsers, two computers) then create the same note: the first one wins, as for any note.
 */
function undoId(origin: AnnotationId, resolvedAt: string, refused = ""): AnnotationId {
  const hash = Buffer.from(sha256(Buffer.from(JSON.stringify(["undo", origin, resolvedAt, refused]))), "hex");
  return (encodeTime(Date.parse(resolvedAt)) + [...hash.subarray(0, 16)].map((byte) => ULID_CHARS[byte & 31]).join("")) as AnnotationId;
}

async function handle(
  message: Exclude<ExtensionToHost, { type: "status" } | TicketRequest>,
  store: HostStore,
  version: string,
  send: (m: HostToExtension) => void,
  agents: HostOptions["agents"],
): Promise<void> {
  switch (message.type) {
    case "ping":
      send({ type: "pong", requestId: message.requestId, version, node: process.version });
      return;
    case "sync":
      for (const thread of await store.list()) send({ type: "thread", thread });
      send({ type: "synced", requestId: message.requestId });
      return;
    case "create": {
      const thread = await store.create(message.annotation as NewAnnotation, {
        zone: fromBase64(message.pngs.zone),
        context: fromBase64(message.pngs.context),
      });
      send({ type: "created", requestId: message.requestId, thread });
      return;
    }
    case "edit": {
      const outcome = await store.editComment(message.id, message.comment, message.priority);
      if (outcome.kind === "edited") send({ type: "edited", requestId: message.requestId, thread: outcome.thread });
      else
        send({
          type: "rejected",
          requestId: message.requestId,
          reason: outcome.kind === "already_resolved" ? "note already resolved" : outcome.kind === "locked" ? "request to undo" : "note not found",
        });
      return;
    }
    case "clear":
      send({
        type: "cleared",
        requestId: message.requestId,
        ids: await store.clearNotes(message.ids, { includeOpen: message.includeOpen ?? false }),
      });
      return;
    case "resolve": {
      // The author is the person at the browser: never read from the message.
      const outcome = await store.resolve(message.id, message.reply, LOCAL_USER);
      if (outcome.kind === "not_found") send({ type: "rejected", requestId: message.requestId, reason: "note not found" });
      else send({ type: "resolved", requestId: message.requestId, thread: outcome.thread });
      return;
    }
    case "undo": {
      const origin = await store.get(message.id);
      if (!origin?.resolution || !canUndo(origin) || origin.resolution.resolvedAt !== message.resolvedAt) {
        send({ type: "rejected", requestId: message.requestId, reason: "cannot undo" });
        return;
      }
      const last = lastUndo((await store.list()).filter(isUsersOwn), origin);
      if (last && undoState(last) === "done") {
        send({ type: "rejected", requestId: message.requestId, reason: "already undone" });
        return;
      }
      const { page, mark, viewport } = origin.annotation;
      const thread = last && undoState(last) === "open" ? last : await store.create({
        id: undoId(origin.annotation.id, message.resolvedAt, last?.annotation.id),
        scope: LOCAL_SCOPE,
        createdAt: new Date().toISOString() as IsoTime,
        author: LOCAL_USER,
        source: { kind: "extension", trust: "owner" },
        page,
        mark,
        ...(viewport ? { viewport } : {}),
        comment: message.comment,
        captures: {},
        undoes: { id: origin.annotation.id, resolvedAt: origin.resolution.resolvedAt },
      }, {});
      // The id can be guessed: a note dropped in the folder under it is not the person's request.
      if (!isUsersOwn(thread) || thread.resolution) {
        send({ type: "rejected", requestId: message.requestId, reason: "cannot undo" });
        return;
      }
      send({ type: "created", requestId: message.requestId, thread });
      return;
    }
    case "reopen": {
      const outcome = await store.reopen(message.id, message.resolvedAt);
      if (outcome.kind === "reopened") send({ type: "reopened", requestId: message.requestId, thread: outcome.thread });
      else
        send({
          type: "rejected",
          requestId: message.requestId,
          reason: outcome.kind === "changed" ? "resolution changed" : "note not found",
        });
      return;
    }
    case "reply": {
      const { id, turnId, resolvedAt, text, captures, pngs } = message;
      // As for resolve, the author is the person at the browser: the store writes it, the message does not say it.
      const outcome = await store.reply(id, {
        turnId,
        resolvedAt,
        text,
        ...(captures && pngs ? { captures, pngs: { zone: fromBase64(pngs.zone), context: fromBase64(pngs.context) } } : {}),
      });
      // "kept": the message is written too. The thread says the note is resolved again, so the page does not send it.
      if (outcome.kind === "replied" || outcome.kind === "kept") send({ type: "replied", requestId: message.requestId, thread: outcome.thread });
      else
        send({
          type: "rejected",
          requestId: message.requestId,
          reason: outcome.kind === "changed" ? "resolution changed" : outcome.kind === "locked" ? "request to undo" : "note not found",
        });
      return;
    }
    case "send": {
      // Only the known notes that are still open go out.
      const open: typeof message.ids = [];
      for (const id of message.ids) {
        const thread = await store.get(id);
        if (thread && !thread.resolution) open.push(id);
      }
      if (open.length === 0) {
        send({ type: "rejected", requestId: message.requestId, reason: "no open note" });
        return;
      }
      const outcome = await store.send(open, message.url, message.to, message.host, message.dir, message.agent);
      if (outcome.kind === "sent") {
        send({
          type: "sent",
          requestId: message.requestId,
          to: outcome.to,
          ...(outcome.host ? { host: outcome.host } : {}),
          ...(outcome.dir ? { dir: outcome.dir } : {}),
          ...(outcome.agent ? { agent: outcome.agent } : {}),
          listening: outcome.listening,
        });
      }
      else if (outcome.kind === "choose") send({ type: "choose", requestId: message.requestId, listeners: outcome.listeners });
      else if (outcome.kind === "unsafe") send({ type: "rejected", requestId: message.requestId, reason: "session acts without asking" });
      else if (outcome.kind === "nokey") send({ type: "rejected", requestId: message.requestId, reason: "no dispatch key" });
      else send({ type: "rejected", requestId: message.requestId, reason: "nobody listens" });
      return;
    }
    case "listeners": {
      const [listeners, installed] = await Promise.all([store.listeners(message.url), agents?.()]);
      send({ type: "listeners", requestId: message.requestId, listeners, ...(installed ? { agents: installed } : {}) });
      return;
    }
    case "getWakeUp":
      send({ type: "wakeUp", requestId: message.requestId, wakeUp: await store.wakeUp() });
      return;
    case "setWakeUp":
      send({ type: "wakeUp", requestId: message.requestId, wakeUp: await store.setWakeUp(message.wakeUp) });
      return;
    case "getDesktopSend":
      send({ type: "desktopSend", requestId: message.requestId, on: await store.desktopSend() });
      return;
    case "setDesktopSend":
      send({ type: "desktopSend", requestId: message.requestId, on: await store.setDesktopSend(message.on) });
      return;
    case "getAlwaysListen":
      send({ type: "alwaysListen", requestId: message.requestId, on: await store.alwaysListen() });
      return;
    case "setAlwaysListen":
      send({ type: "alwaysListen", requestId: message.requestId, on: await store.setAlwaysListen(message.on) });
      return;
    case "turns": {
      const turns = (await store.get(message.id))?.turns ?? [];
      send({ type: "turns", requestId: message.requestId, turns: firstTurns(turns.filter(({ n }) => n > message.after && n < message.before)) });
      return;
    }
    case "capture": {
      // The close-up of the last reply, if there is one: what the element looks like now.
      const latest = message.original ? undefined : (await store.get(message.id))?.turns?.findLast((turn) => turn.captures?.zone);
      const png = (latest && (await store.capture(message.id, "zone", latest.verified, latest))) ?? (await store.capture(message.id, "zone", message.original));
      const fits = png !== null && png.length * 1.34 < MAX_CAPTURE_TO_EXTENSION;
      send({ type: "capture", requestId: message.requestId, png: fits ? Buffer.from(png).toString("base64") : null, ...(message.original ? { original: true } : {}) });
      return;
    }
  }
}

/** Ends when the browser closes stdin. Returns the exit code. */
export async function runHost(options: HostOptions): Promise<number> {
  const { input, output } = options;
  let parts = false;
  const send = (raw: HostToExtension) => {
    const message = "thread" in raw && !parts ? { ...raw, thread: fitThread(raw.thread) } : raw;
    try {
      output.write(encodeFrame(message, parts));
    } catch (error) {
      output.write(encodeFrame({ type: "rejected", requestId: null, reason: (error as Error).message }));
    }
  };

  if (options.origin !== options.expectedOrigin) {
    send({ type: "rejected", requestId: null, reason: `unexpected caller ${options.origin ?? "(none)"}` });
    return 1;
  }

  const store = await options.openStore();
  const tickets = options.tickets?.(store);
  const watcher = store.watch((change) => {
    send(change.kind === "upserted" ? { type: "thread", thread: change.thread } : { type: "removed", id: change.id });
    if (change.kind === "upserted" && change.thread.resolution) void tickets?.resolved(change.thread.annotation.id);
  }, () => void tickets?.scanned());
  void tickets?.catchUp();
  const decoder = new FrameDecoder();
  let queue = Promise.resolve();

  return new Promise((resolve) => {
    input.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        // One request at a time, in order of arrival.
        queue = queue.then(async () => {
          if (!frame.ok) {
            send({ type: "rejected", requestId: null, reason: frame.error });
            return;
          }
          const parsed = ExtensionToHostSchema.safeParse(frame.value);
          if (!parsed.success) {
            send({ type: "rejected", requestId: requestIdOf(frame.value), reason: "invalid message" });
            return;
          }
          const message = parsed.data as ExtensionToHost;
          if (message.type === "ping" && message.parts) parts = true;
          if (message.type === "status") {
            // Slow (claude, reg, PowerShell): outside the queue, the notes go through in the meantime.
            const { requestId } = message;
            void options.status(message.full).then(
              (status) => send({ type: "status", requestId, status }),
              (error: Error) => send({ type: "rejected", requestId, reason: error.message }),
            );
            return;
          }
          if (isTicketRequest(message)) {
            // It waits for GitHub or Linear: outside the queue too.
            const { requestId } = message;
            void handleTicket(message, tickets).then(send, () => send({ type: "rejected", requestId, reason: "ticket not read" }));
            return;
          }
          try {
            await handle(message, store, options.version, send, options.agents);
          } catch (error) {
            send({ type: "rejected", requestId: parsed.data.requestId, reason: (error as Error).message });
          }
        });
      }
      if (decoder.broken) input.destroy();
    });
    const finish = () => {
      watcher.close();
      tickets?.close();
      void queue.then(() => resolve(decoder.broken ? 1 : 0));
    };
    input.on("end", finish);
    input.on("close", finish);
  });
}
