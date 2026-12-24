// `markspot link`: the local program of another computer, reached by a link pasted in the
// "Setup" page. Same protocol as the native host (runHost), carried over HTTP:
//   POST /connect  the token of the link, once only, for a secret kept in memory
//   GET  /events   everything the host sends, one JSON message per line
//   POST /send     a request from the extension
// The server only listens on 127.0.0.1: a tunnel (ssh -L, or an https proxy) does the rest.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { MAX_FRAME_TO_HOST } from "../core/protocol.ts";
import { FrameDecoder } from "./host.ts";

export const LINK_TTL_MS = 10 * 60_000;
const IDLE_STOP_MS = 12 * 60 * 60_000;
const HEARTBEAT_MS = 15_000;

export interface LinkServerOptions {
  /** chrome-extension://<id>/: the only origin that gets an answer. */
  expectedOrigin: string;
  /** 0: a free port. */
  port: number;
  /** A new host per connection, on these streams. */
  run: (input: Readable, output: Writable) => Promise<number>;
  log?: (line: string) => void;
  linkTtlMs?: number;
  idleStopMs?: number;
}

export interface LinkServer {
  port: number;
  token: string;
  close(): void;
  /** The exit code: 0 after a connection, 2 if the link was not used in time. */
  closed: Promise<number>;
}

const newSecret = () => randomBytes(32).toString("base64url");

/** Constant time, different lengths included. */
function same(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** null if the body exceeds max. */
async function readBody(request: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function startLinkServer(options: LinkServerOptions): Promise<LinkServer> {
  const origin = options.expectedOrigin.replace(/\/$/, "");
  const log = options.log ?? (() => undefined);
  const token = newSecret();
  let tokenOpen = true;
  let secret: string | null = null;
  /** The current connection: only one, the last one wins (the browser may have lost the old one). */
  let current: { input: PassThrough; end(): void } | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let finish: (code: number) => void = () => undefined;
  const closed = new Promise<number>((resolve) => (finish = resolve));

  function stop(code: number): void {
    current?.end(); // restarts the timer: stop it after
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    finish(code);
  }
  function stopLater(): void {
    clearTimeout(timer);
    timer = setTimeout(() => stop(0), options.idleStopMs ?? IDLE_STOP_MS);
  }

  function events(response: ServerResponse): void {
    current?.end();
    clearTimeout(timer);
    response.writeHead(200, { "content-type": "application/x-ndjson", "x-accel-buffering": "no" });
    const input = new PassThrough();
    const output = new PassThrough();
    const decoder = new FrameDecoder();
    output.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) if (frame.ok && current === mine) response.write(`${JSON.stringify(frame.value)}\n`);
    });
    response.write("\n");
    const heartbeat = setInterval(() => response.write("\n"), HEARTBEAT_MS);
    const mine = {
      input,
      end() {
        if (current !== mine) return;
        current = null;
        clearInterval(heartbeat);
        input.end();
        response.end();
        log("browser disconnected");
        stopLater();
      },
    };
    current = mine;
    response.on("close", mine.end);
    log("browser connected");
    options.run(input, output).then(mine.end, (error: Error) => {
      log(error.message);
      mine.end();
    });
  }

  async function connect(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request, 1024);
    let given: unknown;
    try {
      given = (JSON.parse(body?.toString("utf8") ?? "") as { token?: unknown } | null)?.token;
    } catch {
      given = undefined;
    }
    if (!tokenOpen || typeof given !== "string" || !same(given, token)) {
      response.writeHead(401).end();
      return;
    }
    tokenOpen = false;
    secret = newSecret();
    stopLater();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ secret }));
  }

  async function send(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request, MAX_FRAME_TO_HOST);
    if (!body) {
      response.writeHead(413).end();
      return;
    }
    if (!current) {
      response.writeHead(409).end();
      return;
    }
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    current.input.write(Buffer.concat([header, body]));
    response.writeHead(204).end();
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // A web page, another site or an address opened by hand: nothing, even before the token.
    if (request.headers.origin !== origin) {
      response.writeHead(403, { "content-type": "text/plain" }).end("Paste this link in the Setup page of the Markspot extension.\n");
      return;
    }
    response.setHeader("access-control-allow-origin", origin);
    response.setHeader("vary", "origin");
    response.setHeader("cache-control", "no-store");
    if (request.method === "OPTIONS") {
      response.setHeader("access-control-allow-methods", "GET, POST");
      response.setHeader("access-control-allow-headers", "authorization, content-type");
      response.setHeader("access-control-allow-private-network", "true");
      response.writeHead(204).end();
      return;
    }
    const route = `${request.method} ${request.url}`;
    if (route === "POST /connect") return connect(request, response);
    if (secret === null || !same(request.headers.authorization ?? "", `Bearer ${secret}`)) response.writeHead(401).end();
    else if (route === "GET /events") events(response);
    else if (route === "POST /send") return send(request, response);
    else response.writeHead(404).end();
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", resolve);
  });
  timer = setTimeout(() => {
    tokenOpen = false;
    stop(2);
  }, options.linkTtlMs ?? LINK_TTL_MS);
  return { port: (server.address() as AddressInfo).port, token, close: () => stop(0), closed };
}
