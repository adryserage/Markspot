// The other computer, reached through the link from `markspot link` (see src/host/link-server.ts).
// The address stays in storage.local; the secret in storage.session, in memory, which web pages
// and content scripts cannot read, with the address it was given to. Browser closed: a new link is needed.

import type { ExtensionToHost, HostToExtension, MessagePart } from "../../src/core/protocol.ts";
import { remoteOrigin, type RemoteLink } from "../../src/core/remote-link.ts";
import type { OpenPort } from "./link.ts";

const URL_KEY = "remoteUrl";
const SECRET_KEY = "remoteSecret";
/** Three missed heartbeats (one every 15 s): the connection is dead. */
const SILENCE_MS = 45_000;

/** The secret does not follow a redirect, and no cookie is sent. */
const FETCH: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };

export async function savedRemote(): Promise<string | null> {
  const saved: unknown = (await chrome.storage.local.get(URL_KEY))[URL_KEY];
  return typeof saved === "string" ? remoteOrigin(saved) : null;
}

export async function forgetRemote(): Promise<void> {
  await chrome.storage.session.remove(SECRET_KEY);
  await chrome.storage.local.remove(URL_KEY);
}

/** Exchanges the link's token for the secret, and keeps both. */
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

/** The same contract as a native port; onClosed is called at most once. */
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
      // A read in progress does not keep the service worker alive, a call to chrome.* does.
      void chrome.runtime.getPlatformInfo();
    };

    let headers: Record<string, string> = {};
    const call = (path: string, init: RequestInit) => fetch(url + path, { ...FETCH, ...init, headers, signal: abort.signal });
    async function send(message: ExtensionToHost): Promise<void> {
      await opened;
      const reply = await call("/send", { method: "POST", body: JSON.stringify(message) }).catch(() => null);
      if (reply?.ok || over) return;
      if (reply?.status === 401 || reply?.status === 409) throw new Error(`HTTP ${reply.status}`);
      // Refused on the way: a proxy's 413 arrives without CORS, so it looks like a network failure. Reopening the
      // connection would send the same request again without end; a real cut shows on /events.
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
        for (const line of lines) if (line && !over) onMessage(JSON.parse(line) as HostToExtension | MessagePart);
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
      // Each request on its own: a heavy note does not hold up the others.
      postMessage: (message) => void send(message).catch(fail),
      disconnect() {
        over = true;
        clearTimeout(silence);
        abort.abort();
      },
    };
  };
}
