// Runs in the page's MAIN world, from the first Alt+C until the page is left: keeps the last console
// errors, uncaught exceptions, rejected promises and failed requests, for the note to come.
// The page must not see a difference: same arguments, same results, same exceptions, and none of its
// own getters or conversions run once more. Never reads a header or a body: only the method, the
// address, the status and the cancellation of a request.

import { EVENTS_MAX, RAW_MAX, cutText } from "../../src/core/page-events.ts";
import { HOOK_KEY } from "./page-events.ts";

const STACK_LINES = 5;
const key = Symbol.for(HOOK_KEY);

function keep(event: object): void {
  events.push(event);
  if (events.length > EVENTS_MAX) events.shift();
}
const keepText = (text: string): void => keep({ kind: "console", text: cutText(text, RAW_MAX) });

/** Never throws into the page. */
function quietly(run: () => void): void {
  try {
    run();
  } catch {
    // an object booby-trapped by the page: no event
  }
}

/** The browser's own getter: it reads the object itself, whatever the page defined on it. */
function native(owner: object, name: string): (self: unknown) => unknown {
  const get = Object.getOwnPropertyDescriptor(owner, name)?.get;
  return (self) => {
    try {
      return get && Reflect.apply(get, self, []);
    } catch {
      return undefined; // not an object of this kind
    }
  };
}
const requestMethod = native(Request.prototype, "method");
const requestUrl = native(Request.prototype, "url");
const requestSignal = native(Request.prototype, "signal");
const urlHref = native(URL.prototype, "href");
const aborted = native(AbortSignal.prototype, "aborted");
const abortReason = native(AbortSignal.prototype, "reason");
/** Getters that run no code of the page. In Chrome, the stack of an error is one. */
const SAFE_GETTERS = new Set(
  ([[Response.prototype, "status"], [XMLHttpRequest.prototype, "status"], [DOMException.prototype, "name"], [DOMException.prototype, "message"], [new Error(), "stack"]] as const)
    .map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name)?.get),
);

const UNREAD = Symbol();
/** A property as fetch would find it, or UNREAD: a getter of the page may count its reads or change its answer. */
function peek(value: unknown, name: string): unknown {
  for (let owner = value; owner !== null && (typeof owner === "object" || typeof owner === "function"); owner = Object.getPrototypeOf(owner)) {
    const found = Object.getOwnPropertyDescriptor(owner, name);
    if (found) return "value" in found ? found.value : found.get && SAFE_GETTERS.has(found.get) ? Reflect.apply(found.get, value, []) : UNREAD;
  }
  return undefined;
}

/** Only the type of an object: an axios error holds the headers and the body of its request. */
function describe(value: unknown): string {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return String(value);
  if (!(value instanceof Error)) {
    const type = peek(peek(value, "constructor"), "name");
    return `[object ${typeof type === "string" && type ? type : "Object"}]`;
  }
  const [name, message, stack] = [peek(value, "name"), peek(value, "message"), peek(value, "stack")];
  const frames = typeof stack === "string" ? stack.split("\n").filter((line) => /^\s*at /.test(line)).slice(0, STACK_LINES) : [];
  return [[name, message].filter((part) => typeof part === "string" && part).join(": "), ...frames].join("\n");
}

/** The arguments of console.error, with the %s, %d… of the first one filled in. */
function describeAll(args: unknown[]): string {
  const rest = [...args];
  let first = "";
  if (rest.length > 1 && typeof rest[0] === "string") {
    first = (rest.shift() as string).replace(/%[sdifoOc%]/g, (mark) => {
      if (mark === "%%") return "%";
      if (rest.length === 0) return mark;
      const value = rest.shift();
      if (mark === "%c") return ""; // a style
      if (!"%d%i%f".includes(mark)) return describe(value);
      const number = typeof value === "string" || typeof value === "number" || typeof value === "bigint" ? Number(value) : NaN;
      return String(mark === "%f" ? number : Math.trunc(number));
    });
  }
  return [first, ...rest.map(describe)].filter(Boolean).join(" ");
}

interface Sent { method: string; url: string; start: number; signal: unknown }

function sent(method: unknown, input: unknown, signal?: unknown): Sent | null {
  const address = typeof input === "string" ? input : urlHref(input) ?? requestUrl(input);
  if (typeof address !== "string") return null; // reading it would convert an object of the page twice
  const url = new URL(address, document.baseURI);
  if (!/^https?:$/.test(url.protocol)) return null;
  const long = url.href.length > RAW_MAX;
  return { method: typeof method === "string" ? method.toUpperCase() : "UNKNOWN", url: long ? url.origin + url.pathname : url.href, start: performance.now(), signal };
}
const keepRequest = ({ method, url, start }: Sent, status: number | null, ms = performance.now() - start): void =>
  keep({ kind: "request", method, url, status, ms: Math.round(ms) });

/** Cancelled by the page through its signal, whatever the reason it gave. A timeout is a failure. */
const cancelled = ({ signal }: Sent): boolean =>
  signal === UNREAD || (aborted(signal) === true && peek(abortReason(signal), "name") !== "TimeoutError");

function fetchCall([input, init]: unknown[]): Sent | null {
  const [method, signal] = [peek(init, "method"), peek(init, "signal")];
  return sent(method === undefined ? requestMethod(input) ?? "GET" : method, input, signal === undefined ? requestSignal(input) : signal);
}

/** The browser's own fetch: nobody else holds its promise, so the page can get the one that follows it. */
function watchNativeFetch(call: () => unknown, request: Sent | null): unknown {
  const response = call() as Promise<Response>;
  if (!request) return response;
  // A rejection that the page does not catch is still reported, once.
  return response.then(
    (result) => {
      quietly(() => void (result.status >= 400 && keepRequest(request, result.status)));
      return result;
    },
    (error: unknown) => {
      quietly(() => void (["TypeError", "TimeoutError"].includes(peek(error, "name") as string) && !cancelled(request) && keepRequest(request, null)));
      throw error;
    },
  );
}

/**
 * A fetch that the page replaced before Alt+C (monitoring, mock): its promise may be shared or carry
 * methods, and listening to it would hide a rejection. The page keeps it untouched, and the browser's
 * own timings give the status. They do not tell a failure from an unreadable reply on another site:
 * without a status, only a request to this site counts.
 */
function watchTimings(): (request: Sent | null) => void {
  const calls: Sent[] = [];
  const bare = (url: string) => url.split("#", 1)[0];
  new PerformanceObserver((list) => quietly(() => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (entry.initiatorType !== "fetch") continue;
      const at = calls.findIndex((call) => bare(call.url) === bare(entry.name) && call.start <= entry.startTime);
      const call = at < 0 ? null : calls.splice(at, 1)[0]!;
      const { responseStatus: status } = entry as PerformanceResourceTiming & { responseStatus: number };
      if (status >= 400) keepRequest(call ?? { method: "UNKNOWN", url: entry.name, start: 0, signal: null }, status, entry.duration);
      else if (status === 0 && call && new URL(call.url).origin === location.origin && !cancelled(call)) keepRequest(call, null, entry.duration);
    }
  })).observe({ type: "resource" });
  return (request) => {
    if (request) calls.push(request);
    if (calls.length > EVENTS_MAX) calls.shift();
  };
}

/** Replaces a function of the page by one that calls it the same way. */
function wrap<K extends string>(owner: Record<K, Function>, name: K, apply: (call: () => unknown, self: unknown, args: unknown[]) => unknown): void {
  quietly(() => {
    owner[name] = new Proxy(owner[name], { apply: (target, self, args) => apply(() => Reflect.apply(target, self, args), self, args) });
  });
}

const events: object[] = [];

function install(): void {
  // head is null: the page's own scripts have not started.
  Object.defineProperty(window, key, { value: { events, fromLoad: document.head === null } });

  wrap(console as unknown as Record<"error", Function>, "error", (call, _self, args) => {
    quietly(() => keepText(describeAll(args)));
    return call();
  });
  // An image or a script that does not load sends a plain Event.
  addEventListener("error", (event) => {
    if (!(event instanceof ErrorEvent)) return;
    quietly(() => keepText(event.error ? describe(event.error) : `${event.message}\n    at ${event.filename}:${event.lineno}:${event.colno}`));
  }, true);
  addEventListener("unhandledrejection", (event) => quietly(() => keepText(`Unhandled rejection: ${describe(event.reason)}`)), true);

  // A bound function or a Proxy has no name here.
  const isNative = Function.prototype.toString.call(fetch) === "function fetch() { [native code] }";
  let note: ((request: Sent | null) => void) | undefined;
  if (!isNative) quietly(() => (note = watchTimings()));
  wrap(window as unknown as Record<"fetch", Function>, "fetch", (call, _self, args) => {
    let request: Sent | null = null;
    quietly(() => (request = fetchCall(args)));
    if (isNative) return watchNativeFetch(call, request);
    quietly(() => note?.(request));
    return call();
  });

  const opened = new WeakMap<XMLHttpRequest, Sent | null>();
  const proto = XMLHttpRequest.prototype as unknown as Record<"open" | "send", Function>;
  wrap(proto, "open", (call, self, args) => {
    const result = call();
    quietly(() => {
      const xhr = self as XMLHttpRequest;
      const known = opened.has(xhr);
      opened.set(xhr, null);
      opened.set(xhr, sent(args[0], args[1]));
      if (known) return;
      for (const type of ["load", "error", "timeout"] as const) {
        xhr.addEventListener(type, () => quietly(() => {
          const request = opened.get(xhr);
          const status = type === "load" ? peek(xhr, "status") : null;
          if (request && (status === null || (typeof status === "number" && status >= 400))) keepRequest(request, status);
        }));
      }
    });
    return result;
  });
  wrap(proto, "send", (call, self) => {
    const request = opened.get(self as XMLHttpRequest);
    if (request) request.start = performance.now();
    try {
      return call();
    } catch (error) {
      // A synchronous request has no error event: it throws. A call in the wrong state is not a failed request.
      quietly(() => void (request && peek(error, "name") === "NetworkError" && keepRequest(request, null)));
      throw error;
    }
  });
}

if (!(key in window)) quietly(install);
