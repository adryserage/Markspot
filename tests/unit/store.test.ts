import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { CODEX, LOCAL_SCOPE, STYLE_PROPS, type AnnotationId, type IsoTime, type NewAnnotation } from "../../src/core/model.ts";
import { NewAnnotationSchema } from "../../src/core/schema.ts";
import { beat, commentHash, notesToDeliver, removeBeat, type Dispatch, type Listener } from "../../src/store/dispatch.ts";
import { signOption } from "../../src/store/integrity.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";
import { openAgentStore, openHostStore, readAlwaysListen, readDesktopSend, readWakeUp, type StoreConfig } from "../../src/store/store.ts";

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

test("a request to undo cannot be edited: its text would no longer say what Claude is told", async () => {
  const store = await openHostStore(await config());
  const note = { ...newAnnotation(), captures: {}, undoes: { id: "01JD8000000000000000000009" as AnnotationId, resolvedAt: "2026-02-01T00:00:00.000Z" as IsoTime } };
  await store.create(note, {});
  assert.equal((await store.editComment(note.id, "N'annule plus")).kind, "locked");
  assert.equal((await store.get(note.id))!.annotation.comment, note.comment);
});
