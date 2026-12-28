import assert from "node:assert/strict";
import { test } from "node:test";
import { canCheck, compareElement, type Seen } from "../../src/core/check.ts";
import { ANCHOR_TEXT_MAX, ATTRIBUTE_NAME_MAX, STYLE_PROPS, VALUE_MAX, type Annotation, type ComputedStyles, type Resolution, type Turn, type Viewport } from "../../src/core/model.ts";
import { NewAnnotationSchema } from "../../src/core/schema.ts";

const RESOLVED = "2026-01-02T10:00:00.000Z";
const at = Date.parse(RESOLVED);
const viewport: Viewport = { width: 1200, height: 800, devicePixelRatio: 1, scrollX: 0, scrollY: 0 };
const styles = (all: Record<string, string> = {}) =>
  Object.fromEntries(STYLE_PROPS.map((p) => [p, all[p] ?? ""])) as ComputedStyles;
const element = (over: Partial<Seen> = {}): Seen => ({
  text: "Buy",
  attributes: { id: "buy", class: "button" },
  styles: styles({ color: "rgb(1, 2, 3)", width: "100px", height: "20px", border: "0px none rgb(1, 2, 3)" }),
  ...over,
});
const annotation = (seen: Seen = element(), over: Record<string, unknown> = {}) =>
  NewAnnotationSchema.parse({
    id: "0".repeat(26),
    scope: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
    author: { kind: "user", id: "local", name: "local" },
    source: { kind: "extension", trust: "owner" },
    page: { url: "http://site.test/", title: "" },
    mark: {
      kind: "element",
      anchor: { selector: "#buy", tag: "button", role: null, ...seen },
      rect: { x: 0, y: 0, width: 1, height: 1 },
      rectInAnchor: { x: 0, y: 0, width: 1, height: 1 },
    },
    viewport,
    comment: "Green",
    captures: {},
    ...over,
  }) as unknown as Annotation;

/** Kept as the browser does: half an emoji, left by a cut, becomes U+FFFD on its way to the storage. */
const kept = (seen: Seen) => {
  const note = annotation(seen);
  const whole = (all: object) => Object.fromEntries(Object.entries(all).map(([name, value]) => [name.toWellFormed(), (value as string).toWellFormed()]));
  const { anchor } = note.mark;
  Object.assign(anchor, { text: anchor.text.toWellFormed(), attributes: whole(anchor.attributes), styles: whole(anchor.styles) });
  return note;
};

const compare = (before: Seen, after: Seen | null, now: Viewport = viewport) => compareElement(annotation(before), after, now);

test("the three results", () => {
  assert.deepEqual(compare(element(), element()), { result: "same", differences: [] });
  assert.deepEqual(compare(element(), null), { result: "missing", differences: [] });
  assert.equal(compare(element(), element({ text: "Order" })).result, "changed");
});

test("differences of style, text and attributes changed, added and removed", () => {
  const after = element({
    text: "Order",
    attributes: { id: "buy", class: "button big", "data-new": "1" },
    styles: styles({ ...element().styles, color: "rgb(255, 255, 255)" }),
  });
  const before = element({ attributes: { id: "buy", class: "button", title: "Old" } });
  assert.deepEqual(compare(before, after).differences, [
    { name: "color", before: "rgb(1, 2, 3)", after: "rgb(255, 255, 255)" },
    { name: "text", before: "Buy", after: "Order" },
    { name: "class", before: "button", after: "button big" },
    { name: "title", before: "Old", after: null },
    { name: "data-new", before: null, after: "1" },
  ]);
});

test("a style that the note does not have is ignored", () => {
  assert.equal(compare(element(), element({ styles: styles({ ...element().styles, gap: "4px" }) })).result, "same");
});

test("width and height count only in the window of the note", () => {
  const after = element({ styles: styles({ ...element().styles, width: "50px", height: "40px" }) });
  assert.deepEqual(compare(element(), after).differences.map((d) => d.name), ["width", "height"]);
  for (const other of [{ width: 900 }, { height: 600 }, { devicePixelRatio: 2 }]) {
    assert.equal(compare(element(), after, { ...viewport, ...other }).result, "same", JSON.stringify(other));
  }
  assert.equal(compareElement(annotation(element(), { viewport: undefined }), after, viewport).result, "same");
  assert.equal(compare(element(), after, { ...viewport, scrollX: 40, scrollY: 900 }).result, "changed");
});

test("long values and more than 40 attributes are not differences", () => {
  const many = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`data-${i}-${"n".repeat(i === 3 ? 80 : 0)}`, "v".repeat(300)]));
  const long = element({
    text: "t".repeat(ANCHOR_TEXT_MAX + 20),
    attributes: many,
    styles: styles({ "box-shadow": "s".repeat(400) }),
  });
  assert.deepEqual(compare(long, long), { result: "same", differences: [] });
  // Kept in another order by the browser's storage: the same attributes.
  const reversed = element({ ...long, attributes: Object.fromEntries(Object.entries(many).reverse()) });
  assert.equal(compareElement(annotation(long), reversed, viewport).result, "same");
});

test("an emoji cut in half is not a difference, in the text, a style, an attribute or its name", () => {
  const cutAt = (max: number) => `${"a".repeat(max - 1)}😀 more`;
  const cases: Partial<Seen>[] = [
    { text: cutAt(ANCHOR_TEXT_MAX) },
    { styles: styles({ "font-family": cutAt(VALUE_MAX) }) },
    { attributes: { title: cutAt(VALUE_MAX) } },
    { attributes: { [cutAt(ATTRIBUTE_NAME_MAX)]: "1" } },
  ];
  for (const over of cases) {
    const seen = element(over);
    assert.match(JSON.stringify(kept(seen)), /\uFFFD/);
    // The overlay may read the element already cut, or not.
    const cut = { ...seen, text: seen.text.slice(0, ANCHOR_TEXT_MAX) };
    for (const now of [seen, cut]) assert.deepEqual(compareElement(kept(seen), now, viewport), { result: "same", differences: [] });
    assert.equal(compareElement(annotation(seen), seen, viewport).result, "same");
  }
  const other = element({ text: `b${cutAt(ANCHOR_TEXT_MAX - 1)}` });
  assert.equal(compareElement(kept(element(cases[0])), other, viewport).result, "changed");
});

test("the color of a border of no width is not a difference, its style and width are", () => {
  const border = (value: string) => element({ styles: styles({ ...element().styles, border: value }) });
  assert.equal(compare(element(), border("0px none rgb(9, 9, 9)")).result, "same");
  assert.equal(compare(element(), border("0px solid rgb(1, 2, 3)")).result, "changed");
  assert.equal(compare(element(), border("1px none rgb(1, 2, 3)")).result, "changed");
});

const resolution = (kind: "agent" | "user" = "agent") =>
  ({ resolvedAt: RESOLVED, author: { kind, id: kind, name: kind }, reply: "Done" }) as unknown as Resolution;
const turn = (kind: "agent" | "user", text: string, id: string = kind) => ({ author: { kind, id, name: kind }, text }) as unknown as Turn;
const thread = (over: Record<string, unknown> = {}) => ({ annotation: annotation(), resolution: resolution(), turns: [] as Turn[], ...over });

test("only after a load of the page later than the fix", () => {
  assert.equal(canCheck(thread(), at - 1), false);
  assert.equal(canCheck(thread(), at), false);
  assert.equal(canCheck(thread(), at + 1), true);
});

test("a question is not checked, as a comment or as the last reply", () => {
  assert.equal(canCheck(thread({ annotation: annotation(element(), { comment: " ? why" }) }), at + 1), false);
  assert.equal(canCheck(thread({ turns: [turn("agent", "Done"), turn("user", "? why")] }), at + 1), false);
  assert.equal(canCheck(thread({ turns: [turn("user", "? why", "unsigned")] }), at + 1), false);
  const asked = annotation(element(), { comment: "? why" });
  assert.equal(canCheck(thread({ annotation: asked, turns: [turn("user", "Then fix it")] }), at + 1), true);
});

test("neither a note resolved by hand, a request to undo, an MCP note nor an incomplete thread", () => {
  const not = [
    { resolution: null },
    { resolution: resolution("user") },
    { annotation: annotation(element(), { undoes: { id: "1".repeat(26), resolvedAt: RESOLVED } }) },
    { annotation: annotation(element(), { source: { kind: "mcp", trust: "owner" } }) },
    { incompleteTurns: true },
  ];
  for (const over of not) assert.equal(canCheck(thread(over), at + 1), false, Object.keys(over).join());
});

test("property: an element compared to its own note is always the same", () => {
  let seed = Number(process.env.MARKSPOT_FUZZ_SEED ?? 144);
  const int = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const text = (max: number) => Array.from({ length: int(max) }, () => "a b?0px é😀"[int(10)]).join("");
  for (let i = 0; i < 300; i++) {
    const seen = element({
      text: text(120),
      attributes: Object.fromEntries(Array.from({ length: int(60) }, (_, n) => [`data-${n}${text(90)}`, text(300)])),
      styles: styles(Object.fromEntries(STYLE_PROPS.map((p) => [p, int(3) === 0 ? "" : text(260)]))),
    });
    for (const note of [annotation(seen), kept(seen)]) {
      assert.deepEqual(compareElement(note, seen, viewport), { result: "same", differences: [] }, `run ${i}`);
    }
  }
});
