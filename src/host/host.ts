// Hôte natif : Chrome ou Brave le lance quand l'extension appelle connectNative, et le
// tue quand le port se ferme. Il écrit les notes que la page envoie et pousse à
// l'extension les changements faits par les serveurs MCP (note réglée, retirée).

import type { Readable, Writable } from "node:stream";
import { fromBase64 } from "../core/base64.ts";
import { LOCAL_USER, type NewAnnotation } from "../core/model.ts";
import {
  MAX_CAPTURE_TO_EXTENSION,
  MAX_FRAME_TO_EXTENSION,
  MAX_FRAME_TO_HOST,
  type ExtensionToHost,
  type HostToExtension,
  type InstallStatus,
} from "../core/protocol.ts";
import { ExtensionToHostSchema } from "../core/schema.ts";
import type { HostStore } from "../store/store.ts";

export function encodeFrame(message: HostToExtension): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > MAX_FRAME_TO_EXTENSION) {
    throw new Error(`frame of ${body.length} bytes exceeds the 1 MB limit to the extension`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

export type Decoded = { ok: true; value: unknown } | { ok: false; error: string };

/** Recolle les trames coupées entre plusieurs morceaux de stdin. Ne lève jamais. */
export class FrameDecoder {
  #buffer = Buffer.alloc(0);
  #broken = false;

  get broken(): boolean {
    return this.#broken;
  }

  push(chunk: Buffer): Decoded[] {
    if (this.#broken) return [];
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const out: Decoded[] = [];
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32LE(0);
      if (length > MAX_FRAME_TO_HOST) {
        // Flux désynchronisé : impossible de retrouver le début de la trame suivante.
        this.#broken = true;
        out.push({ ok: false, error: `frame of ${length} bytes exceeds the 64 MB limit` });
        return out;
      }
      if (this.#buffer.length < 4 + length) break;
      const body = this.#buffer.subarray(4, 4 + length).toString("utf8");
      this.#buffer = this.#buffer.subarray(4 + length);
      try {
        out.push({ ok: true, value: JSON.parse(body) });
      } catch {
        out.push({ ok: false, error: "invalid JSON frame" });
      }
    }
    return out;
  }
}

export interface HostOptions {
  /** chrome-extension://<id>/ attendu ; le navigateur passe l'origine réelle en premier argument. */
  expectedOrigin: string;
  origin: string | undefined;
  version: string;
  input: Readable;
  output: Writable;
  /** Ouvert seulement après le contrôle d'origine. */
  openStore: () => Promise<HostStore>;
  /** L'état de l'installation, avec les étapes de doctor quand full est vrai. */
  status: (full: boolean) => Promise<InstallStatus>;
}

function requestIdOf(raw: unknown): number | null {
  const id = (raw as { requestId?: unknown } | null)?.requestId;
  return typeof id === "number" ? id : null;
}

async function handle(
  message: Exclude<ExtensionToHost, { type: "status" }>,
  store: HostStore,
  version: string,
  send: (m: HostToExtension) => void,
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
      const outcome = await store.editComment(message.id, message.comment);
      if (outcome.kind === "edited") send({ type: "edited", requestId: message.requestId, thread: outcome.thread });
      else
        send({
          type: "rejected",
          requestId: message.requestId,
          reason: outcome.kind === "already_resolved" ? "note already resolved" : "note not found",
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
      // L'auteur est la personne devant le navigateur : jamais lu dans le message.
      const outcome = await store.resolve(message.id, message.reply, LOCAL_USER);
      if (outcome.kind === "not_found") send({ type: "rejected", requestId: message.requestId, reason: "note not found" });
      else send({ type: "resolved", requestId: message.requestId, thread: outcome.thread });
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
    case "send": {
      // Seules les notes connues et encore ouvertes partent.
      const open: typeof message.ids = [];
      for (const id of message.ids) {
        const thread = await store.get(id);
        if (thread && !thread.resolution) open.push(id);
      }
      if (open.length === 0) {
        send({ type: "rejected", requestId: message.requestId, reason: "no open note" });
        return;
      }
      const outcome = await store.send(open, message.url, message.to, message.host, message.dir);
      if (outcome.kind === "sent") {
        send({
          type: "sent",
          requestId: message.requestId,
          to: outcome.to,
          ...(outcome.host ? { host: outcome.host } : {}),
          ...(outcome.dir ? { dir: outcome.dir } : {}),
          listening: outcome.listening,
        });
      }
      else if (outcome.kind === "choose") send({ type: "choose", requestId: message.requestId, listeners: outcome.listeners });
      else if (outcome.kind === "unsafe") send({ type: "rejected", requestId: message.requestId, reason: "session acts without asking" });
      else if (outcome.kind === "nokey") send({ type: "rejected", requestId: message.requestId, reason: "no dispatch key" });
      else send({ type: "rejected", requestId: message.requestId, reason: "nobody listens" });
      return;
    }
    case "listeners":
      send({ type: "listeners", requestId: message.requestId, listeners: await store.listeners(message.url) });
      return;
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
    case "capture": {
      const png = await store.capture(message.id, "zone");
      const fits = png !== null && png.length * 1.34 < MAX_CAPTURE_TO_EXTENSION;
      send({ type: "capture", requestId: message.requestId, png: fits ? Buffer.from(png).toString("base64") : null });
      return;
    }
  }
}

/** Se termine quand le navigateur ferme stdin. Rend le code de sortie. */
export async function runHost(options: HostOptions): Promise<number> {
  const { input, output } = options;
  const send = (message: HostToExtension) => {
    try {
      output.write(encodeFrame(message));
    } catch (error) {
      output.write(encodeFrame({ type: "rejected", requestId: null, reason: (error as Error).message }));
    }
  };

  if (options.origin !== options.expectedOrigin) {
    send({ type: "rejected", requestId: null, reason: `unexpected caller ${options.origin ?? "(none)"}` });
    return 1;
  }

  const store = await options.openStore();
  const watcher = store.watch((change) =>
    send(change.kind === "upserted" ? { type: "thread", thread: change.thread } : { type: "removed", id: change.id }),
  );
  const decoder = new FrameDecoder();
  let queue = Promise.resolve();

  return new Promise((resolve) => {
    input.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        // Une requête à la fois, dans l'ordre d'arrivée.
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
          if (message.type === "status") {
            // Lent (claude, reg, PowerShell) : hors de la file, les notes passent pendant ce temps.
            const { requestId } = message;
            void options.status(message.full).then(
              (status) => send({ type: "status", requestId, status }),
              (error: Error) => send({ type: "rejected", requestId, reason: error.message }),
            );
            return;
          }
          try {
            await handle(message, store, options.version, send);
          } catch (error) {
            send({ type: "rejected", requestId: parsed.data.requestId, reason: (error as Error).message });
          }
        });
      }
      if (decoder.broken) input.destroy();
    });
    const finish = () => {
      watcher.close();
      void queue.then(() => resolve(decoder.broken ? 1 : 0));
    };
    input.on("end", finish);
    input.on("close", finish);
  });
}
