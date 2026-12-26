// Runs in the page's MAIN world, from the first Alt+C until the page is left: keeps the last console
// errors, uncaught exceptions, rejected promises and failed requests, for the note to come.
// The page must not see a difference: same arguments, same results, same exceptions, and none of its
// own getters or conversions run once more. Never reads a header or a body: only the method, the
// address, the mode, the status and the cancellation of a request. On a page that replaced fetch, it
// also notes when abort() is called.

import { EVENTS_MAX, RAW_MAX, cutText } from "../../src/core/page-events.ts";
import { HOOK_KEY } from "./page-events.ts";
import { alone, confuse, endedBy, UNREAD, type Abort, type Group } from "./running-calls.ts";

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
const requestMode = native(Request.prototype, "mode");
const requestRedirect = native(Request.prototype, "redirect");
const controlled = native(AbortController.prototype, "signal");
const responseStatus = native(Response.prototype, "status");
const responseUrl = native(Response.prototype, "url");
const xhrUrl = native(XMLHttpRequest.prototype, "responseURL");
const urlHref = native(URL.prototype, "href");
const aborted = native(AbortSignal.prototype, "aborted");
const abortReason = native(AbortSignal.prototype, "reason");
/** Getters that run no code of the page. In Chrome, the stack of an error is one. */
const SAFE_GETTERS = new Set(
  ([[Response.prototype, "status"], [XMLHttpRequest.prototype, "status"], [DOMException.prototype, "name"], [DOMException.prototype, "message"], [new Error(), "stack"]] as const)
    .map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name)?.get),
);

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

/** url: null when only the browser knows it, the page gave an object that fetch or open() converts itself. */
interface Sent { type: "fetch" | "xmlhttprequest"; method: string; url: string | null; start: number; end: number; signal: unknown; mode: unknown; seen?: PerformanceResourceTiming; failed?: boolean }

/** An address as the note keeps it, or null: not the web (data:, blob:). */
function web(address: string): string | null {
  const url = new URL(address, document.baseURI);
  if (!/^https?:$/.test(url.protocol)) return null;
  return url.href.length > RAW_MAX ? url.origin + url.pathname : url.href;
}

function sent(type: Sent["type"], method: unknown, input: unknown, signal?: unknown, mode?: unknown): Sent | null {
  // Any other object, a function too, is converted by the browser: doing it here would run the page's code twice.
  const address = input === null || (typeof input !== "object" && typeof input !== "function") ? String(input) : urlHref(input) ?? requestUrl(input);
  const url = typeof address === "string" ? web(address) : null;
  if (typeof address === "string" && url === null) return null;
  return { type, method: typeof method === "string" ? method.toUpperCase() : "UNKNOWN", url, start: performance.now(), end: Infinity, signal, mode };
}
function keepRequest({ method, url, start }: Sent, status: number | null, ms = performance.now() - start): void {
  if (url !== null) keep({ kind: "request", method, url, status, ms: Math.round(ms) });
}

/** Cancelled by the page through its signal, whatever the reason it gave. A timeout is a failure. undefined: the signal could not be read, nobody knows. */
const cancelled = ({ signal }: Sent): boolean | undefined =>
  signal === UNREAD ? undefined : aborted(signal) === true && peek(abortReason(signal), "name") !== "TimeoutError";

/** A rejection of the browser's fetch that is a failed request. With an unread signal, only the browser's own network error is one: abort() rejects with what the page chose. */
function failure(error: unknown, request: Sent): boolean {
  const name = peek(error, "name");
  if (name !== "TypeError" && name !== "TimeoutError") return false;
  const stopped = cancelled(request);
  return stopped === undefined ? name === "TimeoutError" || peek(error, "message") === "Failed to fetch" : !stopped;
}

/** A request without a response: kept now, or when the browser's timing brings the address that is missing, before or after. */
function keepFailure(request: Sent): void {
  if (request.url === null && !request.seen) request.failed = true;
  else keepRequest({ ...request, url: request.url ?? web(request.seen!.name) }, null);
}

function fetchCall([input, init]: unknown[]): Sent | null {
  const own = (name: string, ofRequest: (self: unknown) => unknown, byDefault?: string) => {
    const value = peek(init, name);
    return value === undefined ? ofRequest(input) ?? byDefault : value;
  };
  // With redirect: "manual", a redirection is a reply that the page may not read, on its own site too.
  const redirect = own("redirect", requestRedirect);
  const mode = redirect === "manual" || redirect === UNREAD ? redirect : own("mode", requestMode, "cors");
  return sent("fetch", own("method", requestMethod, "GET"), input, own("signal", requestSignal), mode);
}

/** The browser's own fetch: nobody else holds its promise, so the page can get the one that follows it. */
function watchNativeFetch(call: () => unknown, request: Sent | null): unknown {
  const response = call() as Promise<Response>;
  if (!request) return response;
  // A rejection that the page does not catch is still reported, once.
  return response.then(
    (result) => {
      quietly(() => {
        const [status, url] = [responseStatus(result), request.url ?? responseUrl(result)];
        if (typeof status === "number" && status >= 400 && typeof url === "string" && url) keepRequest({ ...request, url: web(url) }, status);
      });
      return result;
    },
    (error: unknown) => {
      quietly(() => void (failure(error, request) && keepFailure(request)));
      throw error;
    },
  );
}

/**
 * The browser's own timings of each request: the address when the page gave an object that only the
 * browser converts, and everything when the page replaced fetch before Alt+C (monitoring, mock). Such a
 * fetch may share its promise or add methods to it, and listening to it would hide a rejection: the
 * page keeps it untouched, and the timing gives the status.
 * A timing has no method: it belongs to the call that was running when it started. When several
 * could be, they stay a group for good: the method is UNKNOWN unless they all share it.
 * A timing without a status is a failure, a cancellation or a reply that the page may not read
 * (no-cors on another site, a redirection that the page asked not to follow). A cancellation is a call
 * of abort() at the moment the request ended, on its signal, or on any when its signal could not be read.
 * Nothing tells the unreadable reply from a failure: a no-cors request to another site and a request
 * with redirect: "manual" are left out.
 */
function watchTimings(native: boolean): (request: Sent) => void {
  const calls = new Map<Sent, Group<Sent>>();
  /** The page's calls of abort(), on a site that replaced fetch. */
  const aborts: Abort[] = [];
  if (!native) {
    // A message comes back once the page's task is over: until then, the browser cannot end the request.
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      for (const abort of aborts) abort.freed = Math.min(abort.freed, performance.now());
    };
    wrap(AbortController.prototype as unknown as Record<"abort", Function>, "abort", (call, self) => {
      quietly(() => {
        aborts.push({ signal: controlled(self), at: performance.now(), freed: Infinity });
        if (aborts.length > EVENTS_MAX) aborts.shift();
        port2.postMessage(0);
      });
      return call();
    });
  }
  const installed = performance.now();
  const bare = (url: string) => url.split("#", 1)[0];
  const claim = (entry: PerformanceResourceTiming): { call: Sent; group: Group<Sent> } | null => {
    const at = entry.startTime;
    const own = entry.initiatorType === "fetch" ? native : true;
    // The browser's request starts inside the call. A fetch that the page replaced may start later.
    const levels: ((call: Sent, known: boolean) => boolean)[] = [(call) => call.start < at && at <= call.end, (call) => call.start <= at && at <= call.end];
    if (!own) levels.push((call, known) => known && call.start <= at);
    for (const level of levels) {
      for (const known of [true, false]) {
        const found = [...calls.keys()].filter((call) => call.type === entry.initiatorType && (known ? call.url !== null && bare(call.url) === bare(entry.name) : call.url === null) && level(call, known));
        if (found.length === 0) continue;
        // The timings to come of the others are no surer than this one.
        if (found.length > 1 && !own) confuse(calls, found);
        const call = found[0]!;
        const group = calls.get(call)!;
        calls.delete(call);
        return { call, group };
      }
    }
    return null;
  };
  new PerformanceObserver((list) => quietly(() => {
    for (const entry of list.getEntries() as (PerformanceResourceTiming & { responseStatus: number })[]) {
      // Started before Alt+C: not ours to keep.
      const isFetch = entry.initiatorType === "fetch";
      if ((!isFetch && entry.initiatorType !== "xmlhttprequest") || entry.startTime < installed) continue;
      const { call, group } = claim(entry) ?? {};
      const status = entry.responseStatus;
      if (native || !isFetch) {
        // The promise or the events tell the rest: only the address is missing.
        if (!call || call.url !== null || status !== 0) continue;
        if (call.failed) keepRequest({ ...call, url: web(entry.name) }, null, entry.duration);
        else call.seen = entry;
        continue;
      }
      const request: Sent = { type: "fetch", method: group?.method ?? "UNKNOWN", url: web(entry.name), start: 0, end: 0, signal: null, mode: group ? group.mode : UNREAD };
      if (status >= 400) keepRequest(request, status, entry.duration);
      if (status !== 0 || !group || request.url === null) continue;
      const stopped = group.calls.some((one) => {
        const state = cancelled(one);
        if (state === false) return false;
        const end = entry.startTime + entry.duration;
        const own = state ? aborts.filter((abort) => abort.signal === one.signal) : [];
        if ((own.length > 0 ? own : aborts).some((abort) => abort.at >= entry.startTime && endedBy(abort, end))) return true;
        // Its signal follows one or several others (new Request, AbortSignal.any), or belongs to a frame that is not
        // watched: an abort() after the end tidied up, and without one only the signal says so.
        return state === true && own.length === 0 && !aborts.some((abort) => abort.at > end);
      });
      const readable = request.mode !== "manual" && (new URL(request.url).origin === location.origin || (typeof request.mode === "string" && request.mode !== "no-cors"));
      if (!stopped && readable) keepRequest(request, null, entry.duration);
    }
  })).observe({ type: "resource" });
  return (request) => {
    calls.set(request, alone(request));
    if (calls.size > EVENTS_MAX) calls.delete(calls.keys().next().value!);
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
  let note: ((request: Sent) => void) | undefined;
  quietly(() => (note = watchTimings(isNative)));
  wrap(window as unknown as Record<"fetch", Function>, "fetch", (call, _self, args) => {
    let request: Sent | null = null;
    quietly(() => (request = fetchCall(args)));
    const known = request as Sent | null;
    if (known) quietly(() => note?.(known));
    try {
      return isNative ? watchNativeFetch(call, known) : call();
    } finally {
      if (known) known.end = performance.now();
    }
  });

  const opened = new WeakMap<XMLHttpRequest, Sent | null>();
  const proto = XMLHttpRequest.prototype as unknown as Record<"open" | "send", Function>;
  wrap(proto, "open", (call, self, args) => {
    const result = call();
    quietly(() => {
      const xhr = self as XMLHttpRequest;
      const known = opened.has(xhr);
      opened.set(xhr, null);
      opened.set(xhr, sent("xmlhttprequest", args[0], args[1]));
      if (known) return;
      for (const type of ["load", "error", "timeout"] as const) {
        xhr.addEventListener(type, () => quietly(() => {
          const request = opened.get(xhr);
          const [status, url] = [peek(xhr, "status"), request?.url ?? xhrUrl(xhr)];
          if (!request) return;
          if (type !== "load") keepFailure(request);
          else if (typeof status === "number" && status >= 400 && typeof url === "string" && url) keepRequest({ ...request, url: web(url) }, status);
        }));
      }
    });
    return result;
  });
  wrap(proto, "send", (call, self) => {
    const request = opened.get(self as XMLHttpRequest);
    if (request) {
      request.start = performance.now();
      quietly(() => note?.(request));
    }
    try {
      return call();
    } catch (error) {
      // A synchronous request has no error event: it throws. A call in the wrong state is not a failed request.
      quietly(() => void (request && peek(error, "name") === "NetworkError" && keepFailure(request)));
      throw error;
    } finally {
      if (request) request.end = performance.now();
    }
  });
}

if (!(key in window)) quietly(install);
