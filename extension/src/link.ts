// Port to the host: native on this computer, or another computer (see remote.ts). Each request carries a number that its reply repeats;
// pushes (note resolved, removed) go to the listeners. On disconnection, all pending
// requests fail at once, then the port reopens with a growing delay.

import {
  HOST_NAME,
  isReply,
  type ExtensionToHost,
  type HostPush,
  type HostReply,
  type HostToExtension,
  type MessagePart,
} from "../../src/core/protocol.ts";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type HostRequest = DistributiveOmit<ExtensionToHost, "requestId">;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
const REPLY_TIMEOUT_MS = 15_000;

interface Pending {
  resolve(reply: HostReply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** An open port. After disconnect(), it no longer calls back. */
interface HostPort {
  postMessage(message: ExtensionToHost): void;
  disconnect(): void;
}
export type OpenPort = (onMessage: (message: HostToExtension | MessagePart) => void, onClosed: (reason: string) => void) => HostPort;

export const nativePort: OpenPort = (onMessage, onClosed) => {
  const port = chrome.runtime.connectNative(HOST_NAME);
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => onClosed(chrome.runtime.lastError?.message ?? "host closed the port"));
  return port;
};

interface HostLink {
  readonly connected: boolean;
  readonly lastError: string | null;
  request(message: HostRequest, timeoutMs?: number): Promise<HostReply>;
  onPush(listener: (push: HostPush) => void): void;
  /** Called each time the port opens successfully (once the host has answered the first ping). */
  onConnected(listener: () => void): void;
  /** Called when a port closes before the host has answered (local program absent): nothing to wait for. */
  onUnreachable(listener: () => void): void;
  connect(): void;
  /** Closes the port and switches to another; null: no more port. */
  use(next: OpenPort | null): Promise<void>;
}

/** first: the port chosen when the worker starts, read from storage. Requests wait for it. */
export function createHostLink(first: Promise<OpenPort | null>): HostLink {
  let open: OpenPort | null = null;
  const started = first.then((chosen) => void (open = chosen));
  let port: HostPort | null = null;
  let ready = false;
  let lastError: string | null = null;
  let retryMs = RETRY_MIN_MS;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const pushListeners: Array<(push: HostPush) => void> = [];
  const connectedListeners: Array<() => void> = [];
  const unreachableListeners: Array<() => void> = [];

  function failAll(reason: string): void {
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      pending.delete(id);
    }
  }

  /** The start of a message that comes in parts. */
  let parts: Uint8Array[] = [];

  function onMessage(received: HostToExtension | MessagePart): void {
    retryMs = RETRY_MIN_MS;
    lastError = null;
    let message = received as HostToExtension;
    if (received.type === "part") {
      parts.push(Uint8Array.from(atob(received.data), (char) => char.charCodeAt(0)));
      if (!received.last) return;
      const decoder = new TextDecoder();
      message = JSON.parse(parts.map((part) => decoder.decode(part, { stream: true })).join("") + decoder.decode()) as HostToExtension;
      parts = [];
    }
    if (isReply(message)) {
      const waiter = message.requestId === null ? undefined : pending.get(message.requestId);
      if (!waiter) return;
      pending.delete(message.requestId as number);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
      return;
    }
    for (const listener of pushListeners) listener(message);
  }

  function drop(reason: string | null): void {
    const wasReady = ready;
    lastError = reason;
    port = null;
    ready = false;
    parts = [];
    failAll(reason ?? "host changed");
    // No reason: the port is replaced by another, whose answer is still to come.
    if (!wasReady && reason !== null) for (const listener of unreachableListeners) listener();
  }

  function connect(): void {
    if (!open || port) return;
    const opened = open(onMessage, (reason) => {
      if (port !== opened) return;
      drop(reason);
      // Only one pending retry, even if the "Setup" page tries every 2 seconds.
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    });
    port = opened;
    ready = false;
    // The port opens without an error even if the host is absent: a ping confirms the connection.
    // Slow to start, on a busy computer or a slow share: while the port stays open, it is asked again.
    let wait = RETRY_MIN_MS;
    const again = (): void => {
      setTimeout(() => port === opened && ping(), wait);
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    };
    const ping = (): void => void link.request({ type: "ping", parts: true }).then(
      (reply) => {
        if (port !== opened) return;
        // A linked computer that a request did not reach answers "rejected".
        if (reply.type !== "pong") return again();
        ready = true;
        for (const listener of connectedListeners) listener();
      },
      again,
    );
    ping();
  }

  const link: HostLink = {
    get connected() {
      return port !== null && ready;
    },
    get lastError() {
      return lastError;
    },
    async request(message, timeoutMs = REPLY_TIMEOUT_MS) {
      await started;
      connect();
      const current = port;
      if (!current) throw new Error(lastError ?? "native host disabled in this build");
      const requestId = ++nextId;
      return new Promise<HostReply>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(lastError ?? "no reply from the native host"));
        }, timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        current.postMessage({ ...message, requestId });
      });
    },
    onPush: (listener) => void pushListeners.push(listener),
    onConnected: (listener) => void connectedListeners.push(listener),
    onUnreachable: (listener) => void unreachableListeners.push(listener),
    connect: () => void started.then(connect),
    async use(next) {
      await started;
      port?.disconnect();
      drop(null);
      open = next;
      clearTimeout(retryTimer);
      retryMs = RETRY_MIN_MS;
      connect();
    },
  };
  return link;
}
