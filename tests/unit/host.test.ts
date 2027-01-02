import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { LOCAL_SCOPE, type Thread, type Turn } from "../../src/core/model.ts";
import type { Agent, WakeUp } from "../../src/core/protocol.ts";
import { FrameDecoder, encodeFrame, fitThread, runHost } from "../../src/host/host.ts";
import type { TicketView } from "../../src/core/ticket.ts";
import type { Tickets } from "../../src/host/tickets.ts";
import { openAgentStore, openHostStore, type HostStore, type Reply, type ThreadChange } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";

const ORIGIN = "chrome-extension://alimncmfokmnolijpmaikdbjhgbcblle/";

function frame(message: unknown): Buffer {
  const body = Buffer.from(typeof message === "string" ? message : JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

function collect(stream: PassThrough): () => unknown[] {
  const decoder = new FrameDecoder();
  const messages: unknown[] = [];
  stream.on("data", (chunk: Buffer) => {
    for (const d of decoder.push(chunk)) if (d.ok) messages.push(d.value);
  });
  return () => messages;
}

const thread = { annotation: { id: "01JD8000000000000000000001", seq: 1 }, resolution: null } as unknown as Thread;

function fakeStore(): HostStore & { emit(change: ThreadChange): void; saved: WakeUp[]; desktop: boolean[] } {
  let listener: (c: ThreadChange) => void = () => {};
  const saved: WakeUp[] = [];
  const listening: boolean[] = [];
  const desktop: boolean[] = [];
  return {
    saved,
    desktop,
    list: async () => [thread],
    get: async () => thread,
    capture: async () => new Uint8Array([7, 8]),
    capturePath: () => "/tmp/x.png",
    create: async () => thread,
    editComment: async () => ({ kind: "edited", thread }),
    clearNotes: async (ids) => ids,
    resolve: async () => ({ kind: "resolved", thread }),
    reopen: async () => ({ kind: "reopened", thread }),
    reply: async () => ({ kind: "replied", thread }),
    send: async () => ({ kind: "sent", to: "markspot", listening: 1 }),
    listeners: async () => [],
    wakeUp: async () => saved.at(-1) ?? "ask",
    setWakeUp: async (value) => {
      saved.push(value);
      return value;
    },
    desktopSend: async () => desktop.at(-1) ?? false,
    setDesktopSend: async (on) => {
      desktop.push(on);
      return on;
    },
    alwaysListen: async () => listening.at(-1) ?? false,
    setAlwaysListen: async (on) => {
      listening.push(on);
      return on;
    },
    watch(onChange, onScan) {
      listener = (change) => (onChange(change), onScan?.());
      return { close() {} };
    },
    emit: (change) => listener(change),
  };
}

const options = (input: PassThrough, output: PassThrough, store = fakeStore()) => ({
  expectedOrigin: ORIGIN,
  origin: ORIGIN,
  version: "0.1.0",
  input,
  output,
  openStore: async () => store,
  status: async (full: boolean) => ({ notesWritable: true, sessions: 0, steps: full ? [] : null }),
});

test("decoder joins split frames and reports invalid JSON without throwing", () => {
  const decoder = new FrameDecoder();
  const both = Buffer.concat([frame({ a: 1 }), frame("{not json")]);
  assert.deepEqual(decoder.push(both.subarray(0, 3)), []);
  assert.deepEqual(decoder.push(both.subarray(3)), [
    { ok: true, value: { a: 1 } },
    { ok: false, error: "invalid JSON frame" },
  ]);
  assert.equal(decoder.broken, false);
});

test("encodeFrame refuses a frame over 1 MB", () => {
  assert.throws(() => encodeFrame({ type: "rejected", requestId: null, reason: "x".repeat(1024 * 1024) }), /1 MB/);
});

test("a thread over 1 MB is whole for an extension that knows the parts, and shortened for an older one", async () => {
  for (const parts of [true, false]) {
    const [input, output] = [new PassThrough(), new PassThrough()];
    const received = collect(output);
    const turns = [1, 2, 3].map((n) => ({ n, text: "x".repeat(700_000) }));
    const done = runHost(options(input, output, { ...fakeStore(), list: async () => [{ ...thread, turns } as unknown as Thread] }));
    input.write(frame({ type: "ping", requestId: 1, ...(parts ? { parts } : {}) }));
    input.write(frame({ type: "ping", requestId: 2 }));
    input.end(frame({ type: "sync", requestId: 3 }));
    await done;
    const messages = received() as { type: string; data: string; last: boolean; thread: Thread }[];
    assert.deepEqual([messages[0]!.type, messages[1]!.type, messages.at(-1)!.type], ["pong", "pong", "synced"]);
    const between = messages.slice(2, -1);
    if (parts) {
      assert.deepEqual(between.map(({ last }) => last), [false, false, true]);
      const whole = JSON.parse(Buffer.concat(between.map(({ data }) => Buffer.from(data, "base64"))).toString("utf8")) as { thread: Thread };
      assert.deepEqual(whole.thread.turns, turns);
    } else assert.deepEqual([between.length, between[0]!.thread.turns?.length, between[0]!.thread.omittedTurns], [1, 1, 2]);
  }
});

test("host answers each request with its requestId, in order, and survives bad frames", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const done = runHost(options(input, output));
  input.write(frame({ type: "ping", requestId: 1 }));
  input.write(frame("{broken"));
  input.write(frame({ type: "nope", requestId: 2 }));
  input.write(frame({ type: "sync", requestId: 3 }));
  input.write(frame({ type: "capture", requestId: 4, id: "01JD8000000000000000000001" }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(received(), [
    { type: "pong", requestId: 1, version: "0.1.0", node: process.version },
    { type: "rejected", requestId: null, reason: "invalid JSON frame" },
    { type: "rejected", requestId: 2, reason: "invalid message" },
    { type: "thread", thread },
    { type: "synced", requestId: 3 },
    { type: "capture", requestId: 4, png: "Bwg=" },
  ]);
});

test("an edit carries the priority to the store, one without it leaves it alone, an unknown one is refused", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const edits: unknown[][] = [];
  const store = { ...fakeStore(), editComment: async (...args: unknown[]) => (edits.push(args), { kind: "edited" as const, thread }) };
  const done = runHost(options(input, output, store));
  const edit = { type: "edit", id: thread.annotation.id, comment: "x" };
  input.write(frame({ ...edit, requestId: 1, priority: "blocker" }));
  input.write(frame({ ...edit, requestId: 2 }));
  input.write(frame({ ...edit, requestId: 3, priority: "urgent" }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(edits, [[edit.id, "x", "blocker"], [edit.id, "x", undefined]]);
  assert.deepEqual(received().map((m) => (m as { type: string }).type), ["edited", "edited", "rejected"]);
});

test("host pushes changes seen in the folder", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const store = fakeStore();
  const done = runHost(options(input, output, store));
  await new Promise((r) => setImmediate(r));
  store.emit({ kind: "removed", id: thread.annotation.id });
  input.end();
  await done;
  assert.deepEqual(received(), [{ type: "removed", id: thread.annotation.id }]);
});

test("host rejects any other caller, exits 1 and never opens the store", async () => {
  const output = new PassThrough();
  const received = collect(output);
  let opened = false;
  const code = await runHost({
    ...options(new PassThrough(), output),
    origin: "chrome-extension://someoneelse/",
    openStore: async () => {
      opened = true;
      return fakeStore();
    },
  });
  assert.equal(code, 1);
  assert.equal(opened, false);
  assert.deepEqual(received(), [
    { type: "rejected", requestId: null, reason: "unexpected caller chrome-extension://someoneelse/" },
  ]);
});

test("host reads and saves the wake-up choice, and refuses any other value without saving it", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const store = fakeStore();
  const done = runHost(options(input, output, store));
  input.write(frame({ type: "getWakeUp", requestId: 1 }));
  input.write(frame({ type: "setWakeUp", requestId: 2, wakeUp: "on" }));
  input.write(frame({ type: "setWakeUp", requestId: 3, wakeUp: "--dangerously-skip-permissions" }));
  input.write(frame({ type: "setWakeUp", requestId: 4 }));
  input.write(frame({ type: "getWakeUp", requestId: 5 }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(store.saved, ["on"]);
  assert.deepEqual(received(), [
    { type: "wakeUp", requestId: 1, wakeUp: "ask" },
    { type: "wakeUp", requestId: 2, wakeUp: "on" },
    { type: "rejected", requestId: 3, reason: "invalid message" },
    { type: "rejected", requestId: 4, reason: "invalid message" },
    { type: "wakeUp", requestId: 5, wakeUp: "on" },
  ]);
});

test("host writes a reply with its two screenshots or none, and passes on a refusal", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = collect(output);
  const store = fakeStore();
  const replies: Reply[] = [];
  store.reply = async (_id, reply) => {
    replies.push(reply);
    return reply.text === "tard" ? { kind: "changed", thread } : reply.text === "gardé" ? { kind: "kept", thread } : { kind: "replied", thread };
  };
  const done = runHost(options(input, output, store));
  const meta = { rect: { x: 0, y: 0, width: 1, height: 1 }, width: 1, height: 1 };
  const base = { type: "reply", id: "01JD8000000000000000000001", turnId: "01JD8000000000000000000002", resolvedAt: "2026-11-12T08:15:00.000Z", text: "Encore" };
  const captures = { zone: meta, context: meta };
  const pngs = { zone: "AQ==", context: "Ag==" };
  input.write(frame({ ...base, requestId: 1, captures, pngs, author: { kind: "agent", id: "x", name: "x" } }));
  input.write(frame({ ...base, requestId: 2 }));
  input.write(frame({ ...base, requestId: 3, text: "tard" }));
  input.write(frame({ ...base, requestId: 4, captures }));
  input.write(frame({ ...base, requestId: 5, pngs }));
  input.write(frame({ ...base, requestId: 6, turnId: "../../x" }));
  input.write(frame({ ...base, requestId: 7, text: "" }));
  input.write(frame({ ...base, requestId: 8, text: "gardé" }));
  input.end();
  await done;
  // A message written while Claude answered is not announced as refused: the thread it comes with says the note is resolved.
  assert.deepEqual((messages() as { type: string; reason?: string }[]).map((m) => m.reason ?? m.type), ["replied", "replied", "resolution changed", "invalid message", "invalid message", "invalid message", "invalid message", "replied"]);
  assert.deepEqual(replies[0]?.pngs, { zone: new Uint8Array([1]), context: new Uint8Array([2]) });
  assert.ok(!("author" in replies[0]!), "the author never comes from the message");
  assert.equal(replies[1]?.pngs, undefined);
});

test("the card gets the close-up of the last reply, and the first one if it is gone", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = collect(output);
  const store = fakeStore();
  const shot = (id: string, n: number) => ({ id, n, captures: { zone: {} } }) as unknown as Turn;
  store.get = async () => ({ ...thread, turns: [shot("a", 1), shot("b", 2), { id: "c", n: 3 } as Turn] });
  let there = true;
  store.capture = async (_id, _kind, _signed, turn) => (turn ? (there && turn.id === "b" ? new Uint8Array([2]) : null) : new Uint8Array([1]));
  const done = runHost(options(input, output, store));
  input.write(frame({ type: "capture", requestId: 1, id: thread.annotation.id }));
  await new Promise((r) => setTimeout(r, 50));
  there = false;
  input.write(frame({ type: "capture", requestId: 2, id: thread.annotation.id }));
  input.end();
  await done;
  assert.deepEqual((messages() as { png: string }[]).map((m) => m.png), ["Ag==", "AQ=="]);
});

test("the original close-up is the one signed with the note, never the one of a reply", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-original-"));
  try {
    const cfg = { dataDir, scope: LOCAL_SCOPE, dispatchKey: Buffer.alloc(32, 7) };
    const [store, agent] = [await openHostStore(cfg), await openAgentStore(cfg)];
    const ask = async (original: boolean) => {
      const [input, output] = [new PassThrough(), new PassThrough()];
      const received = collect(output);
      const done = runHost({ ...options(input, output), openStore: async () => store });
      input.end(frame({ type: "capture", requestId: 1, id: note.id, ...(original ? { original } : {}) }));
      await done;
      return received().find((m) => (m as { requestId?: number }).requestId === 1);
    };
    const note = sampleNote("01JD8000000000000000000001");
    await store.create(note, { zone: PNG, context: PNG });
    await agent.resolve(note.id, "Corrigé", { kind: "agent", id: "claude-code", name: "Claude Code" });
    const { resolvedAt } = (await store.get(note.id))!.resolution!;
    const later = new Uint8Array([5]);
    await store.reply(note.id, { turnId: "01JD8000000000000000000009", resolvedAt, text: "Encore", captures: note.captures, pngs: { zone: later, context: later } });
    // The reply loses its signature, as if another program had written it in the folder.
    const folder = dirname(store.capturePath(note.id, "zone"));
    const unsign = async (file: string) => {
      const { integrity: _integrity, ...rest } = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify(rest));
    };
    await unsign(join(folder, "turns", "2.json"));
    assert.deepEqual((await store.get(note.id))!.turns!.map((turn) => turn.verified), [true, false]);

    assert.deepEqual(await ask(false), { type: "capture", requestId: 1, png: Buffer.from(later).toString("base64") }, "the card shows the reply");
    assert.deepEqual(await ask(true), { type: "capture", requestId: 1, png: PNG.toString("base64"), original: true });
    await unsign(join(folder, "annotation.json"));
    assert.deepEqual(await ask(true), { type: "capture", requestId: 1, png: null, original: true }, "nothing proves who took it");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a thread too long for a frame loses its oldest messages, never the note", async () => {
  const turns = Array.from({ length: 400 }, (_, i) => ({ n: i + 1, text: "é".repeat(4000) }) as Turn);
  const long = { ...thread, turns };
  assert.throws(() => encodeFrame({ type: "thread", thread: long }));
  const fitted = fitThread(long);
  assert.ok(encodeFrame({ type: "replied", requestId: 2 ** 53, thread: fitted }).length > 1024 * 1024 * 0.95, "only what does not fit is left out");
  assert.equal(fitted.omittedTurns! + fitted.turns!.length, 400);
  assert.equal(fitted.turns!.at(-1)?.n, 400);
  assert.equal(fitted.turns![0]?.n, fitted.omittedTurns! + 1);
  const short = { ...thread, turns: turns.slice(0, 3) };
  assert.equal(fitThread(short), short);

  const input = new PassThrough();
  const output = new PassThrough();
  const messages = collect(output);
  const store = fakeStore();
  store.list = async () => [long];
  const done = runHost(options(input, output, store));
  input.write(frame({ type: "sync", requestId: 1 }));
  input.end();
  await done;
  assert.deepEqual((messages() as { type: string }[]).map((m) => m.type), ["thread", "synced"]);
});

test("the oldest messages of a thread over 1 MB are read back in slices, none lost and none twice", async () => {
  const turns = Array.from({ length: 700 }, (_, i) => ({ n: i + 1, text: `${i} ${"é".repeat(3990)}` }) as Turn);
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = collect(output);
  const store = fakeStore();
  store.get = async () => ({ ...thread, turns });
  const done = runHost(options(input, output, store));
  const { turns: kept, omittedTurns } = fitThread({ ...thread, turns });
  const older: Turn[] = [];
  let slices = 0;
  while (older.length < omittedTurns!) {
    input.write(frame({ type: "turns", requestId: ++slices, id: thread.annotation.id, after: older.at(-1)?.n ?? 0, before: kept![0]!.n }));
    while (messages().length < slices) await new Promise((r) => setTimeout(r, 5));
    const slice = messages().at(-1) as { type: string; turns: Turn[] };
    assert.equal(slice.type, "turns");
    assert.ok(slice.turns.length > 0);
    older.push(...slice.turns);
  }
  assert.ok(slices > 1, "more than one frame");
  assert.deepEqual([...older, ...kept!], turns);
  input.write(frame({ type: "turns", requestId: 90, id: thread.annotation.id, after: 700, before: 701 }));
  input.write(frame({ type: "turns", requestId: 91, id: thread.annotation.id, after: -1, before: 701 }));
  input.end();
  await done;
  assert.deepEqual(messages().slice(-2), [{ type: "turns", requestId: 90, turns: [] }, { type: "rejected", requestId: 91, reason: "invalid message" }]);
});

test("another caller cannot change the wake-up choice", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const store = fakeStore();
  input.write(frame({ type: "setWakeUp", requestId: 1, wakeUp: "on" }));
  const code = await runHost({ ...options(input, output, store), origin: "chrome-extension://someoneelse/" });
  assert.equal(code, 1);
  assert.deepEqual(store.saved, []);
  assert.deepEqual(received(), [
    { type: "rejected", requestId: null, reason: "unexpected caller chrome-extension://someoneelse/" },
  ]);
});

test("host reads and saves the Claude Desktop option, and refuses anything but a boolean", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const store = fakeStore();
  const done = runHost(options(input, output, store));
  input.write(frame({ type: "getDesktopSend", requestId: 1 }));
  input.write(frame({ type: "setDesktopSend", requestId: 2, on: true }));
  input.write(frame({ type: "setDesktopSend", requestId: 3, on: "yes" }));
  input.write(frame({ type: "getDesktopSend", requestId: 4 }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(store.desktop, [true]);
  assert.deepEqual(received(), [
    { type: "desktopSend", requestId: 1, on: false },
    { type: "desktopSend", requestId: 2, on: true },
    { type: "rejected", requestId: 3, reason: "invalid message" },
    { type: "desktopSend", requestId: 4, on: true },
  ]);
});

test("host reads and saves the permanent listening option, and refuses anything but a boolean", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const done = runHost(options(input, output, fakeStore()));
  input.write(frame({ type: "setAlwaysListen", requestId: 1, on: "yes" }));
  input.write(frame({ type: "getAlwaysListen", requestId: 2 }));
  input.write(frame({ type: "setAlwaysListen", requestId: 3, on: true }));
  input.write(frame({ type: "getAlwaysListen", requestId: 4 }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(received(), [
    { type: "rejected", requestId: 1, reason: "invalid message" },
    { type: "alwaysListen", requestId: 2, on: false },
    { type: "alwaysListen", requestId: 3, on: true },
    { type: "alwaysListen", requestId: 4, on: true },
  ]);
});

test("a slow install status does not hold back the notes", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  let finish: () => void = () => {};
  const slow = new Promise<void>((resolve) => (finish = resolve));
  const done = runHost({
    ...options(input, output),
    status: async () => {
      await slow;
      return { notesWritable: true, sessions: 2, steps: [{ name: "skill", ok: false }] };
    },
  });
  input.write(frame({ type: "status", requestId: 1, full: true }));
  input.write(frame({ type: "getWakeUp", requestId: 2 }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(received(), [{ type: "wakeUp", requestId: 2, wakeUp: "ask" }], "the next request is answered first");
  finish();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(received()[1], { type: "status", requestId: 1, status: { notesWritable: true, sessions: 2, steps: [{ name: "skill", ok: false }] } });
  input.end();
  await done;
});

test("undo: one open request per fix, none once it is undone, none for a note that is not signed", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-host-undo-"));
  try {
    const cfg = { dataDir, scope: LOCAL_SCOPE, dispatchKey: Buffer.alloc(32, 7) };
    const store = await openHostStore(cfg);
    const agent = await openAgentStore(cfg);
    const claude = { kind: "agent", id: "claude-code", name: "Claude" } as const;
    const work = { changes: [{ path: "a.css", op: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b", after: "0".repeat(64) }], project: { name: "site", host: "poste", dir: "0123456789ab" } };
    const ask = async (id: string, resolvedAt?: string, from = store, request: object = { type: "undo", comment: "Annule" }) => {
      const seen = resolvedAt ?? (await store.get(id as never))?.resolution?.resolvedAt ?? "2026-01-01T00:00:00.000Z";
      const input = new PassThrough();
      const output = new PassThrough();
      const received = collect(output);
      const done = runHost({ ...options(input, output), openStore: async () => from });
      input.write(frame({ ...request, requestId: 1, id, resolvedAt: seen }));
      input.end();
      await done;
      return received().find((m) => (m as { requestId?: number }).requestId === 1) as { type: string; reason?: string; thread: Thread };
    };
    const note = sampleNote("01JD8000000000000000000001");
    await store.create(note, { zone: PNG, context: PNG });
    assert.equal((await ask(note.id)).reason, "cannot undo", "still open");
    await agent.resolve(note.id, "Corrigé", claude, work);

    assert.equal((await ask(note.id, "2026-01-01T00:00:00.000Z")).reason, "cannot undo", "the card shows an earlier fix");
    const other = await openHostStore(cfg);
    const both = await Promise.all([ask(note.id), ask(note.id, undefined, other), ask(note.id), ask(note.id, undefined, other)]);
    assert.equal(new Set(both.map((m) => m.thread.annotation.id)).size, 1, "two hosts at once: one note");
    const first = both[0]!.thread;
    assert.deepEqual(first.annotation.undoes, { id: note.id, resolvedAt: (await store.get(note.id))!.resolution!.resolvedAt });
    assert.equal(first.annotation.author.kind, "user");
    assert.equal(first.verified, true);
    assert.deepEqual([first.annotation.comment, first.annotation.page, first.annotation.captures], ["Annule", note.page, {}]);
    assert.equal((await ask(note.id)).thread.annotation.id, first.annotation.id, "asked twice: one note");
    assert.equal((await store.list()).length, 2);

    // Refused by Claude: the person can ask again, but not answer the request.
    await agent.resolve(first.annotation.id, "Fichier modifié depuis", claude);
    const answered = await ask(first.annotation.id, undefined, store, { type: "reply", turnId: "01JD8000000000000000000009", text: "Annule autre chose" });
    assert.deepEqual([answered.type, answered.reason], ["rejected", "request to undo"]);
    const second = (await ask(note.id)).thread;
    assert.notEqual(second.annotation.id, first.annotation.id);
    await agent.resolve(second.annotation.id, "Annulé", claude, work);
    assert.equal((await ask(note.id)).reason, "already undone");
    assert.equal((await ask(second.annotation.id)).reason, "cannot undo", "an undo is not undone");

    // Without changes, or in a note changed in the folder.
    const plain = sampleNote("01JD8000000000000000000003");
    await store.create(plain, { zone: PNG, context: PNG });
    await agent.resolve(plain.id, "Corrigé", claude);
    assert.equal((await ask(plain.id)).reason, "cannot undo");
    const forged = sampleNote("01JD8000000000000000000004");
    await store.create(forged, { zone: PNG, context: PNG });
    await agent.resolve(forged.id, "Corrigé", claude, work);
    const file = join(dirname(store.capturePath(forged.id, "zone")), "annotation.json");
    await writeFile(file, (await readFile(file, "utf8")).replace("Le bouton", "Le lien"));
    assert.equal((await ask(forged.id)).reason, "cannot undo");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("the agent travels both ways, and the installed agents show only when Codex is one of them", async () => {
  for (const agents of [undefined, ["claude-code", "codex"] as Agent[]]) {
    const input = new PassThrough();
    const output = new PassThrough();
    const received = collect(output);
    const asked: unknown[] = [];
    const store: HostStore = {
      ...fakeStore(),
      send: async (_notes, _url, to, _host, _dir, agent) => {
        asked.push(agent);
        return { kind: "sent", to: to!, listening: 1, ...(agent ? { agent } : {}) };
      },
    };
    const done = runHost({ ...options(input, output), openStore: async () => store, agents: async () => agents });
    const send = { type: "send", ids: ["01JD8000000000000000000001"], url: "http://localhost:3000/prix", to: "site" };
    input.write(frame({ type: "listeners", requestId: 1, url: send.url }));
    input.write(frame({ ...send, requestId: 2, agent: "codex" }));
    input.write(frame({ ...send, requestId: 3 }));
    input.write(frame({ ...send, requestId: 4, agent: "gemini" }));
    input.end();
    await done;
    assert.deepEqual(received(), [
      { type: "listeners", requestId: 1, listeners: [], ...(agents ? { agents } : {}) },
      { type: "sent", requestId: 2, to: "site", agent: "codex", listening: 1 },
      { type: "sent", requestId: 3, to: "site", listening: 1 },
      { type: "rejected", requestId: 4, reason: "invalid message" },
    ]);
    assert.deepEqual(asked, ["codex", undefined]);
  }
});

test("a slow ticket holds back neither the notes nor their pushes, and a resolved note is told to the tickets", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const store = fakeStore();
  const ticket: TicketView = { link: null, sync: false, state: "unknown", sent: "none", comments: [], error: null };
  const asked: unknown[] = [];
  let answer = () => {};
  const tickets: Tickets = {
    view: (id) => (asked.push(["view", id]), new Promise((done) => (answer = () => done({ ok: true, ticket })))),
    link: async (id, address) => (asked.push(["link", id, address]), { ok: false, reason: "not a ticket" }),
    setSync: async (id, origin, on) => (asked.push(["setSync", id, origin, on]), Promise.reject(new Error("gho_secret"))),
    resolved: async (id) => void asked.push(["resolved", id]),
    catchUp: async () => void asked.push(["catchUp"]),
    scanned: async () => void asked.push(["scanned"]),
    close: () => void asked.push(["close"]),
  };
  const done = runHost({ ...options(input, output, store), tickets: () => tickets });
  const id = thread.annotation.id;
  input.write(frame({ type: "ticket", requestId: 1, id }));
  input.write(frame({ type: "linkTicket", requestId: 2, id, address: "x" }));
  input.write(frame({ type: "linkTicket", requestId: 3, id, address: null }));
  input.write(frame({ type: "setTicketSync", requestId: 4, id, origin: "http://localhost:3000", on: true }));
  input.write(frame({ type: "setTicketSync", requestId: 5, id, origin: "http://localhost:3000", on: "yes" }));
  input.write(frame({ type: "ping", requestId: 6 }));
  while (received().length < 5) await new Promise((r) => setImmediate(r));
  const resolved = { ...thread, resolution: { resolvedAt: "2026-12-27T10:00:00.000Z" } } as unknown as Thread;
  store.emit({ kind: "upserted", thread });
  store.emit({ kind: "upserted", thread: resolved });
  store.emit({ kind: "removed", id });
  answer();
  input.end();
  await done;
  const byId = Object.fromEntries((received() as { requestId?: number }[]).filter((m) => m.requestId).map((m) => [m.requestId, m]));
  assert.deepEqual(byId[1], { type: "ticket", requestId: 1, ticket });
  assert.deepEqual(byId[2], { type: "rejected", requestId: 2, reason: "not a ticket" });
  assert.deepEqual(byId[4], { type: "rejected", requestId: 4, reason: "ticket not read" }, "an error does not leave as it is");
  assert.deepEqual(byId[5], { type: "rejected", requestId: 5, reason: "invalid message" });
  assert.ok(received().findIndex((m) => (m as { requestId?: number }).requestId === 6) < received().findIndex((m) => (m as { requestId?: number }).requestId === 1));
  assert.deepEqual(asked.slice(0, 10), [["catchUp"], ["view", id], ["link", id, "x"], ["link", id, null], ["setSync", id, "http://localhost:3000", true], ["scanned"], ["resolved", id], ["scanned"], ["scanned"], ["close"]]);
  // An extension from before tickets takes any push it does not know for a removed note.
  for (const message of received()) assert.ok("requestId" in (message as object) || ["thread", "removed"].includes((message as { type: string }).type));
});

test("without tickets, their requests are refused and the notes go on", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const done = runHost(options(input, output));
  input.write(frame({ type: "ticket", requestId: 1, id: thread.annotation.id }));
  input.write(frame({ type: "ping", requestId: 2 }));
  input.end();
  await done;
  assert.deepEqual((received() as { type: string }[]).map(({ type }) => type).sort(), ["pong", "rejected"]);
});

test("a page with a very long address sends its notes and sees the sessions, and a site with more than 500 notes is cleared", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = collect(output);
  const done = runHost(options(input, output, fakeStore()));
  const url = `http://localhost:3000/?q=${"x".repeat(5000)}`;
  const ids = Array.from({ length: 501 }, () => thread.annotation.id);
  input.write(frame({ type: "send", requestId: 1, ids: ids.slice(0, 1), url }));
  input.write(frame({ type: "listeners", requestId: 2, url }));
  input.write(frame({ type: "clear", requestId: 3, ids, includeOpen: true }));
  input.end();
  assert.equal(await done, 0);
  assert.deepEqual(received().map((m) => (m as { type: string }).type), ["sent", "listeners", "cleared"]);
});
