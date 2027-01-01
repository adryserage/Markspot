// Small Chrome DevTools protocol client, on Node's global WebSocket.
// Used to install the extension and to check that it talks to the host.

interface Cdp {
  send<T = unknown>(method: string, params?: object, sessionId?: string): Promise<T>;
  close(): void;
}

export async function connectCdp(httpUrl: string): Promise<Cdp> {
  if (typeof WebSocket === "undefined") throw new Error(`a debugging port needs Node 22 or later (this is ${process.version})`);
  let version: { webSocketDebuggerUrl: string };
  try {
    version = (await (await fetch(`${httpUrl}/json/version`)).json()) as typeof version;
  } catch {
    throw new Error(`Chrome is not listening on ${httpUrl}. Start it with remote debugging on that port.`);
  }
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error(`cannot open the DevTools socket of ${httpUrl}`));
  });

  let nextId = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; sessionId: string | undefined }>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
      method?: string;
      params?: { sessionId?: string };
      sessionId?: string;
    };
    if (message.id === undefined) {
      // Stopped target (service worker restarted): Chrome will no longer answer the calls of its session.
      // It says so on the browser's session, or on the target's own when the worker stops during a call.
      const gone =
        message.method === "Target.detachedFromTarget" ? message.params?.sessionId
        : message.method === "Inspector.targetCrashed" ? message.sessionId
        : undefined;
      if (gone !== undefined) {
        for (const [id, waiter] of pending) {
          if (waiter.sessionId !== gone) continue;
          pending.delete(id);
          waiter.reject(new Error("the DevTools target went away"));
        }
      }
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  };

  let closed = false;
  // Chrome closed: nothing will answer any more.
  socket.onclose = () => {
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error("Chrome closed the DevTools connection"));
    pending.clear();
  };

  return {
    send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
      const id = ++nextId;
      return new Promise<T>((resolve, reject) => {
        if (closed) return reject(new Error("Chrome closed the DevTools connection"));
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, sessionId });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    close: () => socket.close(),
  };
}

interface TargetInfo { targetId: string; type: string; url: string }

/** Evaluates an expression in the extension's service worker. null if the service worker is not running. */
export async function evaluateInExtension(cdp: Cdp, extensionId: string, expression: string): Promise<unknown> {
  const { targetInfos } = await cdp.send<{ targetInfos: TargetInfo[] }>("Target.getTargets");
  const worker = targetInfos.find(
    (t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${extensionId}/`),
  );
  if (!worker) return null;
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
    targetId: worker.targetId,
    flatten: true,
  });
  try {
    const evaluated = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { text: string } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (evaluated.exceptionDetails) throw new Error(evaluated.exceptionDetails.text);
    return evaluated.result.value ?? null;
  } finally {
    await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined); // already detached
  }
}
