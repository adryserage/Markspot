import assert from "node:assert/strict";
import { test } from "node:test";
import { GapGroups, closeTokens, colorOf, familyOf, isPaint, lengthOf, valueText, type Rgba, type Token } from "../../src/core/design-review.ts";

const tokens: Token[] = [
  { name: "--brand-600", value: [29, 78, 216, 255] },
  { name: "--space-4", value: 16 },
  { name: "--space-2", value: 8 },
  { name: "--text-sm", value: 14 },
  { name: "--radius-md", value: 6 },
];
/** "= --space-4", "≈ --space-4" or null. */
function near(property: string, value: number | Rgba, among = tokens): string | null {
  const found = closeTokens(property, value, among)[0];
  return found ? `${found.exact ? "=" : "≈"} ${found.token.name}` : null;
}

test("the three examples of the issue", () => {
  assert.equal(near("color", colorOf("#1d4ed8")!), "= --brand-600");
  assert.equal(near("padding-top", lengthOf("15px")!), "≈ --space-4");
  assert.equal(near("font-size", lengthOf("13px")!), "≈ --text-sm");
});

test("a length is close within 1 px and an eighth of the token, on both sides", () => {
  const one = (value: number, token: number) => near("margin-left", value, [{ name: "--space-x", value: token }]);
  for (const [value, token] of [[16, 16], [16.02, 16], [15.98, 16], [-16, -16]] as const) assert.equal(one(value, token), "= --space-x", `${value} ${token}`);
  for (const [value, token] of [[15, 16], [17, 16], [15.97, 16], [7, 8], [9, 8], [63, 64], [-15, -16]] as const) assert.equal(one(value, token), "≈ --space-x", `${value} ${token}`);
  for (const [value, token] of [[14.99, 16], [17.01, 16], [14, 16], [3, 4], [5, 4], [1, 2], [6, 7], [6.9, 7.9], [-16, 16], [62, 64]] as const) assert.equal(one(value, token), null, `${value} ${token}`);
});

test("a color is close within 4 of 255 per channel, with the same alpha", () => {
  const one = (value: Rgba, token: Rgba) => near("color", value, [{ name: "--c", value: token }]);
  assert.equal(one([100, 100, 100, 255], [100, 100, 100, 255]), "= --c");
  assert.equal(one([104, 96, 100, 255], [100, 100, 100, 255]), "≈ --c");
  assert.equal(one([105, 100, 100, 255], [100, 100, 100, 255]), null);
  assert.equal(one([100, 100, 100, 128], [100, 100, 100, 255]), null, "another alpha");
  assert.equal(one([100, 100, 100, 128], [100, 100, 100, 128]), "= --c");
  for (const [pure, other] of [[[255, 255, 255, 255], [253, 253, 253, 255]], [[0, 0, 0, 255], [2, 2, 2, 255]]] as const) {
    assert.equal(one(pure, other), null, "pure white and black are chosen on purpose");
    assert.equal(one(other, pure), null);
    assert.equal(one(pure, pure), "= --c");
  }
});

test("the name of a token gives its family", () => {
  const families: Record<string, string[]> = {
    text: ["--text-sm", "--font-size-2", "--fs-100", "--fontSizeLarge", "--wp--preset--font-size--small"],
    radius: ["--radius-md", "--rounded-lg", "--border-radius", "--bs-border-radius-sm"],
    space: ["--space-4", "--spacing", "--gap-s", "--card-padding", "--gutter"],
    neutral: ["--size-3", "--a", "--step-1"],
  };
  for (const [family, names] of Object.entries(families)) for (const name of names) assert.equal(familyOf(name), family, name);
  for (const name of ["--line-height-4", "--text-sm--line-height", "--leading-6", "--sidebar-width", "--maxWidth", "--breakpoint-md", "--container-xl", "--shadow-y", "--z-modal", "--border-width", "--layout-sidebar-padding", "--header-h"]) assert.equal(familyOf(name), null, name);
});

test("a token of another family is never given, a neutral one only when equal", () => {
  assert.equal(near("font-size", 16), null, "--space-4 is not a text size");
  assert.equal(near("padding-left", 14), null, "--text-sm is not a space");
  assert.equal(near("border-top-left-radius", 8), null);
  assert.equal(near("row-gap", 16), "= --space-4");
  assert.equal(near("border-top-left-radius", 6), "= --radius-md");
  const neutral = [{ name: "--size-3", value: 16 }];
  assert.equal(near("font-size", 16, neutral), "= --size-3");
  assert.equal(near("font-size", 15, neutral), null);
  assert.equal(near("padding-top", 16, [{ name: "--line-height", value: 16 }]), null);
  assert.equal(near("color", 16), null, "a length is not a color");
  assert.equal(near("padding-top", [29, 78, 216, 255]), null);
});

test("several tokens: the closest, then the one of the family, then the first declared", () => {
  assert.equal(near("padding-top", 15.4, [{ name: "--space-a", value: 16 }, { name: "--space-b", value: 15 }]), "≈ --space-b");
  assert.equal(near("padding-top", 16, [{ name: "--size-3", value: 16 }, { name: "--space-a", value: 16 }]), "= --space-a");
  assert.equal(near("padding-top", 15, [{ name: "--space-a", value: 16 }, { name: "--space-b", value: 14 }]), "≈ --space-a", "same distance");
  assert.equal(near("padding-top", 15, [{ name: "--space-a", value: 16 }, { name: "--size-3", value: 15 }]), "= --size-3");
  assert.equal(near("color", [9, 9, 9, 255], [{ name: "--x", value: [9, 9, 9, 255] }, { name: "--y", value: [9, 9, 9, 255] }]), "= --x");
});

test("the other candidates follow the best one", () => {
  const all: Token[] = [{ name: "--size-3", value: 16 }, { name: "--space-far", value: 17 }, { name: "--space-a", value: 16 }, { name: "--text-a", value: 16 }];
  assert.deepEqual(closeTokens("padding-top", 16, all).map(({ token, exact }) => [token.name, exact]), [["--space-a", true], ["--size-3", true], ["--space-far", false]]);
});

test("what cannot be compared is ignored", () => {
  for (const text of ["", "0", "0px", "auto", "inherit", "50%", "1em", "2vw", "normal", "medium", "15px 10px", "calc(1px + 2%)", "var(--a)", "16"]) assert.equal(lengthOf(text), null, text);
  assert.equal(lengthOf("calc(16px)"), 16);
  assert.equal(lengthOf("-4.5px"), -4.5);
  assert.equal(lengthOf("1e-3px"), 0.001);
  for (const text of ["", "inherit", "initial", "unset", "revert", "revert-layer", "currentColor", "currentcolor", "transparent", "var(--a)", "rgb(var(--a))", "color-mix(in srgb, currentcolor, red)", "CanvasText", "ButtonFace", "Highlight", "-webkit-link", "light-dark(red, blue)"]) assert.equal(isPaint(text), false, text);
  for (const text of ["#1d4ed8", "rgb(29, 78, 216)", "white", "tomato", "oklch(0.5 0.2 260)"]) assert.equal(isPaint(text), true, text);
  assert.equal(colorOf("rgba(0, 0, 0, 0)"), null, "a color that does not show");
  assert.deepEqual(colorOf("rgba(1, 2, 3, 0.5)"), [1, 2, 3, 128]);
  assert.equal(colorOf("oklch(0.5 0.2 260)"), null);
});

test("a value is shown as in the code", () => {
  assert.equal(valueText(16), "16px");
  assert.equal(valueText(5.3333333), "5.33px");
  assert.equal(valueText([29, 78, 216, 255]), "#1d4ed8");
  assert.equal(valueText([0, 0, 0, 128]), "rgba(0, 0, 0, 0.5)");
  assert.equal(valueText([0, 0, 0, 1]), "rgba(0, 0, 0, 0.004)");
  assert.equal(valueText([0, 0, 0, 254]), "rgba(0, 0, 0, 0.996)");
  for (let alpha = 1; alpha <= 255; alpha++) assert.deepEqual(colorOf(valueText([1, 2, 3, alpha])), [1, 2, 3, alpha], "read back the same");
});

test("the same gap of a rule is one group, each element counted once, the largest first", () => {
  const token = tokens[1]!;
  const groups = new GapGroups<string>();
  for (const [rule, selector, name, value, element] of [
    [1, ".badge", "padding", "15px", "a"],
    [2, ".card", "padding", "15px", "b"],
    [2, ".card", "padding", "15px", "b"],
    [2, ".card", "padding", "15px", "c"],
    [2, ".card", "margin", "15px", "b"],
    [3, ".card", "padding", "15px", "e"],
    [null, null, "padding", "15px", "d"],
    [null, null, "padding", "15px", "f"],
  ] as const) groups.add({ rule, selector, name, value, token, exact: false }, element);
  assert.deepEqual(groups.sorted().map((g) => [g.selector, g.name, g.value, [...g.elements]]), [
    [".card", "padding", "15px", ["b", "c"]],
    [null, "padding", "15px", ["d", "f"]],
    [".badge", "padding", "15px", ["a"]],
    [".card", "margin", "15px", ["b"]],
    [".card", "padding", "15px", ["e"]],
  ]);
});

/** mulberry32, with a fixed seed: a failure comes back at each run. */
function randomFrom(state: number): (max: number) => number {
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * max);
  };
}

test("random tokens: an equal value is always equal, one beyond the limits is never reported", () => {
  const random = randomFrom(20261227);
  const families = [["font-size", "--text-"], ["padding-left", "--space-"], ["border-top-left-radius", "--radius-"]] as const;
  for (let round = 0; round < 5000; round++) {
    const [property, prefix] = families[random(3)]!;
    const sizes = Array.from({ length: 1 + random(6) }, (_, i): Token => ({ name: prefix + i, value: (1 + random(400)) / 4 }));
    const paints = Array.from({ length: 1 + random(6) }, (_, i): Token => ({ name: `--c${i}`, value: [random(256), random(256), random(256), 1 + random(255)] }));
    const all = [...sizes, ...paints];
    const size = sizes[random(sizes.length)]!.value as number;
    const same = closeTokens(property, size, all)[0];
    assert.ok(same?.exact && same.token.value === size, `${property} ${size}`);
    const paint = paints[random(paints.length)]!.value as Rgba;
    assert.equal(closeTokens("color", paint, all)[0]?.exact, true, String(paint));

    const other = (1 + random(4000)) / 40;
    const found = closeTokens(property, other, all);
    const gaps = sizes.map((t) => ({ gap: Math.abs(other - (t.value as number)), px: t.value as number }));
    assert.equal(found.length > 0, gaps.some(({ gap, px }) => gap <= 0.02 + 1e-9 || (gap <= 1 && gap <= px / 8)), `${property} ${other} among ${sizes.map((t) => t.value)}`);
    const far: Rgba = [random(256), random(256), random(256), 255];
    if (!paints.some(({ value }) => (value as Rgba).every((c, i) => Math.abs(c - far[i]!) <= 4))) assert.deepEqual(closeTokens("color", far, all), []);
  }
});
