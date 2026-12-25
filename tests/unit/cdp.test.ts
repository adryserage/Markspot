import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
afterEach(() => void Object.assign(globalThis, real));

type Message = { id: number; method: string; sessionId?: string };

/** A fake Chrome with the extension's service worker. gone: what Chrome says when the worker stops during an evaluation. */
function fakeChrome(gone: (sessionId: string) => object): void {
  class Socket {
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(text: string): void {
      const { id, method } = JSON.parse(text) as Message;
      const say = (message: object) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) }));
      if (method === "Target.getTargets") say({ id, result: { targetInfos: [{ targetId: "t", type: "service_worker", url: "chrome-extension://ext/dist/background.js" }] } });
      else if (method === "Target.attachToTarget") say({ id, result: { sessionId: "s" } });
      else if (method === "Runtime.evaluate") say(gone("s")); // never answered
      else say({ id, result: {} });
    }
    close(): void {}
  }
  Object.assign(globalThis, { fetch: async () => ({ json: async () => ({ webSocketDebuggerUrl: "ws://fake" }) }), WebSocket: Socket });
}

for (const [name, gone] of [
  ["detached", (sessionId: string) => ({ method: "Target.detachedFromTarget", params: { sessionId } })],
  ["crashed", (sessionId: string) => ({ method: "Inspector.targetCrashed", params: {}, sessionId })],
] as const) {
  test(`a service worker that stops during an evaluation (${name}) ends the call, which would wait for ever`, async () => {
    fakeChrome(gone);
    const cdp = await connectCdp("http://fake");
    const limit = new Promise((_, reject) => setTimeout(() => reject(new Error("still waiting")), 500).unref());
    await assert.rejects(Promise.race([evaluateInExtension(cdp, "ext", "1"), limit]), /went away/);
  });
}
