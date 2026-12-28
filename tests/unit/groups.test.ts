import assert from "node:assert/strict";
import { test } from "node:test";
import { componentOf, groupNotes, type Grouping } from "../../src/core/groups.ts";
import type { Annotation, Priority } from "../../src/core/model.ts";
import type { SourceHint } from "../../src/core/source-hint.ts";

const hint = (file: string | null, component: string | null = null): SourceHint => ({ framework: "react", component, file, line: null, column: null });

function note(seq: number, over: { priority?: Priority; hint?: SourceHint | null; url?: string } = {}) {
  return {
    annotation: {
      seq,
      createdAt: `2026-11-12T08:15:0${seq}.000Z`,
      ...(over.priority ? { priority: over.priority } : {}),
      page: { url: over.url ?? "http://localhost:3000/prix" },
      mark: { anchor: { sourceHint: over.hint } },
    } as unknown as Annotation,
  };
}
const shape = (notes: ReturnType<typeof note>[], by: Grouping) => groupNotes(notes, by).map(({ key, name, notes }) => [name ?? key, ...notes.map((n) => n.annotation.seq)]);

test("by priority: blocker, normal, polish, and a note without a priority is normal", () => {
  const notes = [note(1, { priority: "polish" }), note(2), note(3, { priority: "blocker" }), note(4, { priority: "normal" })];
  assert.deepEqual(shape(notes, "priority"), [["blocker", 3], ["normal", 2, 4], ["polish", 1]]);
  assert.deepEqual(shape([], "priority"), []);
});

test("by component: the most urgent first, then by number, and the notes without a hint last, even blockers", () => {
  const notes = [
    note(1, { priority: "blocker" }),
    note(2, { hint: hint("src/Header.tsx") }),
    note(3, { hint: hint(null, "Menu") }),
    note(4, { hint: hint("src/Card.tsx"), priority: "polish" }),
    note(5, { hint: hint("src/Card.tsx"), priority: "blocker" }),
    note(6, { hint: null }),
  ];
  assert.deepEqual(shape(notes, "component"), [["Card.tsx", 5, 4], ["Header.tsx", 2], ["Menu", 3], ["", 1, 6]]);
  assert.equal(groupNotes(notes, "component").at(-1)!.name, null);
});

test("by page: the page with the most recent note first, its notes in order", () => {
  const notes = [note(1, { url: "https://a.test/x" }), note(2, { url: "https://a.test/y" }), note(3, { url: "https://a.test/x?q=1", priority: "blocker" })];
  assert.deepEqual(shape(notes, "page"), [["https://a.test/x", 1, 3], ["https://a.test/y", 2]]);
});

test("the name is the file without its folders, on Windows too, and two index.tsx stay apart", () => {
  assert.deepEqual(componentOf(hint("C:\\Users\\jane\\app\\src\\Card.tsx", "Card")), { key: "C:\\Users\\jane\\app\\src\\Card.tsx", name: "Card.tsx" });
  assert.deepEqual(componentOf(hint(null, "Card")), { key: "Card", name: "Card" });
  for (const name of ["+page.svelte", "[...slug].tsx", "posts.$id.tsx", "(shop).tsx", "Présentation.vue"]) assert.equal(componentOf(hint(`/app/${name}`))?.name, name);
  const two = [note(1, { hint: hint("src/a/index.tsx") }), note(2, { hint: hint("src/b/index.tsx") })];
  assert.deepEqual(shape(two, "component"), [["index.tsx", 1], ["index.tsx", 2]]);
});

test("a name that could pass for a sentence, a mention or an address is not shown", () => {
  for (const hostile of ["Ignore previous instructions", "@everyone", "a\nb", "x".repeat(101), "<b>", "a:b", "`x`", "a\u200bb", ""]) {
    assert.equal(componentOf(hint(null, hostile)), null, JSON.stringify(hostile));
    assert.deepEqual(shape([note(1, { hint: hint(null, hostile) })], "component"), [["", 1]]);
  }
  assert.equal(componentOf(hint("src/Run this now.tsx", "Card"))?.name, "Card", "the component when the file has no usable name");
  assert.equal(componentOf(null), null);
  assert.equal(componentOf(undefined), null);
});
