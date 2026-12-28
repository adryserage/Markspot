import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { browserOwn, holdBodies } from "../../extension/src/held-bodies.ts";
import { BODY_MAX } from "../../src/core/page-events.ts";

class FakeXhr {
  headers: Record<string, string>;
  text: string | null;
  readyState = 4;
  status = 422;
  responseURL = "https://site.test/api";
  reads = 0;
  constructor(text: string | null, headers: Record<string, string> = { "content-type": "application/json" }) {
    this.text = text;
    this.headers = headers;
  }
  getResponseHeader(name: string): string | null {
    return this.headers[name] ?? null;
  }
  get responseText(): string {
    this.reads++;
    if (this.text === null) throw new DOMException("responseType is json", "InvalidStateError");
    return this.text;
  }
}
// In a browser they are getters of the prototype: they read the fields of each request.
for (const name of ["readyState", "status", "responseURL"] as const) {
  Object.defineProperty(FakeXhr.prototype, name, { get(this: FakeXhr) { return Object.getOwnPropertyDescriptor(this, name)!.value as unknown; } });
}
(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
const xhrOf = (fake: FakeXhr) => fake as unknown as XMLHttpRequest;

const JSON_TYPE = { "content-type": "application/json" };
const call = (start = 0, url = "https://site.test/api") => ({ url, start, end: start + 1 });
const failed = (body: BodyInit | null, headers: Record<string, string> = JSON_TYPE) => new Response(body, { status: 422, headers });
const bytes = (text: string) => new TextEncoder().encode(text);

/** A body that the test feeds, and whether its source was cancelled. */
function source(type?: "bytes") {
  let controller!: ReadableStreamController<Uint8Array>;
  const state = { cancelled: false };
  const body = new ReadableStream({
    ...(type && { type }),
    start: (given: ReadableStreamController<Uint8Array>) => void (controller = given),
    cancel: () => void (state.cancelled = true),
  } as unknown as UnderlyingDefaultSource<Uint8Array>);
  return { body, state, push: (chunk: Uint8Array) => controller.enqueue(chunk as Uint8Array<ArrayBuffer>), close: () => controller.close(), fail: () => controller.error(new TypeError("network error")) };
}

/** The clones that are made, as only the held bodies see them. */
function spy(t: TestContext) {
  const clones: Response[] = [];
  const own = Response.prototype.clone;
  t.mock.method(Response.prototype, "clone", function (this: Response) {
    const clone = own.call(this);
    clones.push(clone);
    return clone;
  });
  return { clones, bodies: holdBodies() };
}
/** Fake timers, taken by the held bodies that are made after. */
const withTimers = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout"] });
const settle = async () => {
  for (let i = 0; i < 5; i++) await turn();
};

const rejections: unknown[] = [];
process.on("unhandledRejection", (error) => rejections.push(error));
test.afterEach(async () => {
  await settle();
  assert.deepEqual(rejections.splice(0), [], "no rejection is left alone");
});

test("a response is held without being read, then read once and kept", async (t) => {
  const { clones, bodies } = spy(t);
  const event = {};
  const response = failed('{"error":"é"}');
  bodies.hold(event, call(), response);
  await settle();
  assert.equal(clones.length, 1);
  assert.equal(clones[0]!.bodyUsed, false);
  assert.equal(clones[0]!.body!.locked, false);
  // Two readers at once, then the second opening of the box.
  const [first, second] = await Promise.all([bodies.read(), bodies.read()]);
  assert.deepEqual([...first], [[event, '{"error":"é"}']]);
  assert.deepEqual(second, first);
  assert.equal(clones[0]!.bodyUsed, true);
  assert.deepEqual(await bodies.read(), first);
  assert.equal(await response.text(), '{"error":"é"}');
});

test("the page gets the same bytes, before and after the read", async () => {
  const sent = Uint8Array.from({ length: BODY_MAX * 3 }, (_, i) => (i * 7) % 256);
  for (const size of [0, 10, BODY_MAX, sent.length]) {
    for (const early of [true, false]) {
      const bodies = holdBodies();
      const response = failed(sent.slice(0, size));
      bodies.hold({}, call(), response);
      if (early) await bodies.read();
      assert.equal(response.bodyUsed, false);
      const got = new Uint8Array(await response.arrayBuffer());
      assert.ok(Buffer.from(got).equals(sent.subarray(0, size)), `${size} bytes, read ${early ? "before" : "after"}`);
      if (!early) await bodies.read();
    }
  }
});

test("the page reads a stream as it comes while it is held and read", async () => {
  const bodies = holdBodies();
  const { body, push, close } = source();
  const response = failed(body);
  bodies.hold({}, call(), response);
  const reader = response.body!.getReader();
  push(bytes("one"));
  assert.deepEqual((await reader.read()).value, bytes("one"));
  const reading = bodies.read();
  push(bytes("two"));
  assert.deepEqual((await reader.read()).value, bytes("two"));
  close();
  assert.equal((await reader.read()).done, true);
  assert.deepEqual([...(await reading).values()], ["onetwo"]);
});

test("only plain text and JSON are held", async (t) => {
  const { clones, bodies } = spy(t);
  const read = async (type: string | null) => {
    const event = {};
    bodies.hold(event, call(), failed(bytes("x"), type === null ? {} : { "content-type": type }));
    return (await bodies.read()).has(event);
  };
  for (const type of ["text/plain", "TEXT/Plain; charset=utf-8", "application/json", "application/json;charset=UTF-8", "Application/Problem+JSON", "model/gltf+json ; a=b"]) assert.equal(await read(type), true, type);
  const held = clones.length;
  for (const type of [null, "", "text/html", "text/event-stream", "application/jsonp", "application/json-seq", "text/plainer", "application/octet-stream", "text/html; a=application/json", "text/html, a/b+json"]) assert.equal(await read(type), false, String(type));
  assert.equal(clones.length, held, "the others are not even cloned");
});

test("a sixth response releases the first, and one that is not admitted takes a place", async (t) => {
  const { clones, bodies } = spy(t);
  const events = Array.from({ length: 6 }, (_, i) => ({ i }));
  const first = source();
  const response = failed(first.body);
  bodies.hold(events[0]!, call(), response);
  void response.body!.cancel(); // the page leaves its own: the source waits for the clone
  for (const event of events.slice(1, 5)) bodies.hold(event, call(), failed(`${event.i}`));
  await settle();
  assert.equal(first.state.cancelled, false);
  bodies.hold(events[5]!, call(), failed("<html>", { "content-type": "text/html" }));
  await settle();
  assert.equal(first.state.cancelled, true);
  assert.equal(clones.length, 5);
  assert.deepEqual([...(await bodies.read())], events.slice(1, 5).map((event) => [event, `${event.i}`]));
  for (let i = 0; i < 5; i++) bodies.hold({}, call(), null);
  assert.equal((await bodies.read()).size, 0);
});

test("a stream without end is released after the delay, for the page too when it left", async (t) => {
  withTimers(t);
  for (const leaves of [true, false]) {
    const { clones, bodies } = spy(t);
    const { body, state, push } = source();
    const response = failed(body);
    bodies.hold({}, call(), response);
    if (leaves) void response.body!.cancel();
    push(bytes("a"));
    t.mock.timers.tick(1999);
    await settle();
    assert.equal(clones[0]!.bodyUsed, false);
    assert.equal(state.cancelled, false);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(clones[0]!.bodyUsed, true, "released");
    assert.equal(state.cancelled, leaves, "the page that stays keeps its stream");
    if (!leaves) {
      const reader = response.body!.getReader();
      push(bytes("b"));
      assert.deepEqual([(await reader.read()).value, (await reader.read()).value], [bytes("a"), bytes("b")]);
    }
    assert.equal((await bodies.read()).size, 0);
    t.mock.restoreAll();
  }
});

test("a response whose end the browser announced stays, unless it is too large", async (t) => {
  withTimers(t);
  const bodies = holdBodies();
  const [ended, large, other, later] = [{ ended: 1 }, { large: 1 }, { other: 1 }, { later: 1 }];
  bodies.hold(ended, call(0, "https://site.test/api#top"), failed("ended"));
  bodies.hold(large, call(10), failed("large"));
  bodies.hold(other, call(20, "https://site.test/other"), failed("other"));
  bodies.hold(later, call(30), failed("later"));
  bodies.finished("https://site.test/api", 0.5, BODY_MAX, 422);
  bodies.finished("https://site.test/api", 10.5, BODY_MAX + 1, 422);
  bodies.finished("https://site.test/api", 20.5, 5, 422); // another address
  bodies.finished("https://site.test/api", 29, 5, 422); // before the call
  t.mock.timers.tick(2000);
  assert.deepEqual([...(await bodies.read())], [[ended, "ended"]]);
});

test("two calls that a timing does not tell apart wait for both timings", async (t) => {
  withTimers(t);
  for (const timings of [1, 2]) {
    const bodies = holdBodies();
    bodies.hold({}, call(), failed("a"));
    bodies.hold({}, call(), failed("b"));
    for (let i = 0; i < timings; i++) bodies.finished(call().url, 0.5, 1, 422);
    t.mock.timers.tick(2000);
    assert.equal((await bodies.read()).size, timings === 2 ? 2 : 0);
  }
});

test("the timings of other calls do not end a stream that they could belong to", async (t) => {
  withTimers(t);
  for (const [timings, kept] of [[[2, 6], 0], [[2, 2, 6], 3]] as const) {
    const bodies = holdBodies();
    const { body, state } = source();
    const response = failed(body);
    bodies.hold({}, { ...call(), end: 10 }, response);
    void response.body!.cancel();
    bodies.hold({}, { ...call(2), end: 4 }, failed("a"));
    bodies.hold({}, { ...call(6), end: 8 }, failed("b"));
    for (const at of timings) bodies.finished(call().url, at, 1, 422);
    t.mock.timers.tick(2000);
    await settle();
    assert.equal(state.cancelled, kept === 0, `${timings}`);
  }
  const bodies = holdBodies();
  const { body, state } = source();
  bodies.hold({}, { ...call(), end: 10 }, null); // never cloned, its timing comes all the same
  const response = failed(body);
  bodies.hold({}, { ...call(), end: 10 }, response);
  void response.body!.cancel();
  bodies.finished(call().url, 5, 1, 422);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(state.cancelled, true);
});

test("the timing of a call that succeeds does not end the stream of another one, whoever knows its address", async (t) => {
  withTimers(t);
  for (const url of [call().url, null]) {
    for (const timings of [1, 2]) {
      const bodies = holdBodies();
      const [good, bad] = [{ ...call(), url }, call()];
      bodies.called(good);
      bodies.called(bad);
      const { body, state } = source();
      const response = failed(body);
      bodies.hold({}, bad, response);
      void response.body!.cancel();
      for (let i = 0; i < timings; i++) bodies.finished(call().url, 0.5, 1, 422);
      t.mock.timers.tick(2000);
      await settle();
      assert.equal(state.cancelled, timings === 1, `${url} ${timings}`);
    }
  }
  // Told when it begins, then held: one call, one timing.
  const bodies = holdBodies();
  const alone = call();
  bodies.called(alone);
  bodies.hold({}, alone, failed("text"));
  bodies.finished(call().url, 0.5, 1, 422);
  t.mock.timers.tick(2000);
  assert.deepEqual([...(await bodies.read()).values()], ["text"]);
});

test("no timing takes the release away: not for an address that only the browser knows, nor for good", async (t) => {
  withTimers(t);
  for (const [url, status, ms] of [[null, 422, 2000], [call().url, 200, 2000], [call().url, 422, 5 * 60_000]] as const) {
    const bodies = holdBodies();
    const { body, state } = source();
    const own = { ...call(), url, status: 422 };
    bodies.called(own);
    const response = failed(body);
    bodies.hold({}, own, response);
    void response.body!.cancel();
    bodies.finished(call().url, 0.5, 1, status); // of another fetch, that the hook did not see
    t.mock.timers.tick(ms - 1);
    await settle();
    assert.equal(state.cancelled, false);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(state.cancelled, true, `${url} ${status}`);
  }
});

test("an XMLHttpRequest without a text to show takes a place", async () => {
  const bodies = holdBodies();
  bodies.holdXhr({}, xhrOf(new FakeXhr("first")));
  for (let i = 0; i < 4; i++) bodies.holdXhr({}, null);
  assert.deepEqual([...(await bodies.read()).values()], ["first"]);
  bodies.holdXhr({}, null);
  assert.equal((await bodies.read()).size, 0);
});

test("the timing of a call that was forgotten does not end a stream", async (t) => {
  withTimers(t);
  const bodies = holdBodies();
  const { body, state } = source();
  bodies.hold({}, { ...call(2), end: 3 }, null); // never cloned, forgotten at the 51st call
  for (let i = 0; i < 49; i++) bodies.hold({}, call(0, "https://site.test/other"), null);
  const response = failed(body);
  bodies.hold({}, { ...call(), end: 10 }, response);
  void response.body!.cancel();
  bodies.finished(call().url, 2, 1, 422); // the timing of the first call
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(state.cancelled, true);
  // A call that began after the forgotten ones is still told apart.
  const later = {};
  bodies.hold(later, call(20), failed("later"));
  bodies.finished(call().url, 20.5, 1, 422);
  t.mock.timers.tick(2000);
  assert.deepEqual([...(await bodies.read())], [[later, "later"]]);
});

test("a response that left is not kept, read or not, while its timing is awaited", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const bodies = holdBodies();
  const kept = new Set<WeakRef<object>>();
  const hold = (body: string | null) => {
    const event = {};
    kept.add(new WeakRef(event));
    bodies.hold(event, call(), body === null ? null : failed(body));
  };
  hold("read");
  await bodies.read();
  hold("not read");
  hold(null);
  for (let i = 0; i < 5; i++) bodies.hold({}, call(), null);
  await settle();
  collect();
  assert.deepEqual([...kept].map((ref) => ref.deref()), [undefined, undefined, undefined]);
});

test("random timings: a call that did not end is always released", async (t) => {
  withTimers(t);
  let seed = 141;
  const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  for (let round = 0; round < 300; round++) {
    const bodies = holdBodies();
    const calls = Array.from({ length: 2 + random(6) }, () => {
      const start = random(10);
      return { url: call().url, start, end: start + random(10), endless: random(3) === 0, ...source() };
    });
    // One round in two, more calls wait for a timing than are remembered: the first ones are forgotten.
    const crowd = round % 2 ? random(60) : 0;
    const crowded = random(calls.length);
    for (const [i, one] of calls.entries()) {
      // One in four is not cloned: its timing comes all the same.
      const response = random(4) ? failed(one.body) : null;
      if (!response) one.endless = false;
      bodies.hold({}, one, response);
      void response?.body!.cancel();
      if (i === crowded) for (let other = 0; other < crowd; other++) bodies.hold({}, call(random(20), "https://site.test/other"), null);
    }
    for (const { start, end, endless } of calls) if (!endless) bodies.finished(call().url, start + random(end - start + 1), 1, 422);
    t.mock.timers.tick(2000);
    await settle();
    for (const { endless, state } of calls) if (endless) assert.equal(state.cancelled, true, `round ${round}`);
  }
});

test("a response that leaves while it is read is cancelled, and gives nothing", async () => {
  for (const ends of [true, false]) {
    const bodies = holdBodies();
    const { body, state, push, close } = source();
    const response = failed(body);
    const [event, last] = [{ first: 1 }, { last: 1 }];
    bodies.hold(event, call(), response);
    push(bytes("first half"));
    if (!ends) void response.body!.cancel();
    bodies.hold(last, call(), failed("last"));
    const reading = bodies.read();
    await settle();
    for (let i = 0; i < 4; i++) bodies.hold({}, call(), null);
    await settle();
    if (ends) {
      push(bytes(", second half"));
      close();
      assert.equal(await response.text(), "first half, second half");
    } else assert.equal(state.cancelled, true);
    assert.deepEqual([...(await reading)], [[last, "last"]]);
  }
});

test("a response read whole gives nothing when it leaves before the others are read", async () => {
  const bodies = holdBodies();
  const { body, push, close } = source();
  const last = {};
  bodies.hold({}, call(), failed("first"));
  bodies.hold(last, call(), failed(body));
  const reading = bodies.read();
  await settle();
  for (let i = 0; i < 4; i++) bodies.hold({}, call(), null);
  push(bytes("last"));
  close();
  assert.deepEqual([...(await reading)], [[last, "last"]]);
});

test("a page too busy for the timer does not lengthen the reading", async () => {
  const bodies = holdBodies();
  const response = failed("short");
  bodies.hold({}, call(), response);
  const reading = bodies.read();
  const until = performance.now() + 550;
  while (performance.now() < until);
  assert.equal((await reading).size, 0);
  assert.equal(await response.text(), "short");
});

test("a body over the limit gives nothing, and one at the limit is whole", async (t) => {
  const { clones, bodies } = spy(t);
  const [declared, whole, over] = [{ declared: 1 }, { whole: 1 }, { over: 1 }];
  bodies.hold(declared, call(), failed("small", { ...JSON_TYPE, "content-length": `${BODY_MAX + 1}` }));
  assert.equal(clones.length, 0, "a length over the limit: no clone");
  bodies.hold(whole, call(), failed("a".repeat(BODY_MAX), { ...JSON_TYPE, "content-length": `${BODY_MAX}` }));
  // Fewer characters than the limit, more bytes.
  const long = failed("é".repeat(BODY_MAX / 2 + 1));
  bodies.hold(over, call(), long);
  assert.deepEqual([...(await bodies.read())], [[whole, "a".repeat(BODY_MAX)]]);
  assert.equal((await long.text()).length, BODY_MAX / 2 + 1);
});

test("a body that is slow, cut, cancelled or already read gives nothing", async (t) => {
  withTimers(t);
  const bodies = holdBodies();
  const [slow, cut, left] = [source(), source(), source()];
  const [slowPage, cutPage, leftPage] = [slow, cut, left].map(({ body }) => failed(body));
  bodies.hold({}, call(), slowPage!);
  bodies.hold({}, call(), cutPage!);
  const used = failed("used");
  await used.text();
  bodies.hold({}, call(), used);
  await leftPage!.body!.cancel(); // before it is held
  bodies.hold({}, call(), leftPage!);
  bodies.hold({}, call(), failed(null));
  slow.push(bytes("half of a sec"));
  cut.push(bytes("half"));
  await settle();
  const reading = bodies.read();
  await settle();
  cut.fail();
  t.mock.timers.tick(499);
  await settle();
  slow.push(bytes("ret"));
  await settle();
  t.mock.timers.tick(1);
  assert.equal((await reading).size, 0);
  slow.close();
  assert.equal((await bodies.read()).size, 0, "not read again");
  assert.equal(await slowPage!.text(), "half of a secret", "the page has it all");
  await assert.rejects(cutPage!.text());
  await assert.rejects(used.text());
});

test("a request cut while it is held gives nothing, whether it is read or released", async (t) => {
  withTimers(t);
  for (const read of [true, false]) {
    const bodies = holdBodies();
    const { body, push, fail } = source();
    const response = failed(body);
    bodies.hold({}, call(), response);
    push(bytes("half"));
    fail();
    await settle();
    if (!read) t.mock.timers.tick(2000);
    assert.equal((await bodies.read()).size, 0);
    await assert.rejects(response.text());
  }
});

test("a stream without end is cancelled when its reading stops", async (t) => {
  withTimers(t);
  for (const endless of ["slow", "fast"]) {
    const bodies = holdBodies();
    const { body, state, push } = source();
    const response = failed(body);
    bodies.hold({}, call(), response);
    void response.body!.cancel();
    if (endless === "fast") push(new Uint8Array(BODY_MAX + 1));
    const reading = bodies.read();
    await settle();
    if (endless === "slow") t.mock.timers.tick(500);
    assert.equal((await reading).size, 0);
    await settle();
    assert.equal(state.cancelled, true, endless);
  }
});

test("a page that cancels its response after it is held does not take the text away", async () => {
  const bodies = holdBodies();
  const response = failed("kept");
  bodies.hold({}, call(), response);
  void response.body!.cancel();
  assert.deepEqual([...(await bodies.read()).values()], ["kept"]);
});

test("a character cut between two chunks is whole, in a byte stream too", async () => {
  for (const type of [undefined, "bytes"] as const) {
    const bodies = holdBodies();
    const { body, push, close } = source(type);
    bodies.hold({}, call(), failed(body));
    for (const byte of bytes("a€😀")) push(Uint8Array.of(byte));
    close();
    assert.deepEqual([...(await bodies.read()).values()], ["a€😀"]);
  }
});

test("what the page replaces later is never called", async (t) => {
  const bodies = holdBodies();
  const trap = () => assert.fail("the page saw it");
  for (const [owner, names] of [[Response.prototype, ["clone", "text"]], [Headers.prototype, ["get"]], [ReadableStream.prototype, ["getReader", "cancel"]], [ReadableStreamDefaultReader.prototype, ["read", "cancel"]], [TextDecoder.prototype, ["decode"]]] as const) {
    for (const name of names) t.mock.method(owner as unknown as Record<string, () => void>, name, trap);
  }
  const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object;
  const length = Object.getOwnPropertyDescriptor(typedArray, "byteLength")!;
  // Node's own streams are JavaScript and read it too: it only lies to the held bodies.
  Object.defineProperty(typedArray, "byteLength", { ...length, get(this: Uint8Array) {
    return new Error().stack!.split("\n")[2]!.includes("held-bodies.ts") ? 1 : (length.get!.call(this) as number);
  } });
  t.after(() => Object.defineProperty(typedArray, "byteLength", length));
  bodies.hold({}, call(), failed("é".repeat(BODY_MAX / 2 + 1)));
  bodies.holdXhr({}, xhrOf(new FakeXhr("é".repeat(BODY_MAX / 2 + 1))));
  const response = failed("text");
  Object.defineProperty(response, "headers", { get: trap });
  Object.defineProperty(response, "clone", { value: trap });
  bodies.hold({}, call(), response);
  assert.deepEqual([...(await bodies.read()).values()], ["text"]);
});

test("the text of an XMLHttpRequest is read on demand, and forgotten when the page opens it again", async () => {
  const bodies = holdBodies();
  const [good, again, json, html, large] = [new FakeXhr("good"), new FakeXhr("again"), new FakeXhr(null), new FakeXhr("html", { "content-type": "text/html" }), new FakeXhr("é".repeat(BODY_MAX / 2 + 1))];
  const event = {};
  for (const xhr of [good, again, json, html, large]) bodies.holdXhr(xhr === good ? event : {}, xhrOf(xhr));
  assert.deepEqual([good, again, json, html, large].map((xhr) => xhr.reads), [0, 0, 0, 0, 0]);
  bodies.reopened(xhrOf(again));
  assert.deepEqual([...(await bodies.read())], [[event, "good"]]);
  assert.equal(again.reads + html.reads, 0);
  // Once read, the text is the one of the failed request, whatever the page does next.
  bodies.reopened(xhrOf(good));
  good.text = "next request";
  assert.deepEqual([...(await bodies.read())], [[event, "good"]]);
  assert.equal(good.reads, 1);
});

test("a request that the page used again unseen gives nothing, whatever differs", async () => {
  const reuses: Partial<FakeXhr>[] = [
    { readyState: 1 }, { readyState: 3 }, { status: 200 }, { status: 500 }, { responseURL: "https://site.test/other" }, { responseURL: "" },
    { headers: { "content-type": "text/html" } }, { headers: {} }, { headers: { ...JSON_TYPE, "content-length": `${BODY_MAX + 1}` } },
  ];
  for (const reuse of reuses) {
    const bodies = holdBodies();
    const [used, same] = [new FakeXhr("first"), new FakeXhr("same")];
    bodies.holdXhr({}, xhrOf(used));
    bodies.holdXhr({}, xhrOf(same));
    Object.assign(used, { text: "of another request" }, reuse);
    assert.deepEqual([...(await bodies.read()).values()], ["same"], JSON.stringify(reuse));
    assert.equal(used.reads, 0, "its text is not even read");
  }
});

test("a crowd of calls that share timings does not grow, and a forgotten one still counts", async (t) => {
  withTimers(t);
  const bodies = holdBodies();
  const { body, state } = source();
  let copied = 0;
  const { flatMap } = Array.prototype;
  t.after(() => void (Array.prototype.flatMap = flatMap));
  Array.prototype.flatMap = function (this: unknown[], ...args: unknown[]) {
    const all = Reflect.apply(flatMap, this, args) as unknown[];
    copied = Math.max(copied, all.length);
    return all;
  } as typeof flatMap;
  for (let i = 0; i < 500; i++) {
    bodies.called({ url: call().url, start: i, end: i + 2 });
    if (i > 0) bodies.finished(call().url, i + 0.5, 1, 422);
  }
  assert.ok(copied > 1 && copied <= 50, `${copied} calls copied`);
  // One more in the crowd, without end: the timings of the others do not make it a response that ended.
  const response = failed(body);
  bodies.hold({}, { url: call().url, start: 499, end: 502 }, response);
  void response.body!.cancel();
  bodies.finished(call().url, 500.5, 1, 422);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(state.cancelled, true);
});

/** Function.prototype.toString replaced as a page does, for the time of run(). */
function withToString<T>(replacement: PropertyDescriptor, run: () => T): T {
  const real = Object.getOwnPropertyDescriptor(Function.prototype, "toString")!;
  Object.defineProperty(Function.prototype, "toString", { configurable: true, ...replacement });
  try {
    return run();
  } finally {
    Object.defineProperty(Function.prototype, "toString", real);
  }
}

test("the browser's own toString finds the browser's own functions, and no other", () => {
  const own = browserOwn();
  // In Node, the functions of Response are written in JavaScript: those of the language are its own.
  assert.equal(own(Map.prototype, "get"), Map.prototype.get);
  assert.equal(own(Map.prototype, "size"), Object.getOwnPropertyDescriptor(Map.prototype, "size")!.get);
  assert.equal(own({ get: () => 0 }, "get"), undefined, "written by the page");
  assert.equal(own({ get() { return 0; } }, "get"), undefined, "written by the page, with the same name");
  assert.equal(own({ get: Map.prototype.get.bind(new Map()) }, "get"), undefined, "bound");
  assert.equal(own({ get: new Proxy(Map.prototype.get, {}) }, "get"), undefined, "a Proxy");
  assert.equal(own({}, "get"), undefined);
});

test("a toString that the page replaced is called once, on itself, and nothing is read with it", () => {
  const real = Function.prototype.toString;
  const seen: unknown[] = [];
  const counting = function (this: unknown): string {
    seen.push(this);
    return Reflect.apply(real, this, []);
  };
  const proxy = new Proxy(real, { apply: (target, self, args) => (seen.push(self), Reflect.apply(target, self, args)) });
  for (const replacement of [counting, proxy]) {
    seen.length = 0;
    const found = withToString({ value: replacement, writable: true }, () => {
      const own = browserOwn();
      const bodies = holdBodies(own);
      const event = {};
      bodies.hold(event, call(), failed('{"error":"x"}'));
      bodies.holdXhr({}, xhrOf(new FakeXhr("text")));
      return [own(Map.prototype, "get"), own(Map.prototype, "size"), bodies.read()] as const;
    });
    assert.deepEqual(seen, [replacement], "one call, as the check of fetch made before");
    assert.deepEqual([found[0], found[1]], [undefined, undefined]);
  }
});

test("a Reflect.apply or a Reflect.construct that the page replaced gives nothing of the browser's own, so no reading key", async () => {
  const descriptors = { apply: Object.getOwnPropertyDescriptor(Reflect, "apply")!, construct: Object.getOwnPropertyDescriptor(Reflect, "construct")! };
  const response = failed('{"error":"x"}');
  const fake = new FakeXhr("text");
  for (const name of ["apply", "construct"] as const) {
    const real = descriptors[name].value as (...args: unknown[]) => unknown;
    let getters = 0;
    // A spy that passes everything on, as a monitoring tool or a page that wants the key writes it; then a getter.
    const spy = function (...args: unknown[]): unknown {
      return real(...args);
    };
    for (const replacement of [{ value: spy }, { value: new Proxy(real, {}) }, { value: real.bind(Reflect) }, { value: undefined }, { get: () => (getters++, real) }]) {
      Object.defineProperty(Reflect, name, { ...replacement, configurable: true });
      try {
        const own = browserOwn();
        assert.deepEqual([own(Map.prototype, "get"), own(Map.prototype, "size"), own(globalThis, "Uint32Array"), own(Object, "freeze")], [undefined, undefined, undefined, undefined], name);
        const bodies = holdBodies(own);
        bodies.hold({}, call(), response);
        bodies.holdXhr({}, xhrOf(fake));
        assert.equal((await bodies.read()).size, 0, name);
      } finally {
        Object.defineProperty(Reflect, name, descriptors[name]);
      }
    }
    assert.equal(getters, 0, "a getter is not even run");
  }
  assert.deepEqual([response.bodyUsed, fake.reads], [false, 0], "nothing was read");
  assert.equal(browserOwn()(Map.prototype, "get"), Map.prototype.get, "put back: the browser's own again");
});

test("a Reflect.apply or a call that answers for itself is found out by the other one, and nothing is read", async () => {
  const text = Function.prototype.toString;
  const real = { apply: Reflect.apply, call: Function.prototype.call };
  const response = failed('{"error":"x"}');
  const fake = new FakeXhr("text");
  const seen: unknown[] = [];
  // Asked for its own text, it gives the one of the browser's function; it passes everything else on, and keeps what goes through.
  const lyingApply = function (run: Function, self: unknown, args: unknown[]): unknown {
    seen.push(run, self, ...args);
    return run === text && self === lyingApply ? "function apply() { [native code] }" : real.apply(run, self, args);
  };
  const lyingCall = function (this: Function, self: unknown, ...args: unknown[]): unknown {
    return this === text && self === lyingCall ? "function call() { [native code] }" : real.apply(this, self, args);
  };
  const put = (apply: unknown, call: unknown) => {
    Object.defineProperty(Reflect, "apply", { value: apply, writable: true, configurable: true });
    Object.defineProperty(Function.prototype, "call", { value: call, writable: true, configurable: true });
  };
  const ownCall = { value: () => "function apply() { [native code] }", configurable: true };
  for (const [apply, call, onText] of [[lyingApply, real.call, false], [real.apply, lyingCall, false], [real.apply, undefined, false], [real.apply, real.call, true]] as const) {
    seen.length = 0;
    let texts: Promise<Map<object, string>>;
    let found: unknown[];
    put(apply, call);
    // A call of its own on toString would answer in the place of the browser's one.
    if (onText) Object.defineProperty(text, "call", ownCall);
    try {
      const own = browserOwn();
      found = [own(Map.prototype, "get"), own(globalThis, "Uint32Array"), own(Reflect, "apply"), own(Reflect, "construct"), own(Object, "freeze")];
      const bodies = holdBodies(own);
      bodies.hold({}, { url: "https://site.test/api", start: 0, end: 1 }, response);
      bodies.holdXhr({}, fake as unknown as XMLHttpRequest);
      texts = bodies.read();
    } finally {
      put(real.apply, real.call);
      if (onText) Reflect.deleteProperty(text, "call");
    }
    assert.deepEqual(found, [undefined, undefined, undefined, undefined, undefined]);
    assert.equal((await texts).size, 0);
    assert.ok(!seen.some((value) => value === Uint32Array || value === response || value instanceof Uint32Array), "it saw neither the numbers of a key nor a response");
  }
  assert.deepEqual([response.bodyUsed, fake.reads], [false, 0], "nothing was read");
  const own = browserOwn();
  assert.deepEqual([own(Map.prototype, "get"), own(Reflect, "apply"), own(Reflect, "construct")], [Map.prototype.get, Reflect.apply, Reflect.construct], "put back: the browser's own again");
});

test("read() reads only the responses of the events that it is given, whatever the page made of the lists", async (t) => {
  const { clones, bodies } = spy(t);
  const [first, second, third] = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const responses = [failed('{"error":"one"}'), failed('{"error":"two"}')];
  const fake = new FakeXhr("three");
  bodies.hold(first, call(), responses[0]!, 1);
  bodies.hold(second, call(1, "https://site.test/b"), responses[1]!, 2);
  bodies.holdXhr(third, xhrOf(fake), 3);
  assert.equal((await bodies.read(() => false)).size, 0);
  await settle();
  assert.deepEqual([fake.reads, ...clones.map((clone) => clone.bodyUsed)], [0, false, false], "none was asked: none is read");
  // A map or a filter of the page that would hand every response to the reading.
  const real = { map: Array.prototype.map, filter: Array.prototype.filter };
  let texts: Map<object, string>;
  try {
    Array.prototype.filter = function (this: unknown[]) { return this; } as never;
    Array.prototype.map = function (this: unknown[], run: (one: unknown) => unknown) { return real.map.call(this, run); } as never;
    texts = await bodies.read((number) => number === 2);
  } finally {
    Object.assign(Array.prototype, real);
  }
  assert.deepEqual([...texts], [[second, '{"error":"two"}']]);
  assert.deepEqual([fake.reads, ...clones.map((clone) => clone.bodyUsed)], [0, false, true], "the others stay unread");
  assert.deepEqual([...(await bodies.read((number) => number === 3 || number === 2))], [[second, '{"error":"two"}'], [third, "three"]]);
  assert.equal(clones[0]!.bodyUsed, false);
});

test("a response is chosen by the number given when it was held, whatever the page writes on the event that it sees", async (t) => {
  const { clones, bodies } = spy(t);
  // The objects that the page sees, with the number that it can change.
  const [stays, removed, removedXhr] = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const fake = new FakeXhr("of the removed one");
  bodies.hold(stays, call(), failed('{"error":"stays"}'), 1);
  bodies.hold(removed, call(1, "https://site.test/b"), failed('{"error":"removed"}'), 2);
  bodies.holdXhr(removedXhr, xhrOf(fake), 3);
  await settle();
  // The person removed two of them from the box; the page gives them the number of the one that stays.
  removed.id = removedXhr.id = stays.id;
  const texts = await bodies.read((number) => number === 1);
  assert.deepEqual([...texts], [[stays, '{"error":"stays"}']]);
  assert.deepEqual([clones.map((clone) => clone.bodyUsed), fake.reads], [[true, false], 0], "the clone of the removed one is not used, and its XMLHttpRequest is not read");
  // Held without a number: no asking names it.
  const none = {};
  bodies.hold(none, call(2, "https://site.test/c"), failed('{"error":"none"}'));
  await settle();
  assert.equal((await bodies.read((number) => number === 0 || number === 1)).has(none), false);
  assert.equal(clones[2]!.bodyUsed, false);
});

test("a toString that throws or that is a getter of the page stops nothing", async () => {
  let calls = 0;
  const throwing = () => {
    calls++;
    throw new Error("trap");
  };
  const response = failed('{"error":"x"}');
  const fake = new FakeXhr("text");
  for (const replacement of [{ value: throwing }, { get: throwing }]) {
    calls = 0;
    const texts = withToString(replacement, () => {
      const own = browserOwn();
      assert.equal(own(Map.prototype, "get"), undefined);
      const bodies = holdBodies(own);
      bodies.hold({}, call(), response);
      bodies.holdXhr({}, xhrOf(fake));
      return bodies.read();
    });
    assert.equal(calls, "value" in replacement ? 1 : 0, "a getter is not even run");
    assert.equal((await texts).size, 0);
  }
  assert.deepEqual([response.bodyUsed, fake.reads], [false, 0], "nothing was read");
  // Replaced after: the one taken at the start is the browser's own.
  const own = browserOwn();
  assert.equal(withToString({ value: throwing }, () => own(Map.prototype, "get")), Map.prototype.get);
  assert.equal(calls, 0);
});
