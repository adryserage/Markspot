// L'autre ordinateur, joint par le lien de `markspot link` (voir src/host/link-server.ts).
// L'adresse reste dans storage.local ; le secret dans storage.session, en mémoire, que les pages
// web et les scripts de contenu ne lisent pas, avec l'adresse à laquelle il a été donné. Navigateur fermé : il faut un nouveau lien.

import type { ExtensionToHost, HostToExtension } from "../../src/core/protocol.ts";
import { remoteOrigin, type RemoteLink } from "../../src/core/remote-link.ts";
import type { OpenPort } from "./link.ts";

const URL_KEY = "remoteUrl";
const SECRET_KEY = "remoteSecret";
/** Trois battements manqués (un toutes les 15 s) : la connexion est morte. */
const SILENCE_MS = 45_000;

/** Le secret ne suit pas une redirection, et aucun cookie ne part. */
const FETCH: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };

export async function savedRemote(): Promise<string | null> {
  const saved: unknown = (await chrome.storage.local.get(URL_KEY))[URL_KEY];
  return typeof saved === "string" ? remoteOrigin(saved) : null;
}

export async function forgetRemote(): Promise<void> {
  await chrome.storage.session.remove(SECRET_KEY);
  await chrome.storage.local.remove(URL_KEY);
}

/** Échange le jeton du lien contre le secret, et garde les deux. */
export async function redeemLink(link: RemoteLink): Promise<"ok" | "refused" | "silent"> {
  const reply = await fetch(`${link.url}/connect`, {
    ...FETCH,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: link.token }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!reply) return "silent";
  const secret = reply.ok ? ((await reply.json().catch(() => null)) as { secret?: unknown } | null)?.secret : undefined;
  if (typeof secret !== "string") return reply.status === 401 ? "refused" : "silent";
  await chrome.storage.session.set({ [SECRET_KEY]: { url: link.url, secret } });
  await chrome.storage.local.set({ [URL_KEY]: link.url });
  return "ok";
}

/** Le même contrat qu'un port natif, avec une seule fermeture. */
export function remotePort(url: string): OpenPort {
  return (onMessage, onClosed) => {
    const abort = new AbortController();
    let silence: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const close = (reason: string) => {
      if (over) return;
      over = true;
      clearTimeout(silence);
      abort.abort();
      onClosed(reason);
    };
    const alive = () => {
      clearTimeout(silence);
      silence = setTimeout(() => close("no answer"), SILENCE_MS);
      // Une lecture en cours ne garde pas le service worker en vie, un appel à chrome.* si.
      void chrome.runtime.getPlatformInfo();
    };

    let headers: Record<string, string> = {};
    const call = (path: string, init: RequestInit) => fetch(url + path, { ...FETCH, ...init, headers, signal: abort.signal });
    async function send(message: ExtensionToHost): Promise<void> {
      await opened;
      const reply = await call("/send", { method: "POST", body: JSON.stringify(message) }).catch(() => null);
      if (reply?.ok || over) return;
      if (reply?.status === 401 || reply?.status === 409) throw new Error(`HTTP ${reply.status}`);
      // Refusé en route : le 413 d'un proxy arrive sans CORS, donc comme une panne de réseau. Rouvrir la
      // connexion renverrait la même requête sans fin ; une vraie coupure se voit sur /events.
      onMessage({ type: "rejected", requestId: message.requestId, reason: reply ? `HTTP ${reply.status}` : "request not delivered" });
    }
    async function read(body: ReadableStream<Uint8Array>): Promise<void> {
      const reader = body.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done || over) break;
        alive();
        const lines = (rest + value).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) if (line && !over) onMessage(JSON.parse(line) as HostToExtension);
      }
      close("closed by the other computer");
    }
    const fail = (error: Error) => close(error.message);

    alive();
    const opened = (async () => {
      const saved = (await chrome.storage.session.get(SECRET_KEY))[SECRET_KEY] as { url: string; secret: string } | undefined;
      if (saved?.url !== url) throw new Error("the link is over");
      headers = { authorization: `Bearer ${saved.secret}`, "content-type": "application/json" };
      const { ok, status, body } = await call("/events", {});
      if (!ok || !body) throw new Error(`HTTP ${status}`);
      void read(body).catch(fail);
    })();
    opened.catch(fail);

    return {
      // Chaque requête à part : une note lourde ne retient pas les autres.
      postMessage: (message) => void send(message).catch(fail),
      disconnect() {
        over = true;
        clearTimeout(silence);
        abort.abort();
      },
    };
  };
}
