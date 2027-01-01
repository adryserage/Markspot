import assert from "node:assert/strict";
import { test } from "node:test";
import { buildExport, exportFileName } from "../../src/core/export.ts";
import { setLang } from "../../src/core/i18n.ts";
import type { Annotation, Turn } from "../../src/core/model.ts";

const note = (seq: number) => ({ id: `id${seq}`, seq, comment: `note ${seq}` }) as unknown as Annotation;

test("buildExport sorts by pin number and attaches both captures, null when missing", () => {
  const file = buildExport(
    [note(2), note(1)],
    (a, kind) => (a.seq === 2 && kind === "context" ? null : `${a.id}-${kind}`),
    new Date("2026-11-12T08:15:00Z"),
  );
  assert.equal(file.format, "markspot-export");
  assert.equal(file.exportedAt, "2026-11-12T08:15:00.000Z");
  assert.deepEqual(file.annotations.map((a) => a.seq), [1, 2]);
  assert.deepEqual(file.annotations[0]?.png, { zone: "id1-zone", context: "id1-context" });
  assert.deepEqual(file.annotations[1]?.png, { zone: "id2-zone", context: null });
});

test("buildExport tells which notes are resolved", () => {
  const resolution = { schemaVersion: 1, annotationId: "id1", resolvedAt: "2026-11-12T09:00:00.000Z", author: { kind: "user", id: "local", name: "local" }, reply: "Réglée à la main." } as const;
  const file = buildExport([note(1), note(2)], () => null, new Date(), (a) => (a.seq === 1 ? (resolution as never) : null));
  assert.deepEqual(file.annotations.map((a) => [a.seq, a.state, a.resolution?.reply ?? null]), [
    [1, "resolved", "Réglée à la main."],
    [2, "open", null],
  ]);
});

test("buildExport keeps the thread of each note, and an empty one for the others", () => {
  const turns = [{ n: 1, text: "Fait" }, { n: 2, text: "Pas encore" }] as Turn[];
  const file = buildExport([note(1), note(2)], () => null, new Date(), () => null, (a) => (a.seq === 1 ? { turns, omittedTurns: 0 } : undefined));
  assert.deepEqual(file.annotations.map((a) => a.turns.map((t) => t.text)), [["Fait", "Pas encore"], []]);
  assert.deepEqual(buildExport([note(1)], () => null, new Date()).annotations[0]?.turns, []);
});

test("buildExport says how many messages are missing, and nothing for a whole thread", () => {
  const file = buildExport([note(1), note(2)], () => null, new Date(), () => null, (a) => ({ turns: [], omittedTurns: a.seq === 1 ? 3 : 0 }));
  assert.equal(file.annotations[0]?.omittedTurns, 3);
  assert.ok(!("omittedTurns" in file.annotations[1]!));
});

test("buildExport warns about a thread with an unreadable message, and says nothing for a whole one", () => {
  const file = buildExport([note(1), note(2)], () => null, new Date(), () => null, (a) => ({ turns: [], omittedTurns: 0, ...(a.seq === 1 ? { incompleteTurns: true as const } : {}) }));
  assert.equal(file.annotations[0]?.incompleteTurns, true);
  assert.match(file.annotations[0]?.warning ?? "", /ask before you change anything/);
  assert.ok(!("incompleteTurns" in file.annotations[1]!) && !("warning" in file.annotations[1]!));
});

test("the downloaded file holds the queue and the notes with a thread, each once", async () => {
  const kept: Record<string, unknown> = { "ann:q": { ...note(4), id: "q" }, "png:q:zone": "Zq", "ann:both": { ...note(2), id: "both" }, "png:both:zone": "Zb", "res:q": { annotationId: "q", reply: "Réglée" }, "draft:x": {} };
  const local = { getKeys: async () => Object.keys(kept), get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => k in kept).map((k) => [k, kept[k]])) };
  Object.assign(globalThis, { chrome: { storage: { local } } });
  const { exportAll } = await import("../../extension/src/local-store.ts");
  const view = (seq: number, id: string, texts: string[], resolution: object | null = null) =>
    ({ annotation: { ...note(seq), id }, resolution, turns: texts.map((text, i) => ({ n: i + 1, text })), omittedTurns: 0, pending: false, copied: false }) as never;
  const file = await exportAll(new Date(), [view(1, "h", ["Fait", "Encore"], { reply: "Refait" }), { ...(view(2, "both", ["Fait"]) as object), incompleteTurns: true } as never]);
  assert.deepEqual(file.annotations.map((a) => a.incompleteTurns), [undefined, true, undefined]);
  assert.deepEqual(file.annotations.map((a) => [a.id, a.turns.map((t) => t.text), a.resolution?.reply ?? null, a.png.zone]), [
    ["h", ["Fait", "Encore"], "Refait", null],
    ["both", ["Fait"], null, "Zb"],
    ["q", [], "Réglée", "Zq"],
  ]);
  assert.deepEqual((await exportAll(new Date(), [])).annotations.map((a) => a.id), ["both", "q"], "without the local program, the queue alone");
});

test("a note saved after its screenshot expired says so in the language of the person", async () => {
  Object.assign(globalThis, { chrome: { storage: { local: { get: async () => ({}) } } } });
  const { createFromDraft } = await import("../../extension/src/local-store.ts");
  setLang("fr");
  await assert.rejects(createFromDraft("x", () => assert.fail("nothing to build")), /la capture a expiré/);
  setLang("en");
  await assert.rejects(createFromDraft("x", () => assert.fail("nothing to build")), /the screenshot expired/);
});

test("a copied note is kept with its last message; one copied by an older version has none", async () => {
  const kept: Record<string, unknown> = { copied: ["old", 3, "a:t1"] };
  Object.assign(globalThis, { chrome: { storage: { local: { get: async (key: string) => ({ [key]: kept[key] }), set: async (all: object) => Object.assign(kept, all) } } } });
  const { copiedNotes, setCopied } = await import("../../extension/src/local-store.ts");
  const read = await copiedNotes();
  assert.deepEqual([...read], [["old", ""], ["a", "t1"]]);
  await setCopied(read.set("b", ""));
  assert.deepEqual(await copiedNotes(), read);
});

test("exportFileName uses local time and no character Windows refuses", () => {
  const name = exportFileName(new Date(2026, 10, 12, 8, 5));
  assert.equal(name, "markspot-notes-2026-11-12-0805.json");
  assert.doesNotMatch(name, /[<>:"/\\|?*]/);
});
