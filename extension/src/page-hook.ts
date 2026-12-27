// Runs in the page's MAIN world, from the first Alt+C until the page is left: keeps the last console
// errors, uncaught exceptions, rejected promises and failed requests, for the note to come.
// The page must not see a difference: same arguments, same results, same exceptions, and none of its
// own getters or conversions run once more. Of a request, keeps only the method, the address, the
// status and the duration; reads its mode and its cancellation too. Never reads what the page sends.
// The last failed responses are held without being read (held-bodies.ts): only their type and their
// announced size are. Their text is read by excerpts(), which only answers to the key of the extension:
// on Alt+C the extension makes it and Chrome gives it to this script as an argument; before the page's
// own scripts, this script makes it. The page, which can call excerpts() too, does not have it.
// On a page that replaced fetch, it also notes when abort() is called.

import { BODY_MAX, EVENTS_MAX, RAW_MAX, cutText } from "../../src/core/page-events.ts";
import { browserOwn, holdBodies } from "./held-bodies.ts";
import { HOOK_KEY } from "./page-events.ts";
import { EXISTS, READS, readToken } from "./read-grant.ts";
import { alone, confuse, endedBy, UNREAD, type Abort, type Group } from "./running-calls.ts";

const STACK_LINES = 5;
/** As many as the responses that are held. */
const GRANTS_MAX = 5;
/** Of the text around this script (build.mjs): the argument of its function on Alt+C, a variable that it fills before the page's scripts. */
declare let markspotReadKey: number[] | undefined;

/** An event of the list, which the page can change, and the number that this script gave it: its response is held with that one. */
interface Kept { event: object; id: number }

/**
 * The number tells the extension which event it saw: another one can look the same. proof: only this script,
 * with the key, can write it for this number: the extension asks for no response of an event that the page made up.
 */
function keep(event: object): Kept {
  // Taken before the page sees the event: its own push() on the list could make another event, which gets the next number.
  const id = ++count;
  const kept = { ...event, id, proof: markspotReadKey && readToken(markspotReadKey, EXISTS, id, 0) };
  events.push(kept);
  if (events.length > EVENTS_MAX) events.shift();
  return { event: kept, id };
}
const keepText = (text: string): Kept => keep({ kind: "console", text: cutText(text, RAW_MAX) });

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
interface Sent { type: "fetch" | "xmlhttprequest"; method: string; url: string | null; start: number; end: number; signal: unknown; mode: unknown; status?: number; seen?: PerformanceResourceTiming; failed?: boolean }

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
/** Without its response: that one never goes into the events. at: when it started, for the steps of a recording only. The note does not keep it. */
function keepRequest({ method, url, start }: Sent, status: number | null, ms = performance.now() - start): Kept | undefined {
  if (url === null) return undefined;
  return keep({ kind: "request", method, url, status, ms: Math.round(ms), at: performance.timeOrigin + start });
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
  if (request) quietly(() => bodies?.called(request));
  const response = call() as Promise<Response>;
  if (!request) return response;
  // A rejection that the page does not catch is still reported, once.
  return response.then(
    (result) => {
      quietly(() => {
        const [status, url] = [responseStatus(result), request.url ?? responseUrl(result)];
        if (typeof status !== "number" || status < 400 || typeof url !== "string" || !url) return;
        const kept = keepRequest({ ...request, url: web(url) }, status);
        request.status = status;
        if (kept) bodies?.hold(kept.event, request, result, kept.id);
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
      const isFetch = entry.initiatorType === "fetch";
      if (isFetch) bodies?.finished(entry.name, entry.startTime, entry.decodedBodySize, entry.responseStatus);
      // Started before Alt+C: not ours to keep.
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
      const request: Sent = { type: "fetch", method: group?.method ?? "UNKNOWN", url: web(entry.name), start: entry.startTime, end: 0, signal: null, mode: group ? group.mode : UNREAD };
      const kept = status >= 400 && keepRequest(request, status, entry.duration);
      if (kept) bodies?.holdXhr(kept.event, null, kept.id); // its response is the page's: it only takes a place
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
let count = 0;
let bodies: ReturnType<typeof holdBodies> | undefined;

/** The number of the last reading that was let in: each one comes once. */
let lastReading = 0;

/**
 * The events, with the text of the failed responses that the person asked for; null, and nothing is read, otherwise.
 * reading: the number of this reading, higher than the last one. grants: for each event, its number and the four
 * numbers that only the extension, with the key, can compute for this event and this reading. Heard by the page,
 * they open nothing more: not another event, and not this reading again. Checked without a method of the page.
 */
async function excerpts(reading: unknown, grants: unknown): Promise<object[] | null> {
  const key = markspotReadKey;
  if (key === undefined || typeof reading !== "number" || reading !== reading >>> 0 || reading <= lastReading || typeof grants !== "object" || grants === null) return null;
  const list = grants as ArrayLike<ArrayLike<unknown> | null | undefined>;
  const granted: Record<number, true | undefined> = { __proto__: null } as never;
  let some = false;
  for (let i = 0; i < GRANTS_MAX && i < list.length; i++) {
    const grant = list[i];
    if (!grant) continue;
    // Each one is read once, before any comparison: a getter of the page would learn which number is right.
    const [id, a, b, c, d] = [grant[0], grant[1], grant[2], grant[3], grant[4]];
    if (typeof id !== "number" || id !== id >>> 0) continue;
    const token = readToken(key, READS, id, reading);
    if (a !== token[0] || b !== token[1] || c !== token[2] || d !== token[3]) continue;
    granted[id] = some = true;
  }
  if (!some) return null;
  lastReading = reading;
  // By the number that this script gave, kept with the response: the one on the event is the page's to change.
  const texts = await bodies?.read((number) => granted[number] === true);
  return events.map((event) => (texts?.has(event) ? { ...event, excerpt: texts.get(event) } : event));
}

function install(): void {
  // Only here, once: injected again in the same page, the script must not call a toString that the page replaced since.
  const own = browserOwn();
  /** A function of a type of the browser, or undefined: even the global is not read when the page put a getter there. */
  const ofType = (type: string, name: string): Function | undefined => own(window, type) && own(own(window, type)!.prototype, name);
  /** The same as native() for an excerpt, or undefined. */
  function untouched(type: string, name: string): ((self: unknown) => unknown) | undefined {
    const get = ofType(type, name);
    return get && ((self) => Reflect.apply(get, self, []));
  }
  /** For a listener that the page did not have before: its own addEventListener would be called once more. */
  const listen = ofType("EventTarget", "addEventListener");
  const xhrState = untouched("XMLHttpRequest", "readyState");
  const xhrType = untouched("XMLHttpRequest", "responseType");
  const loadedSize = untouched("ProgressEvent", "loaded");
  const objects = own(window, "Object") as typeof Object | undefined;
  const freeze = objects && own(objects, "freeze");
  /** Reflect.apply and Reflect.construct as browserOwn() checked them: the page's ones would see the key being made. */
  const run = own(Reflect, "apply") as typeof Reflect.apply | undefined;
  const make = own(Reflect, "construct") as typeof Reflect.construct | undefined;
  // head is null: the page's own scripts have not started.
  const hook = { events, fromLoad: document.head === null, excerpts };
  // Found by a plain name, on a property and an object that cannot change: the page cannot put its own excerpts() there to get the key.
  Object.defineProperty(window, HOOK_KEY, { value: freeze && run ? run(freeze, objects, [hook]) : hook, writable: false, configurable: false });
  quietly(() => (bodies = holdBodies(own)));
  // Nobody can read until all of this is sure.
  const given = markspotReadKey;
  markspotReadKey = undefined;
  quietly(() => {
    // With an object of the hook that the page could change, it would get the key when the extension reads: then nobody can read.
    if (!freeze || !run || !own(objects!, "defineProperty")) return;
    // On Alt+C the extension made the key and Chrome gave it to this script: no function of the page saw it.
    if (given !== undefined) return void (markspotReadKey = given);
    // Without one, the key is made here, and only before the page's own scripts: later, the functions that make it could be theirs.
    const [numbers, crypto, fill] = [own(window, "Uint32Array"), own(window, "crypto"), ofType("Crypto", "getRandomValues")];
    if (!hook.fromLoad || !make || !numbers || !crypto || !fill) return;
    const random = make(numbers, [8]) as Uint32Array;
    run(fill, run(crypto, window, []), [random]);
    markspotReadKey = [random[0]!, random[1]!, random[2]!, random[3]!, random[4]!, random[5]!, random[6]!, random[7]!];
  });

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

  const isNative = own(window, "fetch") !== undefined;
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
      bodies?.reopened(xhr);
      const known = opened.has(xhr);
      opened.set(xhr, null);
      opened.set(xhr, sent("xmlhttprequest", args[0], args[1]));
      if (known) return;
      // Opened again with the browser's open(), which the page kept from before Alt+C: another request, only its address will be known.
      // Not seen, its text could be the one of that other request: no excerpt.
      let watched = false;
      quietly(() => {
        if (!listen) return;
        Reflect.apply(listen, xhr, ["readystatechange", () => quietly(() => {
          if (xhrState?.(xhr) !== 1) return;
          bodies?.reopened(xhr);
          opened.set(xhr, sent("xmlhttprequest", undefined, {}));
        })]);
        watched = true;
      });
      for (const type of ["load", "error", "timeout"] as const) {
        xhr.addEventListener(type, (loaded) => quietly(() => {
          // Whatever was held from it is not its response any more.
          bodies?.reopened(xhr);
          const request = opened.get(xhr);
          const [status, url] = [peek(xhr, "status"), request?.url ?? xhrUrl(xhr)];
          if (!request) return;
          if (type !== "load") keepFailure(request);
          else if (typeof status === "number" && status >= 400 && typeof url === "string" && url) {
            const kept = keepRequest({ ...request, url: web(url) }, status);
            const readable = watched && xhrState && xhrType && loadedSize && ["", "text"].includes(xhrType(xhr) as string) && (loadedSize(loaded) as number) <= BODY_MAX;
            if (kept) bodies?.holdXhr(kept.event, readable ? xhr : null, kept.id);
          }
        }));
      }
    });
    return result;
  });
  wrap(proto, "send", (call, self) => {
    const xhr = self as XMLHttpRequest;
    const last = opened.get(xhr);
    // Already sent, and open again: by the browser's open(), and a listener of the page kept it from ours.
    if (last && last.end !== Infinity && xhrState?.(xhr) === 1) {
      bodies?.reopened(xhr);
      quietly(() => opened.set(xhr, sent("xmlhttprequest", undefined, {})));
    }
    const request = opened.get(xhr);
    if (request) {
      request.start = performance.now();
      quietly(() => note?.(request));
    }
    try {
      return call();
    } catch (error) {
      // A synchronous request has no error event: it throws. A call in the wrong state is not a failed request.
      quietly(() => void (request && peek(error, "name") === "NetworkError" && keepFailure(request)));
      // Sent twice: the first one goes on.
      if (last && peek(error, "name") === "InvalidStateError") opened.set(xhr, last);
      throw error;
    } finally {
      if (request) request.end = performance.now();
    }
  });
}

// The hook is there already: this script keeps no key, and gives none back.
if (HOOK_KEY in window) markspotReadKey = undefined;
else quietly(install);
