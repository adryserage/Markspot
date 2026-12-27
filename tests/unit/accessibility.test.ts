import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCESSIBILITY_BUDGET,
  cleanAccessibility,
  contrastOf,
  describeAccessibility,
  implicitRole,
  isSolid,
  layOn,
  parseColor,
  pixelsOf,
  requiredRatio,
  writtenRole,
  type Accessibility,
  type Color,
} from "../../src/core/accessibility.ts";

const button: Accessibility = {
  role: "button",
  implicit: true,
  name: null,
  nameFrom: null,
  states: [],
  contrast: { text: "#9aabbc", background: "#ffffff", ratio: 2.35, required: 4.5 },
  ancestors: [{ role: "navigation", name: "Principal" }, { role: "list", name: null }, { role: "listitem", name: null }],
  children: [],
};

/** The contrast of a text through the layers around it, the closest first: [background, opacity]. */
function contrast(text: string, ...layers: Array<[background: string, opacity?: number]>) {
  let pixels = pixelsOf(parseColor(text)!);
  for (const [background, opacity] of layers) pixels = layOn(pixels, parseColor(background)!, opacity);
  return contrastOf(pixels, 4.5);
}
const CLEAR = "rgba(0, 0, 0, 0)";

test("the contrast of known pairs, always rounded down", () => {
  for (const [text, background, ratio] of [
    ["#000000", "#ffffff", 21],
    ["#ffffff", "#000000", 21],
    ["#ffffff", "#ffffff", 1],
    ["#767676", "#ffffff", 4.54],
    ["#777777", "#ffffff", 4.47],
    ["#9aabbc", "#ffffff", 2.35],
    ["#ff0000", "#ffffff", 3.99],
  ] as const) assert.deepEqual(contrast(text, [background]), { text, background, ratio, required: 4.5 });
  const line = (text: string) => describeAccessibility({ ...button, contrast: contrast(text, ["#ffffff"]) })[1];
  assert.equal(line("#767676"), "contrast: 4.54:1 (#767676 on #ffffff), AA asks for 4.5:1, passes");
  assert.equal(line("#777777"), "contrast: 4.47:1 (#777777 on #ffffff), AA asks for 4.5:1, fails", "4.478 is not shown as 4.5");
});

test("a background is inherited from the ancestors, and an empty page is white", () => {
  assert.deepEqual(contrast("rgb(255, 255, 255)", [CLEAR], [CLEAR], ["rgb(0, 0, 0)"], ["rgb(255, 0, 0)"]), { text: "#ffffff", background: "#000000", ratio: 21, required: 4.5 });
  assert.deepEqual(contrast("rgb(0, 0, 0)", [CLEAR], [CLEAR]), { text: "#000000", background: "#ffffff", ratio: 21, required: 4.5 });
});

test("opacity on the text, on a parent with a background, and on two levels", () => {
  // Half black on white: 127.5, rounded up.
  assert.deepEqual(contrast("rgb(0, 0, 0)", [CLEAR, 0.5], ["rgb(255, 255, 255)"]), { text: "#808080", background: "#ffffff", ratio: 3.94, required: 4.5 });
  assert.deepEqual(contrast("rgba(0, 0, 0, 0.5)", ["rgb(255, 255, 255)"]), contrast("rgb(0, 0, 0)", [CLEAR, 0.5], ["rgb(255, 255, 255)"]), "the alpha of the text does the same");
  // White on black, faded together on white: the background changes too, the text does not.
  assert.deepEqual(contrast("rgb(255, 255, 255)", [CLEAR], ["rgb(0, 0, 0)", 0.5], ["rgb(255, 255, 255)"]), { text: "#ffffff", background: "#808080", ratio: 3.94, required: 4.5 });
  // Black at 0.5 on red, the whole at 0.5 on white: (128, 0, 0) then (191, 128, 128); red then (255, 128, 128).
  const { text, background } = contrast("rgb(0, 0, 0)", [CLEAR, 0.5], ["rgb(255, 0, 0)", 0.5], ["rgb(255, 255, 255)"]) as { text: string; background: string };
  assert.deepEqual([text, background], ["#bf8080", "#ff8080"]);
  const faded = layOn(pixelsOf([0, 0, 0, 1]), [1, 1, 1, 1], 0.3);
  assert.equal(isSolid(faded), false);
  assert.equal(isSolid(layOn(faded, [1, 1, 1, 1])), true);
});

test("the large text of WCAG AA: 24 px, or 18.66 px in bold", () => {
  assert.deepEqual([requiredRatio(24, 400), requiredRatio(23.9, 400), requiredRatio(18.66, 700), requiredRatio(18.66, 600), requiredRatio(18.6, 900)], [3, 4.5, 3, 4.5, 4.5]);
});

test("the colors the browser gives are read, any other form is refused", () => {
  const read = (text: string) => parseColor(text)?.map((n) => Math.round(n * 1000) / 1000) as Color | undefined;
  assert.deepEqual(read("rgb(255, 0, 51)"), [1, 0, 0.2, 1]);
  assert.deepEqual(read("rgba(255, 0, 51, 0.5)"), [1, 0, 0.2, 0.5]);
  assert.deepEqual(read("rgb(255 0 51 / 0.5)"), [1, 0, 0.2, 0.5]);
  assert.deepEqual(read("color(srgb 1.2 -0.1 none / 0.25)"), [1, 0, 0, 0.25], "out of the range: brought back to it");
  assert.deepEqual(read("#ff0033"), [1, 0, 0.2, 1]);
  for (const text of ["", "red", "oklch(0.7 0.1 200)", "color(display-p3 1 0 0)", "rgb(1, 2)", "rgb(1, 2, x)", "rgb(1, 2, 3, 4, 5)", "#fff"]) assert.equal(parseColor(text), null, text);
});

test("the role attribute: its first known word, unless it takes away a focusable element", () => {
  assert.equal(writtenRole("BUTTON link", true), "button");
  assert.equal(writtenRole("widget unknown tab", true), "tab", "an abstract or unknown role is skipped");
  assert.equal(writtenRole("image", true), "img");
  assert.equal(writtenRole("none", true), "none");
  assert.equal(writtenRole("presentation", false), null);
  for (const nothing of [null, "", "constructor"]) assert.equal(writtenRole(nothing, true), null);
});

test("the implicit role depends on the tag and on what is around", () => {
  const cases: Array<[Parameters<typeof implicitRole>[0], ReturnType<typeof implicitRole>]> = [
    [{ tag: "button" }, "button"],
    [{ tag: "a", href: true }, "link"],
    [{ tag: "a" }, "generic"],
    [{ tag: "img" }, "img"],
    [{ tag: "img", emptyAlt: true }, "none"],
    [{ tag: "section" }, "generic"],
    [{ tag: "section", named: true }, "region"],
    [{ tag: "form" }, "generic"],
    [{ tag: "form", named: true }, "form"],
    [{ tag: "header" }, "banner"],
    [{ tag: "header", inSection: true }, "generic"],
    [{ tag: "footer" }, "contentinfo"],
    [{ tag: "footer", inMain: true }, "generic"],
    [{ tag: "aside", inMain: true }, "complementary"],
    [{ tag: "input", type: "text" }, "textbox"],
    [{ tag: "input", type: "text", list: true }, "combobox"],
    [{ tag: "input", type: "checkbox", list: true }, "checkbox"],
    [{ tag: "input", type: "password" }, null],
    [{ tag: "select" }, "combobox"],
    [{ tag: "select", listbox: true }, "listbox"],
    [{ tag: "li", inList: true }, "listitem"],
    [{ tag: "li" }, "generic"],
    [{ tag: "td", table: "table" }, "cell"],
    [{ tag: "td", table: "grid" }, "gridcell"],
    [{ tag: "td", table: "presentation" }, "generic"],
    [{ tag: "th", table: "table", rowHeader: true }, "rowheader"],
    [{ tag: "my-card" }, "generic"],
    [{ tag: "constructor" }, null],
  ];
  for (const [facts, role] of cases) assert.equal(implicitRole(facts), role, JSON.stringify(facts));
});

test("the section says the role, the name, the contrast and where the element is", () => {
  assert.deepEqual(describeAccessibility(button), [
    "role: button (implicit), name: none",
    "contrast: 2.35:1 (#9aabbc on #ffffff), AA asks for 4.5:1, fails",
    'inside: navigation "Principal" > list > listitem',
  ]);
  assert.deepEqual(
    describeAccessibility({ role: "switch", implicit: false, name: 'Dark "mode"', nameFrom: "label", states: ["disabled", "checked"], contrast: button.contrast, ancestors: [], children: [{ role: "img", name: "Moon" }, { role: "link", name: null }] }),
    ['role: switch, name: "Dark \\"mode\\"" (from its <label>), state: disabled, checked', "contrast: 2.35:1 (#9aabbc on #ffffff), AA asks for nothing on a disabled control", 'contains: img "Moon", link'],
  );
  const first = (over: Partial<Accessibility>) => describeAccessibility({ ...button, ...over })[0];
  assert.equal(first({ role: null }), "role: none in ARIA, name: none");
  assert.equal(first({ role: "paragraph" }), "role: paragraph (implicit), name: none (this role takes none)");
  assert.match(first({ nameFrom: "aria-labelledby" })!, /name: not kept, .*\(from aria-labelledby\)$/);
  assert.match(first({ nameFrom: "browser" })!, /name: the browser's own text$/);
  assert.equal(describeAccessibility({ ...button, contrast: { reason: "image" } })[1], "contrast: not calculated, an image or a gradient is behind the text");
});

test("a valid field does not change, a malformed one is dropped, a false ratio is counted again", () => {
  assert.deepEqual(cleanAccessibility(button), button);
  for (const raw of [undefined, null, "x", 3, [], {}, { evil: true }, { ...button, role: "widget" }]) assert.equal(cleanAccessibility(raw), undefined, JSON.stringify(raw));
  assert.deepEqual(cleanAccessibility({ ...button, contrast: { ...button.contrast, ratio: 21 } }), button);
  assert.equal(cleanAccessibility({ ...button, contrast: { text: "#zzzzzz", background: "#ffffff", ratio: 5, required: 4.5 } })?.contrast, null);
  assert.equal(cleanAccessibility({ ...button, contrast: { ...button.contrast, required: 1 } })?.contrast, null);
  assert.equal(cleanAccessibility({ ...button, contrast: { reason: "constructor" } })?.contrast, null);
  assert.deepEqual(cleanAccessibility({ role: "button" }), { ...button, implicit: false, contrast: null, ancestors: [] }, "what is missing is empty");
  assert.deepEqual(cleanAccessibility({ ...button, states: ["checked", "evil", "disabled", "checked"] })?.states, ["disabled", "checked"]);
  assert.deepEqual(cleanAccessibility({ ...button, children: [{ role: "generic", name: "x" }, null, "x", { role: "link", name: 3 }] })?.children, [{ role: "link", name: null }]);
  assert.equal(cleanAccessibility({ ...button, name: " \u200e\n ", nameFrom: "aria-label" })?.nameFrom, null, "a blank name is no name");
});

test("a secret in a name is masked before the cut, on the element and around it", () => {
  const token = `ghp_${"a1B2".repeat(9)}`;
  const name = `${"x".repeat(60)} ${token}`;
  const cleaned = cleanAccessibility({ ...button, name, nameFrom: "aria-label", ancestors: [{ role: "navigation", name }], children: [{ role: "link", name: `token: ${"s3cr3t".repeat(2)}` }] })!;
  assert.doesNotMatch(JSON.stringify(cleaned), /ghp_|s3cr3t/);
  assert.equal(cleaned.name, `${"x".repeat(60)} [masqué]`);
  assert.equal(cleaned.children[0]!.name, "token: [masqué]");
});

test("the field keeps to its budget: the children go first, then the furthest ancestors", () => {
  const added = (accessibility: unknown) => Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", accessibility } } }, null, 2)) - Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a" } } }, null, 2));
  for (const letter of ["é", "漢", "💥", '"', "\\", "\ud800"]) {
    const name = letter.repeat(500);
    const all = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "navigation" : "link", name: `${i}${name}` }));
    const cleaned = cleanAccessibility({ ...button, name, nameFrom: "text", states: ["disabled", "expanded", "partly checked"], ancestors: all, children: all })!;
    assert.ok(added(cleaned) <= ACCESSIBILITY_BUDGET, `${letter}: ${added(cleaned)} bytes`);
    assert.ok(cleaned.name!.length <= 80 && cleaned.name!.endsWith("…"));
    assert.deepEqual(cleanAccessibility(cleaned), cleaned, "cleaned again by the local program");
    assert.ok(cleaned.ancestors.at(-1)!.name!.startsWith("19"), "the closest ancestor stays");
    if (cleaned.ancestors.length < 5) assert.deepEqual(cleaned.children, []);
  }
  const small = Array.from({ length: 20 }, () => ({ role: "link", name: "a" }));
  const cleaned = cleanAccessibility({ ...button, ancestors: small, children: small })!;
  assert.deepEqual([cleaned.ancestors.length, cleaned.children.length], [5, 5]);
});
