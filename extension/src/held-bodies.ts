// The responses of the last failed requests, for the excerpt that a note can show. They are held
// without being read: only read() reads them, once the person asks for it. The page keeps its own
// response, and nothing here throws or rejects into it.
// Tested in tests/unit/held-bodies.test.ts.

import { BODY_MAX } from "../../src/core/page-events.ts";

const HELD_MAX = 5;
/** The calls whose timing is still to come, those that left the held ones too: a timing could be theirs. Only their address and times stay. */
const PENDING_MAX = 50;
/** A held clone makes the browser take in the whole body, even one that the page left: not for longer, unless it ended. */
const HOLD_MS = 2000;
/** Even once it ended, says a timing: an address that the page fetched without the hook could have the same one. */
const ENDED_MS = 5 * 60_000;
const READ_MS = 500;
/** Plain text and JSON. The start of an HTML page is only markup, and an event stream never ends. */
const READABLE = /^\s*(?:text\/plain|application\/json|[^\s/;,]+\/[^\s/;,]+\+json)\s*(?:;|$)/i;

type Timer = ReturnType<typeof setTimeout>;
/** The address of a request (null: only the browser knows it), and when the page's call began and returned: the browser's timing starts in between. status: once known. */
export interface HeldCall { url: string | null; start: number; end: number; status?: number }
/** Calls that share timings: which one ended is only known once each of them has its own. gone: how many were forgotten, whose timings are awaited all the same. */
interface Group { calls: Set<Waiting>; ends: number; gone: number }
/** A call whose timing is to come. It forgets its response as soon as that one leaves the held ones. */
interface Waiting { call: HeldCall; group: Group; one?: Held | undefined }
interface Held {
  event: object;
  /** The number of the event when it was held, kept here: the page can change the one that it sees on the event. 0: no asking names it. */
  number: number;
  waiting?: Waiting | undefined;
  clone?: Response | undefined;
  xhr?: { request: XMLHttpRequest; status: number; url: string } | undefined;
  /** Set while the end of the response is not known. */
  timer?: Timer | undefined;
  /** Stops the reading that goes on. */
  stop?: (() => void) | undefined;
  /** Once read: "" when there is nothing to show. */
  text?: Promise<string> | undefined;
}

const bare = (url: string) => url.split("#", 1)[0];

/** Finds a method, the getter of a property, or a global: undefined when it must not be used. */
export type Find = (owner: object, name: string) => Function | undefined;
const anyFunction: Find = (owner, name) => {
  const found = Object.getOwnPropertyDescriptor(owner, name);
  const run: unknown = found?.get ?? found?.value;
  return typeof run === "function" ? run : undefined;
};
/** A function of Reflect as it is now, without running a getter that the page put there. */
const reflect = <K extends "apply" | "construct" | "getPrototypeOf">(name: K): (typeof Reflect)[K] => Object.getOwnPropertyDescriptor(Reflect, name)?.value as (typeof Reflect)[K];

/**
 * Only the browser's own, seen without running a getter of the page. A bound function or a Proxy has no name here.
 * Function.prototype.toString tells them apart, when it is the browser's own itself. The page's one is called
 * once, on itself, as it was before on fetch: replaced, or throwing, nothing passes for the browser's own.
 */
export function browserOwn(): Find {
  const [apply, construct] = [reflect("apply"), reflect("construct")];
  let text: Function | undefined;
  try {
    // A getter of the page is not run: no value.
    const found: unknown = Object.getOwnPropertyDescriptor(Function.prototype, "toString")?.value;
    const call: unknown = Object.getOwnPropertyDescriptor(Function.prototype, "call")?.value;
    const shows = (given: unknown, name: string): boolean => given === `function ${name}() { [native code] }`;
    if (typeof apply === "function" && typeof found === "function" && shows(apply(found, found, []), "toString")) {
      // A Reflect.apply or a Reflect.construct of the page would see all that is read and built with them, the
      // numbers of the reading key first. None answers for itself: Reflect.apply is asked through call, call
      // through Reflect.apply, and the others through both. Without all of them, nothing is the browser's own.
      const byCall = (run: unknown, name: string): boolean => typeof run === "function" && shows((found as { call(self: unknown): unknown }).call(run), name);
      const byApply = (run: unknown, name: string): boolean => typeof run === "function" && shows(apply(found, run, []), name);
      // A call of its own on toString would answer in the place of the browser's one.
      const sure =
        typeof call === "function" && Object.getOwnPropertyDescriptor(found, "call") === undefined && apply(reflect("getPrototypeOf"), Reflect, [found]) === Function.prototype &&
        byCall(apply, "apply") && byApply(call, "call") && byCall(found, "toString") && byCall(construct, "construct") && byApply(construct, "construct");
      if (sure) text = found;
    }
  } catch {
    // replaced by one that throws
  }
  return (owner, name) => {
    const run = text && anyFunction(owner, name);
    const shown: unknown = run && apply(text!, run, []);
    return shown === `function ${name}() { [native code] }` || shown === `function get ${name}() { [native code] }` ? run : undefined;
  };
}

/**
 * Takes the functions of the browser when it is called: what the page replaces later is not used. One
 * that find() refuses would run the page's code: then no response of that kind is touched.
 */
export function holdBodies(find: Find = anyFunction) {
  const [apply, construct, getPrototypeOf] = [reflect("apply"), reflect("construct"), reflect("getPrototypeOf")];
  const all = <T>(take: () => T): T | null => {
    try {
      return take();
    } catch {
      return null;
    }
  };
  const get = (owner: object, name: string): Function => {
    const run = find(owner, name);
    if (!run) throw new TypeError(name);
    return run;
  };
  const prototypeOf = (name: string): object => get(globalThis, name).prototype;
  const native = <R>(owner: object, name: string) => {
    const run = get(owner, name);
    return (self: unknown, ...args: unknown[]) => apply(run, self, args) as R;
  };
  const maker = <T>(name: string) => {
    const type = get(globalThis, name);
    return () => construct(type, []) as T;
  };
  const byteLength = () => native<number>(getPrototypeOf(prototypeOf("Uint8Array"))!, "byteLength");
  const ofFetch = all(() => {
    const [response, stream, reader] = [prototypeOf("Response"), prototypeOf("ReadableStream"), prototypeOf("ReadableStreamDefaultReader")];
    const now = native<number>(prototypeOf("Performance"), "now");
    const clock = native<Performance>(globalThis, "performance")(globalThis);
    const [start, stop] = [get(globalThis, "setTimeout"), get(globalThis, "clearTimeout")];
    return {
      cloneOf: native<Response>(response, "clone"),
      headersOf: native<Headers>(response, "headers"),
      bodyOf: native<ReadableStream<Uint8Array> | null>(response, "body"),
      header: native<string | null>(prototypeOf("Headers"), "get"),
      readerOf: native<ReadableStreamDefaultReader<Uint8Array>>(stream, "getReader"),
      cancelStream: native<Promise<void>>(stream, "cancel"),
      next: native<Promise<ReadableStreamReadResult<Uint8Array>>>(reader, "read"),
      cancelReader: native<Promise<void>>(reader, "cancel"),
      newDecoder: maker<TextDecoder>("TextDecoder"),
      decode: native<string>(prototypeOf("TextDecoder"), "decode"),
      sizeOf: byteLength(),
      now: () => now(clock),
      startTimer: (run: () => void, ms: number) => apply(start, undefined, [run, ms]) as Timer,
      stopTimer: (timer: Timer) => apply(stop, undefined, [timer]),
    };
  });
  const ofXhr = all(() => ({
    header: native<string | null>(prototypeOf("XMLHttpRequest"), "getResponseHeader"),
    textOf: native<string>(prototypeOf("XMLHttpRequest"), "responseText"),
    stateOf: native<number>(prototypeOf("XMLHttpRequest"), "readyState"),
    statusOf: native<number>(prototypeOf("XMLHttpRequest"), "status"),
    urlOf: native<string>(prototypeOf("XMLHttpRequest"), "responseURL"),
    newEncoder: maker<TextEncoder>("TextEncoder"),
    encode: native<Uint8Array>(prototypeOf("TextEncoder"), "encode"),
    sizeOf: byteLength(),
  }));

  const held: Held[] = [];
  const pending = new Set<Waiting>();
  /** The latest end of the calls that pending forgot: a timing that starts before could be theirs. */
  let forgotten = -Infinity;

  /** Runs even when it fails: the page may have cancelled or broken the stream first. */
  async function quietly(run: () => unknown): Promise<void> {
    try {
      await run();
    } catch {
      // nothing left to cancel
    }
  }

  function wait(call: HeldCall): Waiting {
    const waiting: Waiting = { call, group: { calls: new Set(), ends: 0, gone: 0 } };
    waiting.group.calls.add(waiting);
    pending.add(waiting);
    if (pending.size > PENDING_MAX) {
      const oldest = [...pending][0]!;
      pending.delete(oldest);
      oldest.group.calls.delete(oldest);
      oldest.group.gone++;
      if (oldest.call.end > forgotten) forgotten = oldest.call.end;
    }
    return waiting;
  }

  const admitted = (get: (name: string) => string | null): boolean => READABLE.test(get("content-type") ?? "") && !(Number(get("content-length")) > BODY_MAX);

  /** Without a timer, calls nothing: a page that replaced clearTimeout before would see it. */
  function endTimer(one: Held): void {
    if (one.timer !== undefined) ofFetch!.stopTimer(one.timer);
    one.timer = undefined;
  }

  function release(one: Held): void {
    const { clone, stop } = one;
    endTimer(one);
    stop?.();
    one.clone = one.xhr = undefined;
    if (clone) void quietly(() => {
      const body = ofFetch!.bodyOf(clone);
      return body && ofFetch!.cancelStream(body);
    });
  }

  function add(one: Held): void {
    held.push(one);
    if (held.length <= HELD_MAX) return;
    const out = held.shift()!;
    release(out);
    // Nothing keeps what it read, nor the event: its call only waits for its timing.
    if (out.waiting) out.waiting.one = undefined;
    out.text = out.waiting = undefined;
  }

  /** The whole text, or "": cut, it could show half a secret. */
  async function readClone(one: Held, clone: Response): Promise<string> {
    const { bodyOf, readerOf, cancelReader, next, newDecoder, decode, sizeOf, now, startTimer, stopTimer } = ofFetch!;
    let timer: Timer | undefined;
    try {
      const body = bodyOf(clone);
      if (!body) return "";
      const reader = readerOf(body);
      let stopped = false;
      // Cancelling ends the read() that waits, as if the body were over.
      const stop = (one.stop = () => {
        stopped = true;
        void quietly(() => cancelReader(reader));
      });
      timer = startTimer(stop, READ_MS);
      // A busy page runs the timer late.
      const until = now() + READ_MS;
      const decoder = newDecoder();
      let [text, size] = ["", 0];
      while (true) {
        const { done, value } = await next(reader);
        if (stopped) return "";
        if (now() < until) {
          if (done) return text + decode(decoder);
          size += sizeOf(value);
          if (size <= BODY_MAX) {
            text += decode(decoder, value, { stream: true });
            continue;
          }
        }
        stop();
        return "";
      }
    } catch {
      return ""; // the request was cut, or the page cancelled it
    } finally {
      if (timer !== undefined) stopTimer(timer);
      one.stop = undefined;
    }
  }

  /** Throws nothing: a responseType other than text has no text to read. */
  function readXhr({ request, status, url }: NonNullable<Held["xhr"]>): string {
    try {
      const { textOf, stateOf, statusOf, urlOf, header, sizeOf, encode, newEncoder } = ofXhr!;
      // The page may have sent it again unseen: the text would be the one of another response.
      if (stateOf(request) !== 4 || statusOf(request) !== status || urlOf(request) !== url || !admitted((name) => header(request, name))) return "";
      const text = textOf(request);
      return text.length <= BODY_MAX && sizeOf(encode(newEncoder(), text)) <= BODY_MAX ? text : "";
    } catch {
      return "";
    }
  }

  async function readOne(one: Held): Promise<string> {
    const { clone, xhr } = one;
    endTimer(one);
    one.clone = one.xhr = undefined;
    return clone ? readClone(one, clone) : xhr ? readXhr(xhr) : "";
  }

  return {
    /** A fetch begins, failed or not in the end: its timing could be taken for the one of another call. */
    called(call: HeldCall): void {
      wait(call);
    },

    /** A failed fetch, before the page gets its response. null: a response that must not be touched, which still takes its place. */
    hold(event: object, call: HeldCall, response: Response | null, number = 0): void {
      const one: Held = { event, number };
      one.waiting = [...pending].find((waiting) => waiting.call === call) ?? wait(call);
      one.waiting.one = one;
      try {
        if (response && ofFetch) {
          const headers = ofFetch.headersOf(response);
          if (admitted((name) => ofFetch.header(headers, name))) {
            one.clone = ofFetch.cloneOf(response);
            one.timer = ofFetch.startTimer(() => release(one), HOLD_MS);
          }
        }
      } catch {
        // already read, or not a response of the browser
      }
      add(one);
    },

    /** A failed XMLHttpRequest, once loaded: it keeps its own text. null: a request without a text to show, which still takes its place. */
    holdXhr(event: object, xhr: XMLHttpRequest | null, number = 0): void {
      const one: Held = { event, number };
      try {
        if (xhr && ofXhr && admitted((name) => ofXhr.header(xhr, name))) one.xhr = { request: xhr, status: ofXhr.statusOf(xhr), url: ofXhr.urlOf(xhr) };
      } catch {
        // not a request of the browser
      }
      add(one);
    },

    /** The page opened or sent it again: the text to come is the one of another request. */
    reopened(xhr: XMLHttpRequest): void {
      for (const one of held) if (one.xhr?.request === xhr) release(one);
    },

    /** A request ended, says the browser's timing. Calls that it does not tell apart keep their delay until all of them ended. */
    finished(url: string, start: number, size: number, status: number): void {
      const found = [...pending].filter(({ call }) => (call.url === null || bare(call.url) === bare(url)) && (call.status ?? status) === status && call.start <= start && start <= call.end);
      if (size > BODY_MAX) for (const { one } of found) if (one) release(one);
      // It could be the timing of a forgotten call: it ends none of the others.
      if (start <= forgotten) return;
      const groups = new Set(found.map(({ group }) => group));
      const merged: Group = { calls: new Set([...groups].flatMap(({ calls }) => [...calls])), ends: 1, gone: 0 };
      for (const { ends, gone } of groups) [merged.ends, merged.gone] = [merged.ends + ends, merged.gone + gone];
      for (const waiting of merged.calls) {
        waiting.group = merged;
        if (merged.ends < merged.calls.size + merged.gone) continue;
        pending.delete(waiting);
        const { one } = waiting;
        if (!one) continue;
        one.waiting = undefined;
        // Converting an address runs code of the page, which may fetch without the hook: any timing could be that one's.
        if (waiting.call.url === null || !one.clone) continue;
        endTimer(one);
        one.timer = ofFetch!.startTimer(() => release(one), ENDED_MS);
      }
    },

    /** The text of each event that has one, as received: it is not masked yet. only: the numbers, given when they were held, of the responses that may be read; no other one is. */
    async read(only?: (number: number) => boolean): Promise<Map<object, string>> {
      // All of them start now, and none rejects. Chosen without a method of a list, which the page may have replaced.
      const reading: { one: Held; text: Promise<string> }[] = [];
      for (let i = 0; i < held.length; i++) {
        const one = held[i]!;
        if (!only || (one.number !== 0 && only(one.number) === true)) reading[reading.length] = { one, text: (one.text ??= readOne(one)) };
      }
      const read: { one: Held; text: string }[] = [];
      for (const { one, text } of reading) read.push({ one, text: await text });
      const texts = new Map<object, string>();
      // One that left in the meantime is not among the last ones any more.
      for (const { one, text } of read) if (text && held.includes(one)) texts.set(one.event, text);
      return texts;
    },
  };
}
