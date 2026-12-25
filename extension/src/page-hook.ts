// Runs in the page's MAIN world, from the first Alt+C until the page is left: keeps the last console
// errors, uncaught exceptions, rejected promises and failed requests, for the note to come.
// The page must not see a difference: same arguments, same results, same exceptions. Never reads a
// header or a body: only the method, the address and the status of a request.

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

/** Only the type of an object: an axios error holds the headers and the body of its request. */
function describe(value: unknown): string {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return String(value);
  if (!(value instanceof Error)) return Object.prototype.toString.call(value);
  const { name, message, stack } = value;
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

interface Sent { method: string; url: string; start: number }

function sent(method: unknown, input: unknown): Sent | null {
  const address = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : null;
  if (address === null) return null;
  const url = new URL(address, document.baseURI);
  if (!/^https?:$/.test(url.protocol)) return null;
  const long = url.href.length > RAW_MAX;
  return { method: String(method).toUpperCase(), url: long ? url.origin + url.pathname : url.href, start: performance.now() };
}
const keepRequest = ({ method, url, start }: Sent, status: number | null): void =>
  keep({ kind: "request", method, url, status, ms: Math.round(performance.now() - start) });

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

  wrap(window as unknown as Record<"fetch", Function>, "fetch", (call, _self, args) => {
    let request: Sent | null = null;
    quietly(() => {
      const [input, init] = args as Parameters<typeof fetch>;
      request = sent(init?.method ?? (input instanceof Request ? input.method : "GET"), input);
    });
    const response = call();
    if (!request || !(response instanceof Promise)) return response;
    const of: Sent = request;
    // The page gets the promise that follows ours: a rejection it does not catch is still reported, once.
    return response.then(
      (result: Response) => {
        quietly(() => void (result.status >= 400 && keepRequest(of, result.status)));
        return result;
      },
      (error: unknown) => {
        // Any other rejection is a request that the page itself cancelled.
        quietly(() => void (["TypeError", "TimeoutError"].includes((error as Error)?.name) && keepRequest(of, null)));
        throw error;
      },
    );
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
          if (request && (type !== "load" || xhr.status >= 400)) keepRequest(request, type === "load" ? xhr.status : null);
        }));
      }
    });
    return result;
  });
  wrap(proto, "send", (call, self) => {
    quietly(() => {
      const request = opened.get(self as XMLHttpRequest);
      if (request) request.start = performance.now();
    });
    return call();
  });
}

if (!(key in window)) quietly(install);
