import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { parseLink, remoteOrigin } from "../../src/core/remote-link.ts";
import { FrameDecoder, encodeFrame } from "../../src/host/host.ts";
import { startLinkServer, type LinkServerOptions } from "../../src/host/link-server.ts";

const ORIGIN = "chrome-extension://alimncmfokmnolijpmaikdbjhgbcblle";
const TOKEN = "a".repeat(43);

test("a link is https, or http to this computer only", () => {
  assert.deepEqual(parseLink(`  https://notes.example.com/#${TOKEN}\n`), { url: "https://notes.example.com", token: TOKEN });
  for (const host of ["localhost:8737", "127.0.0.1:8737", "[::1]:8737"]) assert.equal(parseLink(`http://${host}/#${TOKEN}`)?.url, `http://${host}`);
  for (const bad of [
    "", "notes", `http://192.168.1.4:8737/#${TOKEN}`, `http://localhost.evil.com/#${TOKEN}`, `http://localhost@evil.com/#${TOKEN}`,
    `https://user:pw@example.com/#${TOKEN}`, `https://example.com/path#${TOKEN}`, `javascript:alert(1)#${TOKEN}`,
    "https://example.com/", "https://example.com/#short", `https://example.com/#${TOKEN}#${TOKEN}`,
  ]) assert.equal(parseLink(bad), null, bad);
  assert.equal(remoteOrigin("http://example.com"), null);
});

/** A host that answers pong to every request, and counts its connections. */
async function start(t: TestContext, options: Partial<LinkServerOptions> = {}) {
  let runs = 0;
  const server = await startLinkServer({
    expectedOrigin: `${ORIGIN}/`,
    port: 0,
    run: (input, output) => {
      runs++;
      const decoder = new FrameDecoder();
      input.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          const { requestId } = (frame.ok ? frame.value : {}) as { requestId: number };
          output.write(encodeFrame({ type: "pong", requestId, version: "0.6.0", node: "é" }));
        }
      });
      return new Promise((done) => input.on("end", () => done(0)));
    },
    ...options,
  });
  t.after(() => server.close());
  const call = (path: string, init: { method?: string; secret?: string; origin?: string | null; body?: unknown } = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.origin === null ? {} : { origin: init.origin ?? ORIGIN }),
        ...(init.secret ? { authorization: `Bearer ${init.secret}` } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const connect = (token: unknown, origin?: string | null) => call("/connect", { method: "POST", body: { token }, ...(origin === undefined ? {} : { origin }) });
  return { server, call, connect, runs: () => runs };
}

test("only the extension gets an answer, even with the right token", async (t) => {
  const { server, call, connect } = await start(t);
  for (const origin of [null, "https://example.com", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", `${ORIGIN}.evil.com`]) {
    for (const reply of [await connect(server.token, origin), await call("/events", { origin }), await call("/connect", { method: "OPTIONS", origin })]) {
      assert.equal(reply.status, 403);
      assert.equal(reply.headers.get("access-control-allow-origin"), null);
    }
  }
  assert.equal((await connect(server.token)).status, 200, "refused callers do not use the token up");
});

test("the token works once, and nothing opens without the secret", async (t) => {
  const { server, call, connect, runs } = await start(t);
  for (const wrong of ["", TOKEN, 12, null, ["x"], "x".repeat(5000)]) assert.equal((await connect(wrong)).status, 401);
  assert.equal((await call("/events")).status, 401);
  assert.equal((await call("/events", { secret: "undefined" })).status, 401);
  assert.equal((await call("/events", { secret: server.token })).status, 401, "the token is not the secret");
  const { secret } = (await (await connect(server.token)).json()) as { secret: string };
  assert.equal((await connect(server.token)).status, 401, "a second use is refused");
  assert.equal((await call("/events", { secret: `${secret}x` })).status, 401);
  assert.equal((await call("/other", { secret })).status, 404);
  assert.equal((await call("/send", { method: "POST", secret, body: {} })).status, 409, "no open connection yet");
  assert.equal(runs(), 0);
});

test("requests and replies pass, and a new connection replaces the old one", { timeout: 10_000 }, async (t) => {
  const { server, call, connect, runs } = await start(t);
  const { secret } = (await (await connect(server.token)).json()) as { secret: string };
  const first = (await call("/events", { secret })).body!.getReader();
  assert.equal((await call("/send", { method: "POST", secret, body: { type: "ping", requestId: 7 } })).status, 204);
  let text = "";
  while (!text.includes("pong")) text += new TextDecoder().decode((await first.read()).value);
  assert.deepEqual(JSON.parse(text.trim()), { type: "pong", requestId: 7, version: "0.6.0", node: "é" });
  const second = await call("/events", { secret });
  assert.equal(second.status, 200);
  for (;;) if ((await first.read()).done) break;
  assert.equal(runs(), 2);
  assert.equal((await call("/send", { method: "POST", secret, body: {} })).status, 204, "the new connection stays open");
  await second.body!.cancel();
});

test("an unused link stops the program, and so does a long absence", { timeout: 10_000 }, async (t) => {
  const unused = await start(t, { linkTtlMs: 50 });
  assert.equal(await unused.server.closed, 2);
  await assert.rejects(unused.connect(unused.server.token));
  const left = await start(t, { idleStopMs: 50 });
  assert.equal((await left.connect(left.server.token)).status, 200);
  assert.equal(await left.server.closed, 0);
});

test("stopping with an open connection leaves nothing running", { timeout: 10_000 }, async (t) => {
  const { server, call, connect } = await start(t);
  const { secret } = (await (await connect(server.token)).json()) as { secret: string };
  await call("/events", { secret });
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timers();
  server.close();
  assert.equal(await server.closed, 0);
  assert.ok(timers() < before, "no timer is set again");
});
