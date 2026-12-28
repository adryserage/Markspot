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
  assert.equal(compare(element(), element({ text: "Order" }))?.result, "changed");
});

test("differences of style, text and attributes changed, added and removed", () => {
  const after = element({
    text: "Order",
    attributes: { id: "buy", class: "button big", "data-new": "1" },
    styles: styles({ ...element().styles, color: "rgb(255, 255, 255)" }),
  });
  const before = element({ attributes: { id: "buy", class: "button", title: "Old" } });
  assert.deepEqual(compare(before, after)?.differences, [
    { name: "color", before: "rgb(1, 2, 3)", after: "rgb(255, 255, 255)" },
    { name: "text", before: "Buy", after: "Order" },
    { name: "class", before: "button", after: "button big" },
    { name: "title", before: "Old", after: null },
    { name: "data-new", before: null, after: "1" },
  ]);
});

test("a style that the note does not have is ignored", () => {
  assert.equal(compare(element(), element({ styles: styles({ ...element().styles, gap: "4px" }) }))?.result, "same");
});

test("width and height count only in the window of the note", () => {
  const after = element({ styles: styles({ ...element().styles, width: "50px", height: "40px" }) });
  assert.deepEqual(compare(element(), after)?.differences.map((d) => d.name), ["width", "height"]);
  for (const other of [{ width: 900 }, { height: 600 }, { devicePixelRatio: 2 }]) {
    assert.equal(compare(element(), after, { ...viewport, ...other })?.result, "same", JSON.stringify(other));
  }
  assert.equal(compareElement(annotation(element(), { viewport: undefined }), after, viewport)?.result, "same");
  assert.equal(compare(element(), after, { ...viewport, scrollX: 40, scrollY: 900 })?.result, "changed");
});

/** The styles whose value can follow the window, by themselves. */
const LAID_OUT = STYLE_PROPS.filter((p) => !["font-family", "font-weight", "color", "background-color", "border", "box-shadow", "opacity"].includes(p));
const otherWindows = [{ width: 600 }, { height: 600 }, { devicePixelRatio: 2 }].map((over) => ({ ...viewport, ...over }));
const styled = (over: Record<string, string>) => element({ styles: styles({ ...element().styles, "font-size": "20px", padding: "10px", border: "1px solid rgb(1, 2, 3)", ...over }) });

test("in another window, a font size or a padding that differs gives no result", () => {
  for (const over of [{ "font-size": "16px" }, { padding: "5px" }, { "font-size": "16px", padding: "5px", width: "50px" }]) {
    assert.equal(compare(styled({}), styled(over))?.result, "changed", "in the window of the note");
    for (const now of otherWindows) assert.equal(compare(styled({}), styled(over), now), null, JSON.stringify([over, now]));
    assert.equal(compareElement(annotation(styled({}), { viewport: undefined }), styled(over), viewport), null, "a window not known");
  }
});

test("a border of another width is a change, unless the zoom may explain it", () => {
  const [before, after] = [styled({ "font-size": "16px" }), styled({ border: "4px solid rgb(1, 2, 3)" })];
  for (const over of [{ height: 600 }, { width: 600 }, { width: 600, height: 600 }]) {
    const check = compare(before, after, { ...viewport, ...over });
    assert.deepEqual(check, { result: "changed", differences: [{ name: "border", before: "1px solid rgb(1, 2, 3)", after: "4px solid rgb(1, 2, 3)" }] }, JSON.stringify(over));
  }
  const thinner = styled({ "font-size": "16px", border: "0.909091px solid rgb(1, 2, 3)" });
  assert.equal(compare(before, thinner, { ...viewport, width: 1091, devicePixelRatio: 1.1 }), null);
  assert.equal(compareElement(annotation(before, { viewport: undefined }), thinner, viewport), null, "a window not known");
});

test("in another window, the look, the text and the attributes still tell a change, alone in the list", () => {
  const cases: [Seen, string][] = [
    ...Object.entries({ "font-family": "serif", "font-weight": "700", color: "red", "background-color": "red", "box-shadow": "red 0px 0px 1px", opacity: "0.5" })
      .map(([name, value]): [Seen, string] => [styled({ "font-size": "16px", [name]: value }), name]),
    [styled({ "font-size": "16px", border: "1px solid red" }), "border"],
    [styled({ "font-size": "16px", border: "0px none rgb(1, 2, 3)" }), "border"],
    [{ ...styled({ "font-size": "16px" }), text: "Order" }, "text"],
    [{ ...styled({ "font-size": "16px" }), attributes: { id: "buy", class: "big" } }, "class"],
  ];
  const before = styled({ "font-family": "sans-serif", "font-weight": "400", "background-color": "white", "box-shadow": "none", opacity: "1" });
  for (const [after, name] of cases) {
    const now = { ...after, styles: { ...before.styles, ...Object.fromEntries(Object.entries(after.styles).filter(([, value]) => value)) } };
    for (const window of otherWindows) {
      const check = compare(before, now, window);
      assert.equal(check?.result, "changed", name);
      assert.deepEqual(check.differences.map((d) => d.name), [name]);
    }
  }
});

test("property: in another window, the styles that follow it never give a change", () => {
  let seed = Number(process.env.MARKSPOT_FUZZ_SEED ?? 176);
  const int = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const some = () => styled(Object.fromEntries(LAID_OUT.map((p) => [p, ["", "1px", "2px", "auto"][int(4)]!])));
  for (let i = 0; i < 300; i++) {
    const [before, after] = [some(), some()];
    const differs = LAID_OUT.some((p) => p !== "width" && p !== "height" && before.styles[p] && before.styles[p] !== after.styles[p]);
    const expected = differs ? null : { result: "same", differences: [] };
    assert.deepEqual(compare(before, after, otherWindows[int(3)]), expected, `run ${i}`);
  }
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
  assert.equal(compareElement(annotation(long), reversed, viewport)?.result, "same");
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
    assert.equal(compareElement(annotation(seen), seen, viewport)?.result, "same");
  }
  const other = element({ text: `b${cutAt(ANCHOR_TEXT_MAX - 1)}` });
  assert.equal(compareElement(kept(element(cases[0])), other, viewport)?.result, "changed");
});

test("the color of a border of no width is not a difference, its style and width are", () => {
  const border = (value: string) => element({ styles: styles({ ...element().styles, border: value }) });
  assert.equal(compare(element(), border("0px none rgb(9, 9, 9)"))?.result, "same");
  assert.equal(compare(element(), border("0px solid rgb(1, 2, 3)"))?.result, "changed");
  assert.equal(compare(element(), border("1px none rgb(1, 2, 3)"))?.result, "changed");
});

const resolution = (kind: "agent" | "user" = "agent") =>
  ({ resolvedAt: RESOLVED, author: { kind, id: kind, name: kind }, reply: "Done" }) as unknown as Resolution;
const turn = (kind: "agent" | "user", text: string, id: string = kind) => ({ author: { kind, id, name: kind }, text }) as unknown as Turn;
const thread = (over: Record<string, unknown> = {}) => ({ annotation: annotation(), resolution: resolution(), turns: [] as Turn[], ...over });

test("only after a load of the page later than the fix", () => {
  assert.equal(canCheck(thread(), [], at - 1), false);
  assert.equal(canCheck(thread(), [], at), false);
  assert.equal(canCheck(thread(), [], at + 1), true);
});

test("a question is not checked, as a comment or as the last reply", () => {
  assert.equal(canCheck(thread({ annotation: annotation(element(), { comment: " ? why" }) }), [], at + 1), false);
  assert.equal(canCheck(thread({ turns: [turn("agent", "Done"), turn("user", "? why")] }), [], at + 1), false);
  assert.equal(canCheck(thread({ turns: [turn("user", "? why", "unsigned")] }), [], at + 1), false);
  const asked = annotation(element(), { comment: "? why" });
  assert.equal(canCheck(thread({ annotation: asked, turns: [turn("user", "Then fix it")] }), [], at + 1), true);
});

test("a fix undone by the agent is no longer checked", () => {
  const fix = thread();
  const undo = (resolution: object | null, over: object = {}) =>
    thread({ annotation: annotation(element(), { id: "1".repeat(26), undoes: { id: fix.annotation.id, resolvedAt: RESOLVED, ...over } }), resolution });
  const done = { ...resolution(), changes: [{ path: "a.css", diff: "" }] };
  assert.equal(canCheck(fix, [fix, undo(done)], at + 1), false);
  assert.equal(canCheck(fix, [undo(resolution()), fix, undo(done)], at + 1), false, "refused, then done");
  assert.equal(canCheck(fix, [fix, undo(null)], at + 1), true, "still open");
  assert.equal(canCheck(fix, [fix, undo(resolution())], at + 1), true, "refused");
  assert.equal(canCheck(fix, [fix, undo(done, { resolvedAt: "2026-01-01T10:00:00.000Z" })], at + 1), true, "of an earlier fix");
  assert.equal(canCheck(fix, [fix, undo(done, { id: "2".repeat(26) })], at + 1), true, "of another note");
});

test("neither a note resolved by hand, a request to undo, an MCP note nor an incomplete thread", () => {
  const not = [
    { resolution: null },
    { resolution: resolution("user") },
    { annotation: annotation(element(), { undoes: { id: "1".repeat(26), resolvedAt: RESOLVED } }) },
    { annotation: annotation(element(), { source: { kind: "mcp", trust: "owner" } }) },
    { incompleteTurns: true },
  ];
  for (const over of not) assert.equal(canCheck(thread(over), [], at + 1), false, Object.keys(over).join());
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
