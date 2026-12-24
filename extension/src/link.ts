// Port vers l'hôte : natif sur ce poste, ou un autre ordinateur (voir remote.ts). Chaque requête porte un numéro que sa réponse reprend ;
// les poussées (note réglée, retirée) vont aux écouteurs. À la déconnexion, toutes les
// requêtes en attente échouent tout de suite, puis le port se rouvre avec un délai croissant.

import {
  HOST_NAME,
  isReply,
  type ExtensionToHost,
  type HostPush,
  type HostReply,
  type HostToExtension,
} from "../../src/core/protocol.ts";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type HostRequest = DistributiveOmit<ExtensionToHost, "requestId">;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
const REPLY_TIMEOUT_MS = 15_000;

interface Pending {
  resolve(reply: HostReply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Un port ouvert. Après disconnect(), il ne rappelle plus. */
export interface HostPort {
  postMessage(message: ExtensionToHost): void;
  disconnect(): void;
}
export type OpenPort = (onMessage: (message: HostToExtension) => void, onClosed: (reason: string) => void) => HostPort;

export const nativePort: OpenPort = (onMessage, onClosed) => {
  const port = chrome.runtime.connectNative(HOST_NAME);
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => onClosed(chrome.runtime.lastError?.message ?? "host closed the port"));
  return port;
};

export interface HostLink {
  readonly connected: boolean;
  readonly lastError: string | null;
  request(message: HostRequest, timeoutMs?: number): Promise<HostReply>;
  onPush(listener: (push: HostPush) => void): void;
  /** Appelé à chaque ouverture réussie du port (après le premier message reçu). */
  onConnected(listener: () => void): void;
  /** Appelé quand un port ouvert se ferme (programme local arrêté ou retiré). */
  onDisconnected(listener: () => void): void;
  connect(): void;
  /** Ferme le port et passe à un autre ; null : plus de port. */
  use(next: OpenPort | null): Promise<void>;
}

/** first : le port choisi au démarrage du worker, lu dans le stockage. Les requêtes l'attendent. */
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
  const disconnectedListeners: Array<() => void> = [];

  function failAll(reason: string): void {
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function onMessage(message: HostToExtension): void {
    retryMs = RETRY_MIN_MS;
    lastError = null;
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
    failAll(reason ?? "host changed");
    if (wasReady) for (const listener of disconnectedListeners) listener();
  }

  function connect(): void {
    if (!open || port) return;
    const opened = open(onMessage, (reason) => {
      if (port !== opened) return;
      drop(reason);
      // Une seule reprise en attente, même si la page « Installation » essaie toutes les 2 secondes.
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    });
    port = opened;
    ready = false;
    // Le port s'ouvre sans erreur même si l'hôte est absent : un ping confirme la connexion.
    void link.request({ type: "ping" }).then(
      () => {
        if (port !== opened) return;
        ready = true;
        for (const listener of connectedListeners) listener();
      },
      () => undefined,
    );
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
    onDisconnected: (listener) => void disconnectedListeners.push(listener),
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
