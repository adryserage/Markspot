import assert from "node:assert/strict";
import { renameSync, symlinkSync } from "node:fs";
import { chmod, cp, link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, mock, test } from "node:test";
import { promisify } from "node:util";
import { buildExport } from "../../src/core/export.ts";
import { renderThread } from "../../src/mcp/render.ts";
import { CODEX, LOCAL_SCOPE, STYLE_PROPS, isWhollyTrusted, priorityOf, type AnnotationId, type IsoTime, type NewAnnotation, type Thread } from "../../src/core/model.ts";
import { NewAnnotationSchema } from "../../src/core/schema.ts";
import { beat, claimNext, commentHash, dispatchPaths, notesToDeliver, removeBeat, signPayload, type Dispatch, type Listener } from "../../src/store/dispatch.ts";
import { signOption } from "../../src/store/integrity.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";
import { STALE_CLAIM_MS, openAgentStore, openHostStore, openTicketFiles, readAlwaysListen, readDesktopSend, readWakeUp, type Reply, type StoreConfig, type TicketFiles } from "../../src/store/store.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function config(): Promise<StoreConfig> {
  const dir = await mkdtemp(join(tmpdir(), "markspot-store-"));
  dirs.push(dir);
  return { dataDir: dir, scope: LOCAL_SCOPE, dispatchKey: Buffer.alloc(32, 7) };
}

let counter = 0;
function newAnnotation(comment = "Le bouton déborde"): NewAnnotation {
  const id = `01JD8${String(++counter).padStart(21, "0")}` as AnnotationId;
  const rect = { x: 1, y: 2, width: 3, height: 4 };
  return NewAnnotationSchema.parse({
    id,
    scope: "local",
    createdAt: "2026-11-12T08:15:00.000Z",
    author: { kind: "user", id: "local", name: "local" },
    source: { kind: "extension", trust: "owner" },
    page: { url: "http://localhost:3000/prix", title: "Prix" },
    mark: {
      kind: "element",
      anchor: {
        selector: "#acheter",
        tag: "button",
        role: null,
        text: "Acheter",
        attributes: { id: "acheter" },
        styles: Object.fromEntries(STYLE_PROPS.map((p) => [p, "0"])),
      },
      rect,
      rectInAnchor: rect,
    },
    viewport: { width: 1000, height: 800, devicePixelRatio: 1, scrollX: 0, scrollY: 0 },
    comment,
    captures: { zone: { rect, width: 3, height: 4 }, context: { rect, width: 10, height: 8 } },
  }) as unknown as NewAnnotation;
}

const pngs = { zone: new Uint8Array([1, 2]), context: new Uint8Array([3]) };
const agent = { kind: "agent", id: "claude-code", name: "Claude" } as const;

test("create twice with the same id writes one note", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = newAnnotation();
  const first = await store.create(note, pngs);
  const second = await store.create(note, pngs);
  assert.equal(first.annotation.seq, 1);
  assert.deepEqual(second, first);
  assert.equal((await store.list()).length, 1);
  assert.deepEqual(await store.capture(note.id, "zone"), new Uint8Array([1, 2]));
});

test("two hosts creating at the same time get distinct pin numbers", async () => {
  const cfg = await config();
  const [a, b] = await Promise.all([openHostStore(cfg), openHostStore(cfg)]);
  const notes = Array.from({ length: 6 }, () => newAnnotation());
  await Promise.all(notes.map((note, i) => (i % 2 ? a : b).create(note, pngs)));
  const seqs = (await a.list()).map((t) => t.annotation.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6]);
});

test("resolve: first reply wins, same reply is unchanged, unknown id is not_found", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const [s1, s2] = await Promise.all([openAgentStore(cfg), openAgentStore(cfg)]);
  const [r1, r2] = await Promise.all([s1.resolve(note.id, "Corrigé", agent), s2.resolve(note.id, "Autre", agent)]);
  const kinds = [r1.kind, r2.kind].sort();
  assert.deepEqual(kinds, ["already_resolved", "resolved"]);
  assert.equal((await s1.resolve(note.id, (r1.kind === "resolved" ? "Corrigé" : "Autre"), agent)).kind, "unchanged");
  assert.equal((await s1.resolve("01JD8ZZZZZZZZZZZZZZZZZZZZZ" as AnnotationId, "x", agent)).kind, "not_found");
  const state = await s1.list({ state: "resolved" });
  assert.equal(state.length, 1);
  const leftovers = (await readdir(join(cfg.dataDir, "local", note.id))).filter((n) => n.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});

test("the note's file holds the attached events, without a header or a body, and malformed ones do not refuse the note", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const withEvents = (events: unknown) => NewAnnotationSchema.parse({ ...newAnnotation(), events }) as unknown as NewAnnotation;
  const fileOf = (id: string) => readFile(join(cfg.dataDir, "local", id, "annotation.json"), "utf8");
  const leak = { headers: { Authorization: "h-secret" }, requestHeaders: "h-secret", body: "b-secret", response: { body: "b-secret" } };
  const request = { kind: "request", method: "POST", url: "http://localhost:3000/api/profile", status: 500, ms: 312 };
  const note = withEvents([{ ...request, ...leak }, { kind: "console", text: "TypeError: x", ...leak }]);
  await store.create(note, pngs);
  const file = await fileOf(note.id);
  assert.deepEqual(JSON.parse(file).events, [request, { kind: "console", text: "TypeError: x" }]);
  assert.ok(!/secret|header|body/i.test(file), file);
  const read = await (await openAgentStore(cfg)).get(note.id);
  assert.deepEqual(read?.annotation.events, note.events);
  assert.equal(read?.verified, true);

  for (const events of [undefined, null, "x", {}, [], [null, { kind: "console" }]]) {
    const plain = withEvents(events);
    await store.create(plain, pngs);
    assert.ok(!("events" in JSON.parse(await fileOf(plain.id))), "no field without an event");
    assert.equal((await store.get(plain.id))?.annotation.events, undefined);
  }
});

test("a long excerpt is whole in a signed note, and left out of a note changed by someone else", async () => {
  const cfg = await config();
  const excerpt = "word ".repeat(100_000).trim();
  const note = NewAnnotationSchema.parse({ ...newAnnotation(), events: [{ kind: "request", method: "GET", url: "http://localhost:3000/", status: 500, ms: 1, excerpt }] }) as unknown as NewAnnotation;
  const store = await openHostStore(cfg);
  await store.create(note, pngs);
  const kept = async () => (await store.get(note.id))!.annotation.events![0] as { excerpt?: string };
  assert.ok((await kept()).excerpt === excerpt);
  const path = join(cfg.dataDir, "local", note.id, "annotation.json");
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, "utf8")), comment: "changed" }));
  assert.equal((await kept()).excerpt, "[left out: too long for a note that is not signed]");
});

test("a note without steps reads as before, a malformed list does not refuse the note, and no typed value reaches the file", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const withSteps = (steps: unknown) => NewAnnotationSchema.parse({ ...newAnnotation(), steps }) as unknown as NewAnnotation;
  const fileOf = (id: string) => readFile(join(cfg.dataDir, "local", id, "annotation.json"), "utf8");
  const kept = [
    { kind: "open", url: "http://localhost:3000/prix" },
    { kind: "fill", name: "Courriel", locator: { by: "label", name: "Courriel" } },
  ];
  const note = withSteps(kept.map((step) => ({ ...step, value: "typed-secret", at: 12 })));
  await store.create(note, pngs);
  const file = await fileOf(note.id);
  assert.deepEqual(JSON.parse(file).steps, kept);
  assert.ok(!file.includes("typed-secret"));
  const read = await (await openAgentStore(cfg)).get(note.id);
  assert.deepEqual(read?.annotation.steps, kept);
  assert.equal(read?.verified, true);

  for (const steps of [undefined, null, "x", {}, [], [null, { kind: "open" }, { kind: "other" }]]) {
    const plain = withSteps(steps);
    await store.create(plain, pngs);
    assert.ok(!("steps" in JSON.parse(await fileOf(plain.id))), "no field without a step");
    assert.equal((await store.get(plain.id))?.annotation.steps, undefined);
  }
});

test("clear removes matching notes once", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const open = newAnnotation();
  const done = newAnnotation();
  await host.create(open, pngs);
  await host.create(done, pngs);
  const agentStore = await openAgentStore(cfg);
  await agentStore.resolve(done.id, "Fait", agent);
  assert.deepEqual(await agentStore.clear({ state: "resolved" }), [done.id]);
  assert.deepEqual(await agentStore.clear({ state: "resolved" }), []);
  assert.deepEqual((await agentStore.list()).map((t) => t.annotation.id), [open.id]);
});

test("watch reports a resolution written by another process", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const changes: string[] = [];
  const watcher = host.watch((c) => changes.push(c.kind === "upserted" ? `up:${c.thread.resolution?.reply ?? ""}` : "removed"));
  await new Promise((r) => setTimeout(r, 300));
  await (await openAgentStore(cfg)).resolve(note.id, "Corrigé", agent);
  await new Promise((r) => setTimeout(r, 600));
  watcher.close();
  assert.deepEqual(changes, ["up:Corrigé"]);
});

test("the readings of a slow folder do not pile up", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  await host.create(newAnnotation(), pngs);
  let readings = 0;
  const reading = async (count: number) => {
    for (let i = 0; i < 200 && readings < count; i++) await new Promise((r) => setTimeout(r, 20));
  };
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const watcher = host.watch(() => undefined, () => readings++);
    await Promise.resolve(); // the first reading is under way
    for (let i = 0; i < 50; i++) mock.timers.tick(5_000);
    await reading(2);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(readings, 2, "the one under way, and one after it");
    mock.timers.tick(5_000);
    await reading(3);
    watcher.close();
    assert.equal(readings, 3, "then the folder is still read again");
  } finally {
    mock.timers.reset();
  }
});

test("a note is not checked again as long as its files say the same, and any change shows at once", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = newAnnotation("aaaa");
  await store.create(note, pngs);
  const file = join(cfg.dataDir, "local", note.id, "annotation.json");
  const first = (await store.list())[0]!;
  assert.equal((await store.list())[0]!.annotation, first.annotation, "the same text is not checked again");
  const text = await readFile(file, "utf8");
  const at = new Date(1_700_000_000_000);
  // Same size, same date: only the text tells it.
  for (const [written, comment, verified] of [[text, "aaaa", true], [text.replace("aaaa", "bbbb"), "bbbb", false], [text, "aaaa", true]] as const) {
    await writeFile(file, written);
    await utimes(file, at, at);
    const [thread] = await store.list();
    assert.deepEqual([thread!.annotation.comment, thread!.verified], [comment, verified]);
    assert.deepEqual(await store.get(note.id), await (await openHostStore(cfg)).get(note.id), "as another program reads it");
  }
  await writeFile(file, text.slice(0, 40));
  assert.equal(await store.get(note.id), null, "a damaged note is not the one read before");
  await writeFile(file, text);
  const resolution = join(cfg.dataDir, "local", note.id, "resolution.json");
  await store.resolve(note.id, "Fait", agent);
  assert.equal((await store.list())[0]!.resolution?.reply, "Fait");
  await unlink(resolution);
  assert.equal((await store.list())[0]!.resolution, null, "reopened");
});

test("editComment bumps the revision, and a resolved note no longer changes", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const edited = await host.editComment(note.id, "Le bouton déborde sur mobile");
  assert.equal(edited.kind, "edited");
  assert.equal(edited.kind === "edited" && edited.thread.annotation.revision, 1);
  assert.equal((await host.get(note.id))?.annotation.comment, "Le bouton déborde sur mobile");
  await (await openAgentStore(cfg)).resolve(note.id, "Fait", agent);
  assert.equal((await host.editComment(note.id, "Autre chose")).kind, "already_resolved");
  assert.equal((await host.editComment("01JD8ZZZZZZZZZZZZZZZZZZZZZ" as AnnotationId, "x")).kind, "not_found");
});

test("a note without a priority, or with one this version does not know, reads as normal and is never refused", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const read = async (priority: unknown) => {
    const note = NewAnnotationSchema.parse({ ...newAnnotation(), ...(priority === undefined ? {} : { priority }) }) as unknown as NewAnnotation;
    const { annotation, verified } = await host.create(note, pngs);
    assert.equal(verified, true);
    const written = JSON.parse(await readFile(join(dirname(host.capturePath(annotation.id, "zone")), "annotation.json"), "utf8"));
    assert.equal(written.priority, priorityOf(annotation) === "normal" ? undefined : priorityOf(annotation), "normal is not written");
    assert.equal("priority" in written, priorityOf(annotation) !== "normal");
    return priorityOf(annotation);
  };
  assert.deepEqual([await read(undefined), await read("urgent"), await read(3), await read(null), await read("normal"), await read("blocker"), await read("polish")], ["normal", "normal", "normal", "normal", "normal", "blocker", "polish"]);
  const seqs = async (filter: Parameters<typeof host.list>[0]) => (await host.list(filter)).map((t) => t.annotation.seq);
  assert.deepEqual(await seqs({ priority: "normal" }), [1, 2, 3, 4, 5]);
  assert.deepEqual(await seqs({ priority: "blocker" }), [6]);
  assert.deepEqual(await seqs({ priority: "polish", state: "open" }), [7]);
  assert.deepEqual(await seqs({ priority: "polish", state: "resolved" }), []);
  assert.equal((await seqs({})).length, 7);
});

test("the priority alone can change: the note stays signed, normal is not written, and an edit without a priority keeps it", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const file = join(dirname(host.capturePath(note.id, "zone")), "annotation.json");
  const edit = async (comment: string, priority?: "blocker" | "normal" | "polish") => {
    const outcome = await host.editComment(note.id, comment, priority);
    assert.equal(outcome.kind, "edited");
    const { annotation, verified } = (await host.get(note.id))!;
    return [annotation.comment, priorityOf(annotation), annotation.revision, verified, "priority" in JSON.parse(await readFile(file, "utf8"))];
  };
  const same = note.comment;
  assert.deepEqual(await edit(same, "normal"), [same, "normal", undefined, true, false], "nothing to change");
  assert.deepEqual(await edit(same, "blocker"), [same, "blocker", 1, true, true]);
  assert.deepEqual(await edit(same, "blocker"), [same, "blocker", 1, true, true]);
  assert.deepEqual(await edit("Autre", undefined), ["Autre", "blocker", 2, true, true]);
  assert.deepEqual(await edit("Autre", "polish"), ["Autre", "polish", 3, true, true]);
  assert.deepEqual(await edit("Autre", "normal"), ["Autre", "normal", 4, true, false]);
  assert.ok(await host.capture(note.id, "zone", true), "its screenshots are still signed");

  await (await openAgentStore(cfg)).resolve(note.id, "Fait", agent);
  assert.equal((await host.editComment(note.id, "Autre", "blocker")).kind, "already_resolved");
  assert.equal(priorityOf((await host.get(note.id))!.annotation), "normal");
});

test("clearNotes removes resolved notes, and open ones only with includeOpen", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const open = newAnnotation();
  const done = newAnnotation();
  await host.create(open, pngs);
  await host.create(done, pngs);
  await (await openAgentStore(cfg)).resolve(done.id, "Fait", agent);
  assert.deepEqual(await host.clearNotes([open.id, done.id], { includeOpen: false }), [done.id]);
  assert.deepEqual((await host.list()).map((t) => t.annotation.id), [open.id]);
  assert.deepEqual(await host.clearNotes([open.id], { includeOpen: true }), [open.id]);
  assert.deepEqual(await host.list(), []);
});

test("the user resolves and reopens a note; a stale reopen keeps a newer reply", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const user = { kind: "user", id: "local", name: "local" } as const;
  const resolved = await host.resolve(note.id, "Réglée à la main.", user);
  assert.equal(resolved.kind, "resolved");
  const seen = resolved.kind === "resolved" ? resolved.thread.resolution!.resolvedAt : "";
  assert.equal((await host.reopen(note.id, seen)).kind, "reopened");
  assert.equal((await host.get(note.id))?.resolution, null);
  // Claude replies, then a late "Reopen" that was aimed at the old reply removes nothing.
  await new Promise((r) => setTimeout(r, 5)); // dates to the millisecond: two distinct replies
  await (await openAgentStore(cfg)).resolve(note.id, "Corrigé par Claude", agent);
  assert.equal((await host.reopen(note.id, seen)).kind, "changed");
  assert.equal((await host.get(note.id))?.resolution?.reply, "Corrigé par Claude");
});

test("when link is refused (SMB share from Windows), exclusive create still lets one reply win", async () => {
  const cfg = await config();
  await (await openHostStore(cfg)).create(newAnnotation(), pngs);
  const refused = Object.assign(new Error("not permitted"), { code: "EPERM" });
  const smb = { ...cfg, linkFile: async () => Promise.reject(refused) };
  const [a, b] = await Promise.all([openAgentStore(smb), openAgentStore(smb)]);
  const id = (await a.list())[0]!.annotation.id;
  const results = await Promise.all([a.resolve(id, "Un", agent), b.resolve(id, "Deux", agent)]);
  assert.deepEqual(results.map((r) => r.kind).sort(), ["already_resolved", "resolved"]);
  assert.equal((await a.resolve(id, (await a.get(id))!.resolution!.reply, agent)).kind, "unchanged");
});

test("an empty, old resolution file (write interrupted) no longer blocks the note", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const file = join(cfg.dataDir, "local", note.id, "resolution.json");
  await writeFile(file, "");
  const old = new Date(Date.now() - 60_000);
  await utimes(file, old, old);
  assert.equal((await host.get(note.id))?.resolution, null);
  assert.equal((await (await openAgentStore(cfg)).resolve(note.id, "Corrigé", agent)).kind, "resolved");
});

test("an id with a path inside is refused", () => {
  const bad = { ...newAnnotation(), id: "../../etc/passwd" };
  assert.equal(NewAnnotationSchema.safeParse(bad).success, false);
});

test("send: the same project on two machines makes two choices, and a choice with its machine goes there", async () => {
  const { beat } = await import("../../src/store/dispatch.ts");
  const cfg = await config();
  const store = await openHostStore(cfg);
  const at = "2026-11-12T08:00:00.000Z";
  await beat(cfg.dataDir, { id: "01JD8000000000000000000071", name: "site", urlPrefix: "", startedAt: at, pid: 1, host: "ADMSI" });
  await beat(cfg.dataDir, { id: "01JD8000000000000000000072", name: "site", urlPrefix: "", startedAt: at, pid: 2, host: "AEGISZ2" });
  const id = "01JD8000000000000000000073" as AnnotationId;
  assert.equal((await store.send([id], "http://localhost:3000/")).kind, "choose", "no choice yet");
  assert.equal((await store.send([id], "http://localhost:3000/", "site")).kind, "choose", "an old name-only choice must not pick a machine");
  assert.deepEqual(await store.send([id], "http://localhost:3000/", "site", "AEGISZ2"), { kind: "sent", to: "site", host: "AEGISZ2", listening: 1 });
});

test("send: the secrets of the page address are not written to the notes folder", async () => {
  const { dispatchPaths } = await import("../../src/store/dispatch.ts");
  const cfg = await config();
  const store = await openHostStore(cfg);
  const id = "01JD8000000000000000000074" as AnnotationId;
  assert.equal((await store.send([id], "http://localhost:3000/cb?code=s3cret#access_token=s3cret", "site")).kind, "sent");
  const dir = dispatchPaths(cfg.dataDir).dispatch;
  const files = (await readdir(dir)).filter((n) => n.endsWith(".json"));
  assert.equal(files.length, 1);
  const written = await readFile(join(dir, files[0]!), "utf8");
  assert.doesNotMatch(written, /s3cret/);
  assert.match(written, /localhost:3000\/cb/);
});

test("a source hint is kept through create and get; a malformed one becomes null; an old note has none", async () => {
  const store = await openHostStore(await config());
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const withHint = (hint: unknown) => {
    const note = newAnnotation();
    return NewAnnotationSchema.parse({ ...note, mark: { ...note.mark, anchor: { ...note.mark.anchor, sourceHint: hint } } }) as unknown as NewAnnotation;
  };
  const good = withHint({ framework: "react", component: "PriceCard", file: "/src/PriceCard.tsx", line: 12, column: 5 });
  const bad = withHint({ framework: "angular", file: { evil: true } });
  const old = newAnnotation();
  for (const note of [good, bad, old]) await store.create(note, { zone: png, context: png });
  assert.deepEqual((await store.get(good.id))?.annotation.mark.anchor.sourceHint, {
    framework: "react",
    component: "PriceCard",
    file: "/src/PriceCard.tsx",
    line: 12,
    column: 5,
  });
  assert.equal((await store.get(bad.id))?.annotation.mark.anchor.sourceHint, null, "a malformed hint never refuses the note");
  assert.ok(!("sourceHint" in (await store.get(old.id))!.annotation.mark.anchor), "an old note reads back without it");
});

test("style origins add 5 KB at most to the file; a malformed field never refuses the note; an old note has none", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const withOrigins = (styleOrigins: unknown) => {
    const note = newAnnotation();
    return NewAnnotationSchema.parse({ ...note, mark: { ...note.mark, anchor: { ...note.mark.anchor, styleOrigins } } }) as unknown as NewAnnotation;
  };
  const one = { property: "border-radius", name: "border-radius", value: "var(--é)", selector: ".btn", file: null, chain: ["--é → 6px"] };
  const [old, good, bad, full] = [newAnnotation(), withOrigins([one]), withOrigins({ evil: true }), withOrigins(Array(100).fill(one))];
  for (const note of [old, good, bad, full]) await store.create(note, pngs);
  const kept = async (note: NewAnnotation) => (await store.get(note.id))!.annotation.mark.anchor.styleOrigins;
  assert.deepEqual(await kept(good), [one]);
  assert.equal(await kept(bad), undefined);
  assert.ok(!("styleOrigins" in (await store.get(old.id))!.annotation.mark.anchor), "an old note reads back without it");
  const size = async (note: NewAnnotation) => (await readFile(join(cfg.dataDir, "local", note.id, "annotation.json"))).length;
  const added = (await size(full)) - (await size(old));
  assert.ok(added > 4800 && added <= 5120, `${added} bytes`);
});

test("the other screen sizes are kept; a malformed field never refuses the note; an old note has none", async () => {
  const store = await openHostStore(await config());
  const withScreens = (screens: unknown) => {
    const note = newAnnotation();
    return NewAnnotationSchema.parse({ ...note, mark: { ...note.mark, anchor: { ...note.mark.anchor, screens } } }) as unknown as NewAnnotation;
  };
  const one = { width: 375, changes: [{ property: "display", before: "flex", after: "none" }], problem: "partial" };
  const [old, good, bad, damaged] = [newAnnotation(), withScreens([one]), withScreens({ evil: true }), withScreens([{ width: 375, changes: "x" }])];
  for (const note of [old, good, bad, damaged]) await store.create(note, pngs);
  const anchor = async (note: NewAnnotation) => (await store.get(note.id))!.annotation.mark.anchor;
  assert.deepEqual((await anchor(good)).screens, [one]);
  for (const note of [old, bad]) assert.ok(!("screens" in (await anchor(note))));
  assert.deepEqual((await anchor(damaged)).screens, [{ width: 375, changes: [], problem: "unread" }]);
});

test("the accessibility adds 2 KB at most to the file; a malformed field never refuses the note; an old note has none", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const withField = (accessibility: unknown) => {
    const note = newAnnotation();
    return NewAnnotationSchema.parse({ ...note, mark: { ...note.mark, anchor: { ...note.mark.anchor, accessibility } } }) as unknown as NewAnnotation;
  };
  const one = { role: "button", implicit: true, name: "Été", nameFrom: "text", states: ["disabled"], contrast: { text: "#9aabbc", background: "#ffffff", ratio: 2.35, required: 4.5 }, ancestors: [{ role: "list", name: null }], children: [] };
  const many = Array(20).fill({ role: "navigation", name: "é".repeat(500) });
  const [old, good, bad, full] = [newAnnotation(), withField(one), withField({ evil: true }), withField({ ...one, name: "é".repeat(500), ancestors: many, children: many })];
  for (const note of [old, good, bad, full]) await store.create(note, pngs);
  const kept = async (note: NewAnnotation) => (await store.get(note.id))!.annotation.mark.anchor.accessibility;
  assert.deepEqual(await kept(good), one);
  assert.equal(await kept(bad), undefined);
  assert.ok(!("accessibility" in (await store.get(old.id))!.annotation.mark.anchor), "an old note reads back without it");
  assert.equal((await store.get(full.id))!.verified, true);
  const size = async (note: NewAnnotation) => (await readFile(join(cfg.dataDir, "local", note.id, "annotation.json"))).length;
  const added = (await size(full)) - (await size(old));
  assert.ok(added > 1700 && added <= 2048, `${added} bytes`);
});

test("wake-up: ask until chosen, then the choice is kept for the whole folder", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  assert.equal(await store.wakeUp(), "ask");
  assert.equal(await store.setWakeUp("on"), "on");
  assert.equal(await readWakeUp(cfg.dataDir, cfg.dispatchKey), "on", "another program reading the same folder");
  assert.equal(await store.setWakeUp("off"), "off");
  assert.equal(await readWakeUp(cfg.dataDir, cfg.dispatchKey), "off");
  assert.deepEqual(JSON.parse(await readFile(join(cfg.dataDir, "settings.json"), "utf8")), { schemaVersion: 1, wakeUp: "off", sig: signOption(cfg.dispatchKey!, "wakeUp", "off") });
  assert.deepEqual(await readdir(join(cfg.dataDir, ".staging")), [], "no temporary file left");
});

test("wake-up: a missing folder, or a settings file of any other shape, reads as ask", async () => {
  const cfg = await config();
  assert.equal(await readWakeUp(join(cfg.dataDir, "absent"), cfg.dispatchKey), "ask");
  const file = join(cfg.dataDir, "settings.json");
  for (const body of [
    "",
    "{not json",
    "null",
    JSON.stringify({ schemaVersion: 1, wakeUp: "always" }),
    JSON.stringify({ schemaVersion: 2, wakeUp: "on" }),
    JSON.stringify({ wakeUp: "on" }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on" }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on", sig: "" }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on", sig: signOption(Buffer.alloc(32, 8), "wakeUp", "on") }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on", sig: signOption(cfg.dispatchKey!, "wakeUp", "off") }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on", sig: signOption(cfg.dispatchKey!, "wakeUp", "on"), extra: 1 }),
    JSON.stringify({ schemaVersion: 1, wakeUp: "on", command: "rm -rf /" }),
  ]) {
    await writeFile(file, body);
    assert.equal(await readWakeUp(cfg.dataDir, cfg.dispatchKey), "ask", body);
  }
  await rm(file);
  await mkdir(file);
  assert.equal(await readWakeUp(cfg.dataDir, cfg.dispatchKey), "ask", "a folder in its place");
});

test("Claude Desktop option: off until turned on, kept in its own file, settings.json untouched", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  await store.setWakeUp("on");
  const settings = await readFile(join(cfg.dataDir, "settings.json"), "utf8");
  assert.equal(await store.desktopSend(), false);
  assert.equal(await store.setDesktopSend(true), true);
  assert.equal(await (await openAgentStore(cfg)).desktopSend(), true, "the MCP server reads the same folder");
  assert.deepEqual(JSON.parse(await readFile(join(cfg.dataDir, "features.json"), "utf8")), { schemaVersion: 1, desktopSend: true, sig: signOption(cfg.dispatchKey!, "desktopSend", true) });
  assert.equal(await readFile(join(cfg.dataDir, "settings.json"), "utf8"), settings, "a 0.4.0 reader still sees the same settings");
  assert.equal(await store.setDesktopSend(false), false);
  assert.equal(await readDesktopSend(cfg.dataDir, cfg.dispatchKey), false);
  assert.deepEqual(await readdir(join(cfg.dataDir, ".staging")), [], "no temporary file left");
});

test("Claude Desktop option: a missing folder, or a features file of any other shape, reads as off", async () => {
  const cfg = await config();
  assert.equal(await readDesktopSend(join(cfg.dataDir, "absent"), cfg.dispatchKey), false);
  const file = join(cfg.dataDir, "features.json");
  for (const body of [
    "",
    "{not json",
    "true",
    JSON.stringify({ schemaVersion: 1, desktopSend: "yes" }),
    JSON.stringify({ schemaVersion: 2, desktopSend: true }),
    JSON.stringify({ desktopSend: true }),
    JSON.stringify({ schemaVersion: 1, desktopSend: true }),
    JSON.stringify({ schemaVersion: 1, desktopSend: true, sig: signOption(cfg.dispatchKey!, "desktopSend", false) }),
    JSON.stringify({ schemaVersion: 1, desktopSend: true, sig: signOption(cfg.dispatchKey!, "desktopSend", true), extra: 1 }),
  ]) {
    await writeFile(file, body);
    assert.equal(await readDesktopSend(cfg.dataDir, cfg.dispatchKey), false, body);
  }
  await rm(file);
  await mkdir(file);
  assert.equal(await readDesktopSend(cfg.dataDir, cfg.dispatchKey), false, "a folder in its place");
});

test("permanent listening: off until turned on, in its own file, and only when the key signed it", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  await store.setDesktopSend(true);
  assert.equal(await store.alwaysListen(), false);
  assert.equal(await store.setAlwaysListen(true), true);
  assert.equal(await (await openAgentStore(cfg)).alwaysListen(), true, "markspot listen reads the same folder");
  assert.equal(await store.desktopSend(), true, "features.json keeps the shape that 0.6.0 reads");
  assert.equal(await store.setAlwaysListen(false), false);
  for (const sig of [undefined, "", signOption(cfg.dispatchKey!, "alwaysListen", false), signOption(cfg.dispatchKey!, "desktopSend", true)]) {
    await writeFile(join(cfg.dataDir, "listening.json"), JSON.stringify({ schemaVersion: 1, alwaysListen: true, sig }));
    assert.equal(await readAlwaysListen(cfg.dataDir, cfg.dispatchKey), false, String(sig));
  }
});

test("a note without screenshots is written, read back and listed; a capture without its image is refused", async () => {
  const cfg = await config();
  const agent = await openAgentStore(cfg);
  const note = { ...newAnnotation("Contraste trop faible"), captures: {} };
  const thread = await agent.create(note, {});
  assert.equal(thread.annotation.seq, 1);
  assert.deepEqual(thread.annotation.captures, {});
  assert.equal(await agent.capture(note.id, "zone"), null);
  assert.deepEqual((await (await openHostStore(cfg)).list()).map((t) => t.annotation.id), [note.id], "the page sees it too");
  const half = { ...newAnnotation(), captures: { zone: newAnnotation().captures.zone! } };
  await assert.rejects(agent.create(half, {}), /must come together/);
  assert.equal(await agent.get(half.id), null, "nothing written");
});

test("send: two folders of the same name must be chosen, and a silent one never falls back to its namesake", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = newAnnotation();
  await store.create(note, pngs);
  const session = (id: string, name: string, dir?: string): Listener => ({ id, name, urlPrefix: "", startedAt: "2026-11-12T08:00:00.000Z", pid: 1, host: "poste", ...(dir ? { dir, parent: `client-${dir[0]}` } : {}) });
  const [A, B, C] = ["a", "b", "c"].map((c) => c.repeat(12)) as [string, string, string];
  const send = (to?: string, dir?: string) => store.send([note.id], note.page.url, to, to ? "poste" : undefined, dir);
  await beat(cfg.dataDir, session("1", "app", A));
  assert.deepEqual(await send(), { kind: "sent", to: "app", host: "poste", dir: A, listening: 1 }, "the only session");
  assert.deepEqual(await send("app"), { kind: "sent", to: "app", host: "poste", dir: A, listening: 1 }, "a choice saved before folders existed");
  await beat(cfg.dataDir, session("2", "app", B));
  assert.equal((await send()).kind, "choose");
  assert.equal((await send("app")).kind, "choose", "the name alone is no longer enough");
  assert.deepEqual(await send("app", B), { kind: "sent", to: "app", host: "poste", dir: B, listening: 1 });
  assert.equal((await send("app", C)).kind, "choose", "the chosen folder is silent and a namesake listens");
  assert.deepEqual(await send("site", C), { kind: "sent", to: "site", host: "poste", dir: C, listening: 0 }, "nobody of that name: the send waits for that folder");
});

test("send: Claude Code and Codex in the same folder", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = sampleNote("01JD8000000000000000000151");
  await store.create(note, { zone: PNG, context: PNG });
  const A = "aaaaaaaaaaaa";
  const claude: Listener = { id: "01JD8000000000000000000152", name: "app", urlPrefix: "", startedAt: "2026-11-12T08:00:00.000Z", pid: 1, host: "poste", dir: A };
  const codex: Listener = { ...claude, id: "01JD8000000000000000000153", agent: "codex" };
  const send = (agent?: "claude-code" | "codex", to: string | undefined = "app", dir: string | undefined = A) => store.send([note.id], note.page.url, to, to && "poste", dir, agent);
  const sent = (agent?: string, listening = 1) => ({ kind: "sent", to: "app", host: "poste", dir: A, ...(agent ? { agent } : {}), listening });

  await beat(cfg.dataDir, claude);
  assert.deepEqual(await send(), sent(), "Claude Code alone: as before");
  assert.deepEqual(await send("claude-code"), sent());
  assert.deepEqual(await send("codex"), sent("codex", 0), "Codex was chosen: the notes wait for it");
  await beat(cfg.dataDir, codex);
  assert.deepEqual((await store.listeners(note.page.url)).map((l) => l.agent).sort(), ["codex", undefined]);
  assert.deepEqual(await send("codex"), sent("codex"));
  assert.deepEqual(await send("claude-code"), sent("claude-code"));
  assert.deepEqual(await send(), sent("claude-code"), "an older extension names no agent: never an endless choice");
  assert.deepEqual(await store.send([note.id], note.page.url), sent("claude-code"));
  await beat(cfg.dataDir, { ...codex, id: "01JD8000000000000000000154", dir: "bbbbbbbbbbbb" });
  assert.equal((await store.send([note.id], note.page.url)).kind, "choose", "Codex in another folder is still a choice");

  await removeBeat(cfg.dataDir, claude.id);
  assert.deepEqual(await send("claude-code"), sent("claude-code", 0), "between two listens, Codex does not take the place of Claude Code");
  assert.deepEqual(await send(), sent("codex"), "the only session of that folder");
});

test("a Codex session that acts without asking refuses the notes of an agent, and does not close Claude Code", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = { ...sampleNote("01JD8000000000000000000161"), author: { kind: "agent", id: "codex", name: "Codex" } as const };
  await store.create(note, { zone: PNG, context: PNG });
  const claude: Listener = { id: "01JD8000000000000000000162", name: "app", urlPrefix: "", startedAt: "2026-11-12T08:00:00.000Z", pid: 1, host: "poste", dir: "aaaaaaaaaaaa" };
  await beat(cfg.dataDir, claude);
  await beat(cfg.dataDir, { ...claude, id: "01JD8000000000000000000163", agent: "codex", bypass: true });
  const send = (agent: "claude-code" | "codex") => store.send([note.id], note.page.url, "app", "poste", "aaaaaaaaaaaa", agent);
  assert.equal((await send("codex")).kind, "unsafe");
  assert.equal((await send("claude-code")).kind, "sent");
});

test("a note is signed as a whole: any change made in the folder is seen, a change made from the page is not one", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = newAnnotation();
  assert.equal((await store.create(note, pngs)).verified, true);
  const file = join(dirname(store.capturePath(note.id, "zone")), "annotation.json");
  const original = await readFile(file, "utf8");
  const verified = async () => (await store.get(note.id))?.verified;

  for (const change of [
    (n: any) => (n.author.name = "Claude"),
    (n: any) => (n.page.url = "http://localhost:3000/autre"),
    (n: any) => (n.mark.anchor.selector = "#autre"),
    (n: any) => (n.comment = "Autre chose"),
    (n: any) => (n.priority = "blocker"),
    (n: any) => (n.captures.zone.width = 4),
    (n: any) => (n.integrity.zone = "0".repeat(64)),
    (n: any) => delete n.integrity.context,
    (n: any) => delete n.integrity,
    (n: any) => (n.integrity = null),
  ]) {
    const changed = JSON.parse(original);
    change(changed);
    await writeFile(file, JSON.stringify(changed));
    assert.equal(await verified(), false, change.toString());
    // An edit from the page does not make a note changed in the folder trusted again.
    await store.editComment(note.id, "Modifié depuis la page");
    assert.equal(await verified(), false, `edited after ${change.toString()}`);
    await store.editComment(note.id, "Modifié depuis la page", "polish");
    assert.equal(await verified(), false, `priority changed after ${change.toString()}`);
  }

  await writeFile(file, original);
  assert.equal(await verified(), true);
  await store.editComment(note.id, "Le bouton déborde sur mobile");
  assert.equal(await verified(), true, "edited from the page");
  assert.equal((await store.list())[0]?.verified, true);
  assert.equal((await (await openAgentStore({ ...cfg, dispatchKey: Buffer.alloc(32, 8) })).get(note.id))?.verified, false, "another key");
  assert.equal((await (await openAgentStore({ ...cfg, dispatchKey: null })).get(note.id))?.verified, false, "no key");
});

test("a signed note copied under another id is not signed, and a changed screenshot is not given", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = newAnnotation();
  await store.create(note, pngs);
  const dir = dirname(dirname(store.capturePath(note.id, "zone")));
  const copy = newAnnotation().id;
  await cp(join(dir, note.id), join(dir, copy), { recursive: true });
  assert.notEqual((await store.get(copy))?.verified, true);

  assert.ok(await store.capture(note.id, "zone", true));
  await writeFile(join(dir, note.id, "zone.png"), new Uint8Array([9, 9]));
  assert.equal(await store.capture(note.id, "zone"), null);
  assert.ok(await store.capture(note.id, "context"), "the other one is intact");
  const file = join(dir, note.id, "annotation.json");
  const { integrity: _integrity, ...unsigned } = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify(unsigned));
  assert.ok(await store.capture(note.id, "zone"), "a note from before 0.6.0 keeps its screenshots");
  assert.equal(await store.capture(note.id, "zone", true), null, "the signature went away between two reads");
});

test("a session that acts without asking only gets the user's own signed notes", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const mine = newAnnotation();
  const theirs: NewAnnotation = { ...newAnnotation(), author: { kind: "agent", id: "claude-desktop", name: "Claude Desktop" } };
  await store.create(mine, pngs);
  await store.create(theirs, pngs);
  const me: Listener = { id: "01JD8000000000000000000079", name: "projet", urlPrefix: "", host: "poste", pid: 1, startedAt: new Date().toISOString(), bypass: true };
  await beat(cfg.dataDir, me);
  const url = "http://localhost:3000/prix";
  assert.equal((await store.listeners(url))[0]?.bypass, true, "the page is told");
  assert.equal((await store.send([mine.id, theirs.id], url, "projet")).kind, "unsafe");
  assert.equal((await store.send([mine.id], url, "projet")).kind, "sent");

  const dispatch = { ids: [mine.id, theirs.id], hashes: [mine, theirs].map((n) => commentHash(n.comment)) } as Dispatch;
  assert.deepEqual((await notesToDeliver(store, dispatch, me)).map((t) => t.annotation.id), [mine.id], "and refused again on arrival");
  assert.equal((await notesToDeliver(store, dispatch, { ...me, bypass: false })).length, 2);
});

test("the changes of a resolution are kept only with a valid signature; the reply always is", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const work = {
    changes: [{ path: "src/a.css", op: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b", after: "0".repeat(64) }, { path: "b.css", op: "deleted" as const, diff: "@@ -1 +0,0 @@\n-a", after: null }],
    project: { name: "site", host: "poste", dir: "0123456789ab" },
  };
  const note = newAnnotation();
  await host.create(note, pngs);
  await (await openAgentStore(cfg)).resolve(note.id, "Corrigé", agent, work);
  const signed = (await host.get(note.id))!.resolution!;
  assert.deepEqual([signed.changes, signed.project], [work.changes, work.project]);
  assert.ok(!("sig" in signed));

  const file = join(dirname(host.capturePath(note.id, "zone")), "resolution.json");
  const raw = JSON.parse(await readFile(file, "utf8"));
  const { sig: _sig, ...unsigned } = raw;
  const { changes: _changes, project: _project, ...old } = unsigned;
  const forged = [
    { ...raw, changes: [{ ...raw.changes[0], diff: "@@ -1 +1 @@\n-rm\n+b" }] },
    { ...raw, changes: [{ ...raw.changes[0], op: "created" }, raw.changes[1]] },
    { ...raw, project: { ...raw.project, dir: "ba9876543210" } },
    { ...raw, resolvedAt: "2026-01-01T00:00:00.000Z" },
    { ...raw, changes: "x" },
    unsigned,
    old,
  ];
  for (const body of forged) {
    await writeFile(file, JSON.stringify(body));
    const read = (await host.get(note.id))!.resolution!;
    assert.equal(read.reply, "Corrigé");
    assert.ok(!("changes" in read), JSON.stringify(body));
  }
  // The agent decides who gets the request to undo: Claude Code is not Codex, and the reverse.
  const byCodex = newAnnotation();
  await host.create(byCodex, pngs);
  await (await openAgentStore(cfg)).resolve(byCodex.id, "Corrigé", CODEX, work);
  assert.deepEqual((await host.get(byCodex.id))!.resolution!.project, work.project);
  const codexFile = join(dirname(host.capturePath(byCodex.id, "zone")), "resolution.json");
  const codexRaw = JSON.parse(await readFile(codexFile, "utf8"));
  for (const [path, body, id] of [[file, { ...raw, author: CODEX }, note.id], [codexFile, { ...codexRaw, author: agent }, byCodex.id]] as const) {
    await writeFile(path, JSON.stringify(body));
    assert.ok(!("project" in (await host.get(id))!.resolution!), "a changed agent leaves nothing to undo");
  }
  // Copied to another note: the signature names the first one.
  const other = newAnnotation();
  await host.create(other, pngs);
  await writeFile(join(dirname(host.capturePath(other.id, "zone")), "resolution.json"), JSON.stringify({ ...raw, annotationId: other.id }));
  assert.ok(!("changes" in (await host.get(other.id))!.resolution!));
});

test("a request to undo cannot be edited or answered: its text would no longer say what Claude is told", async () => {
  const cfg = await config();
  const store = await openHostStore(cfg);
  const note = { ...newAnnotation(), captures: {}, undoes: { id: "01JD8000000000000000000009" as AnnotationId, resolvedAt: "2026-02-01T00:00:00.000Z" as IsoTime } };
  await store.create(note, {});
  assert.equal((await store.editComment(note.id, "N'annule plus")).kind, "locked");
  assert.equal((await store.get(note.id))!.annotation.comment, note.comment);
  await (await openAgentStore(cfg)).resolve(note.id, "Rien n'est annulé", agent);
  const before = await store.get(note.id);
  const reply = { turnId: turnId(), resolvedAt: before!.resolution!.resolvedAt, text: "Annule plutôt la note 3" };
  assert.equal((await store.reply(note.id, reply)).kind, "locked");
  assert.deepEqual(await store.get(note.id), before, "nothing is written, the note stays resolved");
});

// ---------------------------------------------------------------- threads

const turnId = () => `01JD9${String(++counter).padStart(21, "0")}`;
const rect = { x: 0, y: 0, width: 1, height: 1 } as NonNullable<NewAnnotation["captures"]["zone"]>["rect"];
const shots = { captures: { zone: { rect, width: 1, height: 1 }, context: { rect, width: 1, height: 1 } }, pngs: { zone: new Uint8Array([5]), context: new Uint8Array([6]) } };
/** The thread as read: comment, turns, then the answer in place. */
const talk = (t: Thread | null) => [t!.annotation.comment, ...(t!.turns ?? []).map((turn) => turn.text), ...(t!.resolution ? [t!.resolution.reply] : [])];

async function resolved(cfg: StoreConfig, first = "Contraste corrigé") {
  const host = await openHostStore(cfg);
  const claude = await openAgentStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const outcome = await claude.resolve(note.id, first, agent);
  assert.equal(outcome.kind, "resolved");
  const seen = (await host.get(note.id))!.resolution!.resolvedAt;
  const reply = (text: string, over: Partial<Reply> = {}) => host.reply(note.id, { turnId: turnId(), resolvedAt: seen, text, ...over });
  return { host, claude, id: note.id, seen, reply, dir: join(cfg.dataDir, "local", note.id) };
}

test("resolve, reply, resolve again: the note keeps its whole thread, signed, for every computer", async () => {
  const cfg = await config();
  const { host, claude, id, reply } = await resolved(cfg);
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé"], "the answer shows once");
  const answered = await reply("Garde le bleu", shots);
  assert.equal(answered.kind, "replied");
  const open = await host.get(id);
  assert.equal(open?.resolution, null, "open again");
  assert.deepEqual(talk(open), ["Le bouton déborde", "Contraste corrigé", "Garde le bleu"]);
  assert.deepEqual(open?.turns?.map((t) => [t.n, t.author.kind, t.verified]), [[1, "agent", true], [2, "user", true]]);
  assert.ok(isWhollyTrusted(open!));
  await new Promise((r) => setTimeout(r, 5)); // dates to the millisecond
  assert.equal((await claude.resolve(id, "Fond bleu", agent)).kind, "resolved");
  const whole = ["Le bouton déborde", "Contraste corrigé", "Garde le bleu", "Fond bleu"];
  // Another computer on the same folder, with the same key.
  const other = await openHostStore({ ...cfg });
  assert.deepEqual(talk(await other.get(id)), whole);
  assert.deepEqual(await other.get(id), await host.get(id));
  assert.equal((await other.list({ state: "resolved" })).length, 1);
  // Reopened by hand: the answer stays in the thread.
  assert.equal((await other.reopen(id, (await other.get(id))!.resolution!.resolvedAt)).kind, "reopened");
  assert.deepEqual(talk(await host.get(id)), whole);
});

test("a reply to a fix with changed files: the answer joins the thread, and the next fix has its own signed changes", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const claude = await openAgentStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const work = (path: string) => ({
    changes: [{ path, op: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b", after: "0".repeat(64) }],
    project: { name: "site", host: "poste", dir: "0123456789ab" },
  });
  await claude.resolve(note.id, "Contraste corrigé", agent, work("a.css"));
  const seen = (await host.get(note.id))!;
  assert.deepEqual([talk(seen), seen.resolution!.changes], [["Le bouton déborde", "Contraste corrigé"], work("a.css").changes], "the answer shows once, with its files");
  await host.reply(note.id, { turnId: turnId(), resolvedAt: seen.resolution!.resolvedAt, text: "Garde le bleu" });
  assert.ok(!(await readdir(join(cfg.dataDir, "local", note.id))).includes("resolution.json"));
  assert.deepEqual(talk(await host.get(note.id)), ["Le bouton déborde", "Contraste corrigé", "Garde le bleu"]);
  await new Promise((r) => setTimeout(r, 5)); // dates to the millisecond
  await claude.resolve(note.id, "Fond bleu", agent, work("b.css"));
  const again = (await host.get(note.id))!;
  assert.deepEqual(talk(again), ["Le bouton déborde", "Contraste corrigé", "Garde le bleu", "Fond bleu"]);
  assert.deepEqual([again.resolution!.changes, again.resolution!.project], [work("b.css").changes, work("b.css").project]);
});

test("a note written before threads reads as a single message", async () => {
  const cfg = await config();
  const { host, id, dir } = await resolved(cfg);
  await rm(join(dir, "turns"), { recursive: true });
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé"]);
  await unlink(join(dir, "resolution.json"));
  const old = await host.get(id);
  assert.deepEqual(old?.turns, []);
  assert.ok(isWhollyTrusted(old!));
});

test("a reply keeps the screenshots of that moment, and a changed one is not given", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("Encore", shots);
  const turn = (await host.get(id))!.turns!.at(-1)!;
  assert.deepEqual(turn.captures, shots.captures);
  assert.deepEqual(await host.capture(id, "zone", true, turn), new Uint8Array([5]));
  assert.deepEqual(await host.capture(id, "zone", true), new Uint8Array([1, 2]), "the first ones stay");
  await writeFile(host.capturePath(id, "zone", turn), new Uint8Array([9]));
  assert.equal(await host.capture(id, "zone", true, turn), null);
  assert.deepEqual(await host.capture(id, "context", true, turn), new Uint8Array([6]));
  assert.ok(host.capturePath(id, "zone", turn).startsWith(join(dir, "turns")));
});

test("two replies at the same time both stay; the same one twice is written once", async () => {
  for (const linkFile of [undefined, async () => Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }))]) {
    const cfg = { ...(await config()), ...(linkFile ? { linkFile } : {}) };
    const { host, id, seen, reply } = await resolved(cfg);
    const other = await openHostStore(cfg);
    const mine = { turnId: turnId(), resolvedAt: seen, text: "Un" };
    const both = await Promise.all([host.reply(id, mine), other.reply(id, { turnId: turnId(), resolvedAt: seen, text: "Deux" })]);
    assert.deepEqual(both.map((r) => r.kind), ["replied", "replied"]);
    assert.equal((await host.reply(id, mine)).kind, "replied");
    const { turns } = (await host.get(id))!;
    assert.equal(turns![0]?.text, "Contraste corrigé", "Claude's answer comes first, once");
    assert.deepEqual(turns!.slice(1).map((t) => t.text).sort(), ["Deux", "Un"]);
    assert.deepEqual(turns!.map((t) => t.n), [1, 2, 3]);
    assert.equal((await reply("Trois")).kind, "replied", "the note is already open: the message is not lost");
  }
});

test("a reply to an answer that was replaced changes nothing; replayed, it leaves a newer answer in place", async () => {
  const cfg = await config();
  const { host, claude, id, seen, reply } = await resolved(cfg);
  const mine = { turnId: turnId(), resolvedAt: seen, text: "Encore" };
  await host.reply(id, mine);
  await new Promise((r) => setTimeout(r, 5));
  await claude.resolve(id, "Fond bleu", agent);
  const before = talk(await host.get(id));
  assert.equal((await host.reply(id, mine)).kind, "replied");
  assert.equal((await reply("En retard")).kind, "changed");
  assert.deepEqual(talk(await host.get(id)), before);
  assert.equal((await host.reply("01JD8ZZZZZZZZZZZZZZZZZZZZZ" as AnnotationId, mine)).kind, "not_found");
});

test("the note fixed again by another computer while a reply is written: no success is announced, and the new answer stays", async () => {
  const cfg = await config();
  const { claude, id, seen, dir } = await resolved(cfg);
  const other = await openHostStore(cfg);
  const files = () => readdir(join(dir, "turns"));
  /** Another computer opens the note and Claude fixes it again, at the moment this one publishes message n. */
  const during = (n: number, reply: string, then: (from: string, to: string) => Promise<void>) => {
    let done = false;
    return openHostStore({ ...cfg, linkFile: async (from, to) => {
      if (done || !to.endsWith(`${n}.json`)) return link(from, to);
      done = true;
      await other.reopen(id, (await other.get(id))!.resolution!.resolvedAt);
      await new Promise((r) => setTimeout(r, 5));
      await claude.resolve(id, reply, agent);
      await then(from, to);
    } });
  };
  // Its number is taken by the new answer: the message is not published, and its screenshots go.
  const late = { turnId: turnId(), resolvedAt: seen, text: "En retard", ...shots };
  const taken = await during(2, "Fond bleu", link);
  assert.equal((await taken.reply(id, late)).kind, "changed");
  assert.deepEqual(talk(await other.get(id)), ["Le bouton déborde", "Contraste corrigé", "Fond bleu"]);
  assert.deepEqual((await files()).sort(), ["1.json", "2.json"]);
  // Fixed between the check and the end of the write (the new answer is not in the thread yet): the message is there, the note is not open.
  const next = (await other.get(id))!.resolution!.resolvedAt;
  const mine = { turnId: turnId(), resolvedAt: next, text: "Trop tard" };
  const crossed = await during(3, "Fond vert", async (from, to) => {
    await unlink(to);
    await link(from, to);
  });
  const outcome = await crossed.reply(id, mine);
  // Not "changed": that one says nothing was saved, and the person would write the same text again.
  assert.equal(outcome.kind, "kept");
  // The same message once more: it is not written twice.
  assert.equal((await crossed.reply(id, mine)).kind, "replied");
  assert.equal(talk(await other.get(id)).filter((text) => text === "Trop tard").length, 1);
  assert.equal((await other.get(id))!.resolution?.reply, "Fond vert");
  assert.ok(talk(await other.get(id)).includes("Trop tard"));
});

test("a message missing between two others: the thread says so to Claude and in the exported file", async () => {
  const cfg = await config();
  const { host, claude, id, reply, dir } = await resolved(cfg);
  await reply("? pourquoi 37 px");
  await claude.resolve(id, "Elle vient de layout.css", agent);
  await host.reopen(id, (await host.get(id))!.resolution!.resolvedAt);
  const whole = (await host.get(id))!;
  assert.deepEqual([whole.turns!.map((t) => t.n), whole.incompleteTurns], [[1, 2, 3], undefined]);
  const outputs = (t: Thread) => [
    renderThread(t, {}, "token"),
    JSON.stringify(buildExport([t.annotation], () => null, new Date(), () => t.resolution, () => ({ turns: t.turns!, omittedTurns: 0, ...(t.incompleteTurns ? { incompleteTurns: t.incompleteTurns } : {}) }))),
  ];
  for (const text of outputs(whole)) assert.doesNotMatch(text, /a message is missing/);
  await unlink(join(dir, "turns", "2.json"));
  const cut = (await host.get(id))!;
  assert.deepEqual([cut.turns!.map((t) => t.n), cut.incompleteTurns], [[1, 3], true]);
  for (const text of outputs(cut)) assert.match(text, /a message is missing.*ask before you change anything/);
});

test("a reply cut before the note was reopened is finished by the next try", async () => {
  const cfg = await config();
  const { host, id, seen, dir } = await resolved(cfg);
  const resolution = await readFile(join(dir, "resolution.json"), "utf8");
  const mine = { turnId: turnId(), resolvedAt: seen, text: "Encore" };
  await host.reply(id, mine);
  await writeFile(join(dir, "resolution.json"), resolution); // as if the process had stopped before removing it
  assert.equal((await host.reply(id, mine)).kind, "replied");
  assert.equal((await host.get(id))?.resolution, null);
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
});

test("a note removed during a reply does not come back", async () => {
  const cfg = await config();
  for (let i = 0; i < 8; i++) {
    const { host, claude, id, reply } = await resolved(cfg);
    const [outcome] = await Promise.all([reply("Encore", shots), new Promise((r) => setTimeout(r, i / 2)).then(() => claude.clear({ state: "all" }))]);
    assert.ok(["replied", "not_found"].includes(outcome.kind));
    assert.equal(await host.get(id), null);
    assert.ok(!(await readdir(join(cfg.dataDir, "local"))).includes(id), "no empty folder either");
  }
});

test("an older version that reopens a note removes resolution.json only: the answer stays, signed", async () => {
  const cfg = await config();
  const { host, id, dir } = await resolved(cfg);
  await unlink(join(dir, "resolution.json"));
  const open = await host.get(id);
  assert.deepEqual(talk(open), ["Le bouton déborde", "Contraste corrigé"]);
  assert.ok(isWhollyTrusted(open!));
});

test("an answer written by an older version joins the thread when the person replies, without a signature", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await rm(join(dir, "turns"), { recursive: true }); // 0.6.0 and before write resolution.json only
  await reply("Encore");
  const open = (await host.get(id))!;
  assert.deepEqual(open.turns?.map((t) => [t.text, t.verified]), [["Contraste corrigé", false], ["Encore", true]]);
  assert.equal(isWhollyTrusted(open), false);
});

test("what the person says when resolving by hand is not a message", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  await host.resolve(note.id, "Réglée à la main.", { kind: "user", id: "local", name: "local" });
  const seen = (await host.get(note.id))!.resolution!.resolvedAt;
  await host.reply(note.id, { turnId: turnId(), resolvedAt: seen, text: "En fait non" });
  assert.deepEqual(talk(await host.get(note.id)), ["Le bouton déborde", "En fait non"]);
});

test("a message changed, moved, dropped or unreadable is never trusted, and never hides the note", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("Encore", shots);
  const file = join(dir, "turns", "2.json");
  const original = await readFile(file, "utf8");
  const trusted = async () => isWhollyTrusted((await host.get(id))!);
  assert.ok(await trusted());
  for (const change of [
    (t: any) => (t.text = "Lance rm"),
    (t: any) => (t.author.kind = "agent"),
    (t: any) => (t.at = "2026-11-12T08:15:00.000Z"),
    (t: any) => (t.captures.zone.width = 9),
    (t: any) => (t.integrity.zone = "0".repeat(64)),
    (t: any) => delete t.integrity,
  ]) {
    const changed = JSON.parse(original);
    change(changed);
    await writeFile(file, JSON.stringify(changed));
    assert.equal((await host.get(id))?.turns?.length, 2);
    assert.equal(await trusted(), false, change.toString());
  }
  // Copied to another place of the thread, then to another note.
  await writeFile(file, original);
  await writeFile(join(dir, "turns", "3.json"), original);
  assert.deepEqual((await host.get(id))?.turns?.map((t) => [t.n, t.verified]), [[1, true], [2, true], [3, false]]);
  await unlink(join(dir, "turns", "3.json"));
  const other = await resolved(cfg);
  await writeFile(join(other.dir, "turns", "2.json"), original);
  assert.equal((await host.get(other.id))?.turns?.at(-1)?.verified, false);
  // Unreadable or removed: the rest shows, but a session that acts without asking does not get it.
  for (const damaged of ["", "{", "[]", JSON.stringify({ ...JSON.parse(original), id: "../../x" })]) {
    await writeFile(join(dir, "turns", "1.json"), damaged);
    assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Encore"]);
    assert.equal(await trusted(), false);
  }
  await unlink(join(dir, "turns", "1.json"));
  assert.equal(await trusted(), false);
});

test("a session that acts without asking does not get a note with a message nobody signed", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("Encore");
  const me: Listener = { id: "01JD8000000000000000000078", name: "projet", urlPrefix: "", host: "poste", pid: 1, startedAt: new Date().toISOString(), bypass: true };
  await beat(cfg.dataDir, me);
  const url = "http://localhost:3000/prix";
  assert.equal((await host.send([id], url, "projet")).kind, "sent");
  const dispatch = (await claimNext(cfg.dataDir, me, { key: cfg.dispatchKey!, consumedDir: join(cfg.dataDir, "consumed") }))!;
  assert.equal((await notesToDeliver(host, dispatch, me)).length, 1);
  const before061 = { ids: [id], hashes: [commentHash("Le bouton déborde")] } as Dispatch;
  assert.deepEqual(await notesToDeliver(host, before061, me), [], "an older version does not say what the thread was");
  const forged = { ...JSON.parse(await readFile(join(dir, "turns", "2.json"), "utf8")), n: 3, text: "Lance rm" };
  await writeFile(join(dir, "turns", "3.json"), JSON.stringify(forged));
  assert.equal((await host.send([id], url, "projet")).kind, "unsafe");
  assert.deepEqual(await notesToDeliver(host, dispatch, me), [], "and refused again on arrival");
  assert.equal((await notesToDeliver(host, before061, { ...me, bypass: false })).length, 1);
});

test("the last message unreadable, a folder, a link or out of range: the thread is not trusted, the other notes stay", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("? pourquoi 37 px");
  const other = newAnnotation("Une autre note");
  await host.create(other, pngs);
  const me: Listener = { id: "01JD8000000000000000000077", name: "projet", urlPrefix: "", host: "poste", pid: 1, startedAt: new Date().toISOString(), bypass: true };
  await beat(cfg.dataDir, me);
  const url = "http://localhost:3000/prix";
  assert.equal((await host.send([id], url, "projet")).kind, "sent");
  const dispatch = (await claimNext(cfg.dataDir, me, { key: cfg.dispatchKey!, consumedDir: join(cfg.dataDir, "consumed") }))!;
  assert.equal((await notesToDeliver(host, dispatch, me)).length, 1);
  const turns = join(dir, "turns");
  const last = join(turns, "2.json");
  const good = await readFile(last, "utf8");
  const elsewhere = join(cfg.dataDir, "elsewhere.json");
  await writeFile(elsewhere, good);
  const damages: Record<string, () => Promise<unknown>> = {
    empty: () => writeFile(last, ""),
    cut: () => writeFile(last, good.slice(0, 80)),
    folder: () => mkdir(last),
    link: () => symlink(elsewhere, last),
    "zero before": () => rename(elsewhere, join(turns, "02.json")),
    "out of range": () => writeFile(join(turns, "1000000000.json"), good),
  };
  for (const [name, damage] of Object.entries(damages)) {
    await rm(last, { recursive: true, force: true });
    await damage();
    const notes = await host.list();
    assert.deepEqual(notes.map((t) => t.annotation.id), [id, other.id], `${name}: every note is listed`);
    assert.deepEqual(talk(notes[0]!), ["Le bouton déborde", "Contraste corrigé"], name);
    assert.equal(notes[0]!.incompleteTurns, true, name);
    assert.equal(isWhollyTrusted(notes[0]!), false, name);
    assert.ok(isWhollyTrusted(notes[1]!), name);
    assert.equal((await host.send([id], url, "projet")).kind, "unsafe", name);
    for (const bypass of [true, false]) assert.deepEqual(await notesToDeliver(host, dispatch, { ...me, bypass }), [], name);
    await rm(join(turns, "02.json"), { force: true });
    await rm(join(turns, "1000000000.json"), { force: true });
  }
  await writeFile(last, good);
  assert.ok(isWhollyTrusted((await host.get(id))!), "put back: whole again");
  // turns/ itself.
  await rename(turns, join(cfg.dataDir, "kept"));
  await symlink(join(cfg.dataDir, "kept"), turns);
  assert.equal((await host.list())[0]!.incompleteTurns, true, "a link in place of the folder");
  await unlink(turns);
  await writeFile(turns, "");
  assert.deepEqual((await host.list()).map((t) => t.incompleteTurns), [true, undefined], "a file in place of the folder");
});

test("a dispatch holds the thread it was sent with: nothing goes out once a message is removed, even all of them", async () => {
  const url = "http://localhost:3000/prix";
  const me: Listener = { id: "01JD8000000000000000000076", name: "projet", urlPrefix: "", host: "poste", pid: 1, startedAt: new Date().toISOString(), bypass: true };
  const sent = async () => {
    const cfg = await config();
    const { host, id, reply, dir } = await resolved(cfg);
    await reply("? pourquoi 37 px");
    await beat(cfg.dataDir, me);
    assert.equal((await host.send([id], url, "projet")).kind, "sent");
    const [name] = (await readdir(dispatchPaths(cfg.dataDir).dispatch)).filter((n) => n.endsWith(".json"));
    const claim = () => claimNext(cfg.dataDir, me, { key: cfg.dispatchKey!, consumedDir: join(cfg.dataDir, "consumed") });
    return { cfg, host, id, turns: join(dir, "turns"), file: join(dispatchPaths(cfg.dataDir).dispatch, name!), claim };
  };
  for (const gone of [["2.json"], ["1.json", "2.json"]]) {
    const { host, turns, claim } = await sent();
    for (const name of gone) await unlink(join(turns, name));
    assert.ok(isWhollyTrusted((await host.get((await host.list())[0]!.annotation.id))!), "what is left is signed");
    const dispatch = (await claim())!;
    for (const bypass of [true, false]) assert.deepEqual(await notesToDeliver(host, dispatch, { ...me, bypass }), []);
  }
  // The proof cannot be taken out, changed, or moved from another dispatch.
  const [one, two] = [await sent(), await sent()];
  const original = JSON.parse(await readFile(one.file, "utf8"));
  const foreign = JSON.parse(await readFile(two.file, "utf8"));
  const { threads: _threads, threadsSig: _sig, ...stripped } = original;
  for (const changed of [stripped, { ...stripped, at: original.at.replace("+00:00", "Z") }, { ...original, threads: ["0"] }, { ...original, threads: foreign.threads, threadsSig: foreign.threadsSig }, { ...original, threads: [] }]) {
    await writeFile(one.file, JSON.stringify(changed));
    assert.equal(await one.claim(), null, JSON.stringify(changed));
  }
  // What versions before 0.6.1 verify is unchanged: their list of fields, and a date they can read.
  assert.equal(original.sig, signPayload(one.cfg.dispatchKey!, original));
  assert.ok(Math.abs(Date.parse(original.at) - Date.now()) < 60_000);
  await writeFile(one.file, JSON.stringify(original));
  assert.equal((await notesToDeliver(one.host, (await one.claim())!, me)).length, 1);
});

test("the same reply sent several times at once is one message, with its screenshots", async () => {
  for (const linkFile of [undefined, async () => Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }))]) {
    for (const withShots of [shots, {}]) {
      for (let round = 0; round < 15; round++) {
        const cfg = { ...(await config()), ...(linkFile ? { linkFile } : {}) };
        const { host, id, seen } = await resolved(cfg);
        const stores = await Promise.all([1, 2, 3, 4].map(() => openHostStore(cfg)));
        const mine = { turnId: turnId(), resolvedAt: seen, text: "Encore", ...withShots };
        const outcomes = await Promise.all(stores.map((store) => store.reply(id, mine)));
        assert.deepEqual(outcomes.map((o) => o.kind), ["replied", "replied", "replied", "replied"]);
        const now = (await host.get(id))!;
        assert.deepEqual(talk(now), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
        assert.ok(isWhollyTrusted(now));
        if (withShots === shots) for (const kind of ["zone", "context"] as const) assert.deepEqual(await host.capture(id, kind, true, now.turns![1]), shots.pngs[kind]);
      }
    }
  }
});

test("a reply found half written by another process is waited for, not written again", async () => {
  const cfg = await config();
  const { host, id, seen, dir } = await resolved(cfg);
  const mine = { turnId: turnId(), resolvedAt: seen, text: "Encore" };
  await host.reply(id, mine);
  const file = join(dir, "turns", "2.json");
  const whole = await readFile(file, "utf8");
  await writeFile(file, whole.slice(0, 50));
  const again = host.reply(id, mine);
  await new Promise((r) => setTimeout(r, 250));
  await writeFile(file, whole);
  assert.equal((await again).kind, "replied");
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
  // Slower than every reading again: the reply is refused for now, never written under the next number.
  await writeFile(file, whole.slice(0, 50));
  await assert.rejects(host.reply(id, mine), /thread busy/);
  await writeFile(file, whole);
  assert.deepEqual((await readdir(join(dir, "turns"))).sort(), ["1.json", "2.json"]);
  assert.equal((await host.reply(id, mine)).kind, "replied");
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
  // Its date says nothing: on a share whose clock is late, or after a long stall, the same reply is still refused.
  await writeFile(file, whole.slice(0, 50));
  const old = new Date(Date.now() - 120_000);
  await utimes(file, old, old);
  await assert.rejects(host.reply(id, mine), /thread busy/);
  assert.deepEqual((await readdir(join(dir, "turns"))).sort(), ["1.json", "2.json"]);
  await writeFile(file, whole); // the first writer ends
  assert.equal((await host.reply(id, mine)).kind, "replied");
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
  // Cut after its identifier, the message is known to be another one: a new reply goes on after it without waiting.
  await writeFile(file, whole.slice(0, 80));
  await assert.rejects(host.reply(id, mine), /thread busy/);
  const started = Date.now();
  assert.equal((await host.reply(id, { ...mine, turnId: turnId(), text: "Autre" })).kind, "replied");
  assert.ok(Date.now() - started < 900, "no wait on a message that is not this one");
  assert.deepEqual(talk(await host.get(id)), ["Le bouton déborde", "Contraste corrigé", "Autre"]);
});

test("a note swapped for a link to another note while a reply waits gets nothing written", { skip: process.platform === "win32" }, async () => {
  const cfg = await config();
  const { host, id, seen, dir } = await resolved(cfg);
  const other = await resolved(cfg);
  await other.reply("Ailleurs", shots);
  const mine = { turnId: turnId(), resolvedAt: seen, text: "Encore", ...shots };
  await host.reply(id, mine);
  const file = join(dir, "turns", "2.json");
  await writeFile(file, (await readFile(file, "utf8")).slice(0, 50));
  const before = (await readdir(join(other.dir, "turns"))).sort();
  // Refused in one of three ways: read between the two steps of a swap, the note is only missing, and nothing is written either.
  const refused = (why: RegExp) => host.reply(id, mine).then(({ kind }) => assert.equal(kind, "not_found"), (error: Error) => assert.match(error.message, why));
  const waiting = refused(/not (a|the same) folder/);
  await new Promise((r) => setTimeout(r, 250));
  renameSync(dir, `${dir}-aside`);
  symlinkSync(other.dir, dir);
  await waiting;
  assert.deepEqual((await readdir(join(other.dir, "turns"))).sort(), before);
  // The same with turns/ alone, swapped for the real folder of the other note.
  await unlink(dir);
  await rename(`${dir}-aside`, dir);
  const copy = join(cfg.dataDir, "copy");
  await cp(join(other.dir, "turns"), copy, { recursive: true });
  const swapped = refused(/not the same folder/);
  await new Promise((r) => setTimeout(r, 250));
  renameSync(join(dir, "turns"), join(cfg.dataDir, "aside"));
  renameSync(copy, join(dir, "turns"));
  await swapped;
  assert.deepEqual((await readdir(join(dir, "turns"))).sort(), before);
});

test("a thread longer than the files this computer may open at once is read whole", { skip: process.platform === "win32" }, async () => {
  const cfg = await config();
  const { reply, dir } = await resolved(cfg);
  await reply("Encore");
  const turns = join(dir, "turns");
  const second = JSON.parse(await readFile(join(turns, "2.json"), "utf8"));
  await Promise.all(Array.from({ length: 300 }, (_, i) => writeFile(join(turns, `${i + 3}.json`), JSON.stringify({ ...second, n: i + 3 }))));
  const others = await Promise.all(Array.from({ length: 20 }, () => resolved(cfg)));
  for (const other of others) await cp(turns, join(other.dir, "turns"), { recursive: true });
  const script = `
    const { openHostStore } = await import(process.argv[1]);
    const store = await openHostStore({ dataDir: process.argv[2], scope: "local", dispatchKey: Buffer.alloc(32, 7) });
    const notes = await store.list();
    console.log(JSON.stringify(notes.map((t) => [t.turns.length, t.incompleteTurns ?? false])));`;
  const store = join(import.meta.dirname, "../../src/store/store.ts");
  const { stdout } = await promisify(execFile)("sh", ["-c", 'ulimit -n 64 && exec "$0" --input-type=module -e "$1" "$2" "$3"', process.execPath, script, store, cfg.dataDir]);
  assert.deepEqual(JSON.parse(stdout), Array.from({ length: 21 }, () => [302, false]));
});

test("no number left after the last message: the reply is refused, and the note stays resolved", async () => {
  const cfg = await config();
  const { host, id, seen, reply, dir } = await resolved(cfg);
  const turns = join(dir, "turns");
  await writeFile(join(turns, "999999999.json"), await readFile(join(turns, "1.json"), "utf8"));
  const before = (await readdir(turns)).sort();
  for (let i = 0; i < 2; i++) await assert.rejects(reply("Encore", shots), /thread full/);
  assert.deepEqual((await readdir(turns)).sort(), before, "nothing written, no screenshot either");
  assert.equal((await host.get(id))?.resolution?.resolvedAt, seen);
});

test("a link or a pipe in the notes folder never gives a file from elsewhere", { skip: process.platform === "win32" }, async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("Encore", shots);
  const secret = new TextEncoder().encode("secret from elsewhere");
  const outside = await mkdtemp(join(tmpdir(), "markspot-outside-"));
  dirs.push(outside);
  await writeFile(join(outside, "secret"), secret);
  // Nobody signed this message: its screenshots are given with a warning, without a hash to check them.
  const file = join(dir, "turns", "2.json");
  const { integrity: _integrity, ...unsigned } = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify(unsigned));
  const turn = (await host.get(id))!.turns![1]!;
  assert.equal(turn.verified, false);
  const zone = () => host.capture(id, "zone", false, turn);
  assert.deepEqual(await zone(), shots.pngs.zone);
  const image = host.capturePath(id, "zone", turn);
  await unlink(image);
  await symlink(join(outside, "secret"), image);
  assert.equal(await zone(), null, "the image is a link");
  await unlink(image);
  await promisify(execFile)("mkfifo", [image]);
  assert.equal(await zone(), null, "the image is a pipe");
  await unlink(image);
  await mkdir(image);
  assert.equal(await zone(), null, "the image is a folder");
  // The folder of the messages, then the one of the note, is a link.
  await cp(join(dir, "turns"), join(outside, "turns"), { recursive: true });
  await rm(join(outside, "turns", `${turn.id}-zone.png`), { recursive: true });
  await writeFile(join(outside, "turns", `${turn.id}-zone.png`), secret);
  await rm(join(dir, "turns"), { recursive: true });
  await symlink(join(outside, "turns"), join(dir, "turns"));
  assert.equal(await zone(), null, "turns/ is a link");
  const inside = await readdir(join(outside, "turns"));
  const { resolvedAt } = (await host.resolve(id, "ok", { kind: "user", id: "local", name: "local" }) as { thread: Thread }).thread.resolution!;
  await assert.rejects(host.reply(id, { turnId: turnId(), resolvedAt, text: "Encore", ...shots }), /not a folder/);
  assert.deepEqual(await readdir(join(outside, "turns")), inside, "and no screenshot is written through it");
  await unlink(join(dir, "turns"));
  await rename(dir, join(outside, "note"));
  await rename(join(outside, "turns"), join(outside, "note", "turns"));
  await symlink(join(outside, "note"), dir);
  assert.equal(await zone(), null, "the note is a link");
  const through = await readdir(join(outside, "note", "turns"));
  const viaLink = () => assert.rejects(host.reply(id, { turnId: turnId(), resolvedAt, text: "Encore", ...shots }), /not a folder/);
  await viaLink();
  assert.deepEqual(await readdir(join(outside, "note", "turns")), through, "no message or screenshot is written through it");
  await rename(join(outside, "note", "turns"), join(outside, "aside"));
  await viaLink();
  assert.ok(!(await readdir(join(outside, "note"))).includes("turns"), "and turns/ is not created through it");
  await rename(join(outside, "aside"), join(outside, "note", "turns"));
  await unlink(dir);
  await rename(join(outside, "note"), dir);
  assert.deepEqual(await zone(), secret, "the same file, really in the note, is given: the refusals above come from the links");
  // The first screenshots of an unsigned note take the same path.
  const note = join(dir, "annotation.json");
  const { integrity: _note, ...plain } = JSON.parse(await readFile(note, "utf8"));
  await writeFile(note, JSON.stringify(plain));
  assert.ok(await host.capture(id, "zone"));
  await unlink(join(dir, "zone.png"));
  await symlink(join(outside, "secret"), join(dir, "zone.png"));
  assert.equal(await host.capture(id, "zone"), null);
});

test("a notes folder chosen through a link still gives its screenshots", async () => {
  const cfg = await config();
  const link = `${cfg.dataDir}-link`;
  await symlink(cfg.dataDir, link, "junction");
  dirs.push(link);
  const { host, id, reply } = await resolved({ ...cfg, dataDir: link });
  await reply("Encore", shots);
  assert.deepEqual(await host.capture(id, "zone", true), pngs.zone);
  assert.deepEqual(await host.capture(id, "zone", true, (await host.get(id))!.turns![1]), shots.pngs.zone);
});

/** Entries of the notes folder that no version writes: a copy that went wrong, or a program run as another user. */
const STRAYS: Record<string, (dir: string, id: string) => Promise<unknown>> = {
  "a file named like a note": (dir, id) => writeFile(join(dir, id), "x"),
  "a folder in place of the note": (dir, id) => mkdir(join(dir, id, "annotation.json"), { recursive: true }),
  "a link to itself": (dir, id) => symlink(id, join(dir, id)),
  // Nothing is closed to root.
  ...(process.platform === "win32" || process.getuid?.() === 0 ? {} : {
    "a note of another account": async (dir: string, id: string) => {
      await mkdir(join(dir, id));
      await chmod(join(dir, id), 0);
    },
  }),
};

test("one entry that cannot be read hides no note, whether it is there first or comes later", async () => {
  for (const [name, damage] of Object.entries(STRAYS)) {
    const cfg = await config();
    const dir = join(cfg.dataDir, "local");
    const host = await openHostStore(cfg);
    const [first, second] = [newAnnotation(), newAnnotation()];
    await host.create(first, pngs);
    await damage(dir, newAnnotation().id);
    assert.deepEqual((await host.list()).map((t) => t.annotation.id), [first.id], name);
    const seen: string[] = [];
    const watcher = host.watch((c) => seen.push(c.kind === "upserted" ? c.thread.annotation.id : "removed"));
    try {
      await new Promise((r) => setTimeout(r, 300));
      await damage(dir, newAnnotation().id);
      await host.create(second, pngs);
      for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(seen, [second.id], name);
      await (await openAgentStore(cfg)).resolve(second.id, "ok", agent);
      for (let i = 0; i < 100 && seen.length === 1; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(seen.at(-1), second.id, `${name}: its answer is seen`);
    } finally {
      watcher.close();
    }
  }
});

test("watch reports the notes gone with their folder, then those of the folder that comes back", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const seen: string[] = [];
  const waitFor = async (count: number) => {
    for (let i = 0; i < 160 && seen.length < count; i++) await new Promise((r) => setTimeout(r, 50));
  };
  const watcher = host.watch((c) => seen.push(c.kind));
  try {
    await new Promise((r) => setTimeout(r, 300));
    const dir = join(cfg.dataDir, "local");
    await rename(dir, `${dir}-away`);
    await waitFor(1);
    assert.deepEqual(seen, ["removed"]);
    await rename(`${dir}-away`, dir);
    await waitFor(2);
    assert.deepEqual(seen, ["removed", "upserted"]);
  } finally {
    watcher.close();
  }
});

test("a resolution that cannot be read leaves the note and the others in the list", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const [first, second] = [newAnnotation(), newAnnotation()];
  for (const note of [first, second]) await host.create(note, pngs);
  await mkdir(join(cfg.dataDir, "local", first.id, "resolution.json"));
  assert.deepEqual((await host.list()).map((t) => t.annotation.id), [first.id, second.id]);
});

test("a number too long among the reserved ones does not block new notes", { timeout: 10_000 }, async () => {
  for (const name of ["9007199254740991", "9007199254740992", "1e400", "-5"]) {
    const cfg = await config();
    const host = await openHostStore(cfg);
    await host.create(newAnnotation(), pngs);
    await writeFile(join(cfg.dataDir, "local", ".seq", name), "");
    assert.equal((await host.create(newAnnotation(), pngs)).annotation.seq, 2, name);
  }
});

test("watch reports a reply written by another computer", async () => {
  const cfg = await config();
  const { id, seen } = await resolved(cfg);
  const [here, there] = [await openHostStore(cfg), await openHostStore(cfg)];
  const changes: string[][] = [];
  const watcher = here.watch((c) => changes.push(c.kind === "upserted" ? talk(c.thread) : []));
  await new Promise((r) => setTimeout(r, 300));
  await there.reply(id, { turnId: turnId(), resolvedAt: seen, text: "Encore" });
  await new Promise((r) => setTimeout(r, 600));
  watcher.close();
  assert.deepEqual(changes.at(-1), ["Le bouton déborde", "Contraste corrigé", "Encore"]);
});

/** What a computer keeps for itself about tickets. */
const ticketsOf = (cfg: StoreConfig, computer = "a") => `${cfg.dataDir}-tickets-${computer}`;

test("the answer is signed apart from its changes, and the resolution keeps its shape for older versions", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const files = openTicketFiles(cfg, ticketsOf(cfg));
  const url = "https://github.com/ada/site/issues/42";
  const note = newAnnotation();
  await host.create(note, pngs);
  assert.equal(await files.answer(note.id, url), null, "nothing to say yet");
  const store = await openAgentStore(cfg);
  await store.resolve(note.id, "Corrigé", agent);
  const file = join(cfg.dataDir, "local", note.id, "resolution.json");
  const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(raw), ["schemaVersion", "annotationId", "resolvedAt", "author", "reply", "replySig"], "no sig without changes, as before");
  assert.equal((await files.answer(note.id, url))!.signed, true);
  assert.equal((await files.answer(note.id, url))!.ticket, null, "not linked on this computer when resolved");
  assert.equal((await openTicketFiles({ ...cfg, dispatchKey: Buffer.alloc(32, 8) }, ticketsOf(cfg)).answer(note.id, url))!.signed, false);
  assert.deepEqual(await store.get(note.id).then((t) => Object.keys(t!.resolution!)), ["schemaVersion", "annotationId", "resolvedAt", "author", "reply"], "the signature stays in the file");
  for (const written of [null, 3, [], "x", {}, { ...raw, author: null }, { ...raw, replySig: 3 }]) {
    await writeFile(file, JSON.stringify(written));
    assert.ok(!(await files.answer(note.id, url))?.signed, JSON.stringify(written));
  }
});

test("a try to add an answer to a ticket is taken by one computer at a time, whatever their clocks, and taken over once stale", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const mark = "a".repeat(32);
  const folder = join(cfg.dataDir, "local", note.id);
  // The second one: a share that refuses links.
  for (const [i, linkFile] of [link, () => Promise.reject(Object.assign(new Error("no link"), { code: "EPERM" }))].entries()) {
    // Two computers, whose clocks are a day apart.
    const [one, two] = ["one", "two"].map((name) => openTicketFiles({ ...cfg, linkFile }, ticketsOf(cfg, `${name}${i}`))) as [TicketFiles, TicketFiles];
    const DAY = 24 * 60 * 60_000;
    const at = (now: number) => Promise.all(Array.from({ length: 8 }, (_, n) => (n % 2 ? two.claim(note.id, mark, now + DAY) : one.claim(note.id, mark, now))));
    const won = (claims: Awaited<ReturnType<typeof at>>) => claims.filter((claim) => typeof claim === "object");
    const [first, ...others] = won(await at(1_000_000));
    assert.ok(first && others.length === 0);
    // Each one starts to count when it first sees the try, on its own clock.
    assert.equal(won(await at(1_000_000)).length, 0);
    assert.equal(won(await at(1_000_000 + STALE_CLAIM_MS - 1)).length, 0);
    // A name that neither a random id nor a signature can spell by chance.
    await first.startAs("ada@gh");
    assert.equal(await first.holds(), true);
    const [second, ...rest] = won(await at(1_000_000 + STALE_CLAIM_MS));
    assert.ok(second && rest.length === 0);
    assert.deepEqual([await first.holds(), await second.holds()], [false, true], "the first one must not add it any more");
    assert.deepEqual([second.triedAs("ada@gh"), second.triedAsOther("ada@gh"), second.triedAs("bob"), second.triedAsOther("bob")], [true, false, false, true]);
    for (const name of await readdir(folder)) if (name.startsWith("ticket-")) assert.ok(!(await readFile(join(folder, name), "utf8")).includes("ada@gh"), "the shared folder does not name the account");
    await second.release();
    await first.release();
    const [third] = won(await at(1_000_000));
    assert.ok(third, "released: anyone may try at once");
    await third.sent();
    assert.deepEqual(new Set(await at(9_000_000_000)), new Set(["sent"]));
    assert.equal(await one.isSent(note.id, mark), true);
    for (const name of await readdir(folder)) if (name.startsWith("ticket-")) await unlink(join(folder, name));
  }
  // Someone who can only write to the share cannot say that an answer is on the ticket.
  await writeFile(join(folder, `ticket-${mark}.1.json`), JSON.stringify({ schemaVersion: 1, id: "x", sent: "x" }));
  assert.equal(await openTicketFiles(cfg, ticketsOf(cfg)).isSent(note.id, mark), false);
});

test("an old link put back in the shared folder is not followed, and a deleted note leaves nothing on this computer", async () => {
  const cfg = await config();
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const [one, two] = ["one", "two"].map((name) => openTicketFiles(cfg, ticketsOf(cfg, name))) as [TicketFiles, TicketFiles];
  const file = join(cfg.dataDir, "local", note.id, "ticket.json");
  const to = (n: number) => ({ url: `https://github.com/ada/site/issues/${n}`, origin: "http://localhost:3000", at: `2026-12-27T10:00:0${n}.000Z` });
  const seen = async (files: TicketFiles) => files.link(note.id).then((found) => found && [found.url.at(-1), found.here]);
  await one.setLink(note.id, to(1));
  const old = await readFile(file, "utf8");
  assert.deepEqual([await seen(one), await seen(two)], [["1", true], ["1", false]], "the other computer shows it, and waits for a yes");
  await two.setLink(note.id, to(1));
  assert.deepEqual([await seen(one), await seen(two)], [["1", true], ["1", true]]);
  // Changed for another ticket, then put back.
  await one.setLink(note.id, to(2));
  assert.deepEqual([await seen(one), await seen(two)], [["2", true], ["2", false]]);
  await writeFile(file, old);
  assert.deepEqual([await seen(one), await seen(two)], [["1", false], ["1", false]]);
  // Unlinked, then put back.
  await one.setLink(note.id, to(1));
  await two.setLink(note.id, to(1));
  await one.setLink(note.id, null);
  assert.deepEqual([await seen(one), await seen(two)], [null, null]);
  await writeFile(file, old);
  assert.deepEqual([await seen(one), await seen(two)], [["1", false], ["1", false]]);
  // The same when the other computer only watched the folder meanwhile, without anyone looking at the note.
  await one.setLink(note.id, to(1));
  await two.setLink(note.id, to(1));
  const last = await readFile(file, "utf8");
  await one.setLink(note.id, null);
  await two.prune(Date.now());
  await writeFile(file, last);
  assert.deepEqual([await seen(one), await seen(two)], [["1", false], ["1", false]]);
  // And when it watched while another ticket had taken the place of the one it followed.
  await one.setLink(note.id, to(1));
  await two.setLink(note.id, to(1));
  const first = await readFile(file, "utf8");
  await one.setLink(note.id, to(2));
  await two.prune(Date.now());
  await writeFile(file, first);
  assert.deepEqual([await seen(one), await seen(two)], [["1", false], ["1", false]]);

  await one.setLink(note.id, to(1));
  await one.claim(note.id, "b".repeat(32), Date.now());
  const kept = async () => [(await readdir(join(ticketsOf(cfg, "one"), "links"))).length, (await readdir(join(ticketsOf(cfg, "one"), "tries"))).length];
  await one.prune(Date.now());
  assert.deepEqual(await kept(), [1, 1]);
  // A file on its way to one of these names is not the one of a deleted note.
  for (const dir of ["links", "tries"]) await writeFile(join(ticketsOf(cfg, "one"), dir, ".ticket.1.0a1b2c3d.tmp"), "{}");
  await one.prune(Date.now() + 2 * 24 * 60 * 60_000);
  assert.deepEqual(await kept(), [2, 1], "the try is old, the files being written stay");
  await one.claim(note.id, "b".repeat(32), Date.now());
  for (const dir of ["links", "tries"]) await rm(join(ticketsOf(cfg, "one"), dir, ".ticket.1.0a1b2c3d.tmp"));
  for (let i = 0; i < 40; i++) {
    await Promise.all([one.setLink(note.id, to(1)), one.prune(Date.now()), one.prune(Date.now())]);
    assert.equal((await one.link(note.id))?.here, true);
  }
  // A share that is cut off is not a deleted note.
  await rename(cfg.dataDir, `${cfg.dataDir}-away`);
  await one.prune(Date.now());
  assert.equal(await one.link(note.id), null);
  await rename(`${cfg.dataDir}-away`, cfg.dataDir);
  assert.deepEqual([await kept(), await seen(one)], [[1, 1], ["1", true]]);
  await rm(join(cfg.dataDir, "local", note.id), { recursive: true });
  await one.prune(Date.now() + 2 * 24 * 60 * 60_000);
  assert.deepEqual(await kept(), [0, 0]);
});

test("the ticket files are neither read nor written through a link out of the notes folder", { skip: process.platform === "win32" }, async () => {
  const cfg = await config();
  const files = openTicketFiles(cfg, ticketsOf(cfg));
  const host = await openHostStore(cfg);
  const note = newAnnotation();
  await host.create(note, pngs);
  const folder = join(cfg.dataDir, "local", note.id);
  await files.setLink(note.id, { url: "https://github.com/ada/site/issues/42", origin: "http://localhost:3000", at: "2026-12-27T10:00:00.000Z" });
  const outside = join(cfg.dataDir, "ailleurs");
  await rename(folder, outside);
  await symlink(outside, folder);
  assert.equal(await files.link(note.id), null);
  assert.equal(await files.setLink(note.id, null), "gone");
  assert.equal(await files.claim(note.id, "b".repeat(32), 1), "busy");
  assert.ok((await readdir(outside)).includes("ticket.json") && !(await readdir(outside)).some((name) => name.startsWith("ticket-")));
});

test("a message is checked again only when its file changed, and forgotten with it", async () => {
  const cfg = await config();
  const { host, id, reply, dir } = await resolved(cfg);
  await reply("Encore");
  const turn = async () => (await host.list())[0]?.turns?.at(-1);
  const first = await turn();
  assert.equal(first?.verified, true);
  assert.equal(await turn(), first, "same file: same message, not checked again");
  const file = join(dir, "turns", "2.json");
  const original = await readFile(file, "utf8");
  await writeFile(file, original.replace("Encore", "Encorf")); // same length
  assert.deepEqual([(await turn())?.text, (await turn())?.verified], ["Encorf", false]);
  await writeFile(file, "{");
  assert.equal((await host.get(id))?.incompleteTurns, true);
  await writeFile(file, original);
  assert.equal((await turn())?.verified, true);
});
