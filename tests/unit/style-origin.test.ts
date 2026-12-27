import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ORIGINS_BUDGET,
  cleanStyleOrigins,
  compareCascade,
  describeStyleOrigin,
  logicalName,
  nestSelector,
  replaceScope,
  resolveChain,
  resolveVars,
  shorthandsOf,
  specificity,
  splitList,
  type Lookup,
  type StyleOrigin,
  type Weight,
} from "../../src/core/style-origin.ts";

/** Variables all declared on the same element. */
function vars(all: Record<string, string>, computed: Record<string, string> = {}): Lookup {
  const lookup: Lookup = (name) => (Object.hasOwn(all, name) ? { value: all[name]!, ...(name in computed ? { computed: computed[name]! } : {}), next: lookup } : null);
  return lookup;
}

test("a chain goes from the variable to its final value", () => {
  assert.deepEqual(resolveChain("var(--radius-md)", vars({ "--radius-md": "var(--radius-base)", "--radius-base": "6px" })), ["--radius-md → var(--radius-base) → 6px"]);
  assert.deepEqual(resolveChain("var(--brand-500)", vars({ "--brand-500": "#2563eb" })), ["--brand-500 → #2563eb"]);
  assert.deepEqual(resolveChain("VAR( --a )", vars({ "--a": " var(--b) ", "--b": "var(--c)", "--c": "1px" })), ["--a → var(--b) → var(--c) → 1px"]);
  assert.deepEqual(resolveChain("6px", vars({})), []);
  assert.deepEqual(resolveChain('"var(--a)" /* var(--a) */ myvar(--a)', vars({ "--a": "1" })), [], "text, comments and other functions are not variables");
});

test("a value that reaches a limit says that it is cut", () => {
  const long = "a".repeat(5001);
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`--v${i}`, `var(--v${i + 1})`]));
  assert.equal(resolveVars(long, vars({})).cut, true, "the value");
  assert.equal(resolveVars("var(--a)", vars({ "--a": long })).cut, true, "a variable");
  assert.equal(resolveVars("var(--a) var(--a)", vars({ "--a": "a".repeat(3000) })).cut, true, "all of them together");
  assert.equal(resolveVars("var(--v0)", vars(many)).cut, true, "too many variables");
  assert.equal(resolveVars("var(--a, 1px)", vars({ "--a": "2px" })).cut, false);
});

test("at the limit of lookups, a fallback is read or the value says that it is cut", () => {
  /** --x1 sends to --x2, and so on to --xn, which is not set: n lookups. */
  const chain = (n: number, last: Record<string, string> = {}) => ({ ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`--x${i + 1}`, `var(--x${i + 2})`])), ...last });
  const text = (n: number, value = "var(--x1, 1px)") => {
    const { text, cut } = resolveVars(value, vars(chain(n)));
    return cut ? "cut" : text;
  };
  assert.deepEqual([59, 60, 61].map((n) => text(n)), ["1px", "1px", "cut"], "never without a value when the fallback gives one");
  assert.deepEqual([58, 59, 60].map((n) => text(n, "var(--x1, var(--y, 1px))")), ["1px", "1px", "cut"], "a variable in the fallback is one lookup more");
  assert.deepEqual([59, 60].map((n) => text(n, "var(--x1)")), [null, null], "no fallback: no value, and all of it was read");
  // The browser has the last word on the last variable that can be read too.
  const shown = (n: number) => resolveVars("var(--x1)", vars(chain(n, { [`--x${n}`]: "1px" }), { [`--x${n}`]: "2px" }));
  assert.deepEqual([59, 60].map((n) => shown(n).text), ["2px", "2px"]);
  assert.equal(shown(61).cut, true);
});

test("a variable is told its final text once, a circle and a cut value that they have none", () => {
  const told: [string, string | null][] = [];
  const watched = (all: Record<string, string>): Lookup => {
    const lookup: Lookup = (name) => (Object.hasOwn(all, name) ? { value: all[name]!, settled: (text) => void told.push([name, text]), next: lookup } : null);
    return lookup;
  };
  assert.equal(resolveVars("var(--a) var(--self, 3px)", watched({ "--a": "var(--b)", "--b": "calc(var(--c) * 2)", "--c": "1px", "--self": "var(--self)" })).text, "calc(1px * 2) 3px");
  assert.deepEqual(told, [["--c", "1px"], ["--b", "calc(1px * 2)"], ["--a", "calc(1px * 2)"], ["--self", null]]);
  told.length = 0;
  const long = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`--v${i}`, `var(--v${i + 1})`]));
  assert.equal(resolveVars("var(--v0)", watched(long)).cut, true);
  assert.equal(told.length, 60, "each variable once, within the limit");
  assert.deepEqual(told.at(-1), ["--v0", null], "what is cut is not known");
});

test("the fallback is used only when the variable has no value", () => {
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({})), ["--a → (no value) → 4px (fallback)"]);
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({ "--a": "8px" })), ["--a → 8px"]);
  assert.deepEqual(resolveChain("var(--a, var(--b, 4px))", vars({ "--b": "2px" })), ["--a → (no value) → var(--b, 4px) (fallback) → 2px"]);
  assert.deepEqual(resolveChain("var(--a, var(--b, 4px))", vars({})), ["--a → (no value) → var(--b, 4px) (fallback) → (no value) → 4px (fallback)"]);
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({ "--a": "var(--gone)" })), ["--a → var(--gone) → (no value) → 4px (fallback)"], "a variable set to one without a value has none");
  assert.deepEqual(resolveChain("var(--a,)", vars({})), ["--a → (no value) → (empty) (fallback)"]);
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({ "--a": "" })), ["--a → (empty)"], "an empty value is a value");
});

test("a circular chain ends and says so", () => {
  const circle = vars({ "--a": "var(--b)", "--b": "var(--a)", "--self": "var(--self)", "--out": "var(--a, 1px)", "--c": "var(--d, 1px)", "--d": "var(--c, 2px)" });
  assert.deepEqual(resolveChain("var(--a)", circle), ["--a → var(--b) → var(--a) → (circular)"]);
  assert.deepEqual(resolveChain("var(--self)", circle), ["--self → var(--self) → (circular)"]);
  assert.deepEqual(resolveChain("var(--a, 4px)", circle), ["--a → var(--b) → var(--a) → (circular) → 4px (fallback)"], "a variable of a circle has no value");
  assert.deepEqual(resolveChain("var(--out)", circle), ["--out → var(--a, 1px) → var(--b) → var(--a) → (circular) → 1px (fallback)"]);
  assert.deepEqual(resolveChain("var(--c, 9px)", circle), ["--c → var(--d, 1px) → var(--c, 2px) → (circular) → 9px (fallback)"], "a fallback inside the circle changes nothing");
  // The same name on a parent is another variable: --a here reads --b of :root, which reads --a of :root.
  const root = vars({ "--a": "1px", "--b": "var(--a)" });
  const child: Lookup = (name) => (name === "--a" ? { value: "var(--b)", next: child } : root(name));
  assert.deepEqual(resolveChain("var(--a)", child), ["--a → var(--b) → var(--a) → 1px"]);
});

test("a fallback that is not used still closes a circle", () => {
  const all = vars({ "--a": "var(--b, var(--a))", "--b": "8px", "--c": "calc(var(--b, 1px) + var(--d, var(--c)))", "--d": "1px", "--free": "var(--b, var(--d))" });
  assert.deepEqual(resolveChain("var(--a, 4px)", all), ["--a → var(--b, var(--a)) → (circular) → 4px (fallback)"]);
  assert.equal(resolveVars("var(--a, 4px)", all).text, "4px");
  assert.equal(resolveVars("var(--c, 5px)", all).text, "5px");
  assert.deepEqual(resolveChain("var(--free)", all), ["--free → var(--b, var(--d)) → 8px"]);
});

test("initial takes the value of a variable away, an empty value does not", () => {
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({ "--a": "initial" }, { "--a": "" })), ["--a → initial → (no value) → 4px (fallback)"]);
  assert.equal(resolveVars("var(--a, 4px)", vars({ "--a": "/**/ INITIAL" })).text, "4px");
  assert.equal(resolveVars("var(--a, 4px)", vars({ "--a": "var(--b, initial)" })).text, "4px");
  assert.equal(resolveVars("var(--a, 4px)", vars({ "--a": "" }, { "--a": "" })).text, "");
  assert.deepEqual(resolveChain("var(--a, 4px)", vars({ "--a": "initial" }, { "--a": "2px" })), ["--a → 2px"], "@property gives it a value");
});

test("comments and escapes around the name of a variable", () => {
  const all = vars({ "--a": "8px" });
  for (const value of ["var(--a/**/, 4px)", "var(/**/--a, 4px)", "var( /* , */ --a /* ) */ , 4px)", "var(--\\61 , 4px)"]) assert.deepEqual(resolveChain(value, all), ["--a → 8px"], value);
  assert.deepEqual(resolveChain("var(--a b, 4px)", all), []);
});

test("several variables, calc() and unclosed brackets", () => {
  const all = vars({ "--s": "0.25rem", "--n": "calc(var(--s) * 2)", "--c": "red" });
  assert.deepEqual(resolveChain("calc(var(--s) * 4) var(--c)", all), ["--s → 0.25rem", "--c → red"]);
  assert.deepEqual(resolveChain("var(--n)", all), ["--n → calc(var(--s) * 2)", "--s → 0.25rem"]);
  assert.deepEqual(resolveChain("calc(var(--s) + var(--s))", all), ["--s → 0.25rem"], "the same line once");
  assert.deepEqual(resolveChain("var(--x, rgb(1, 2, 3))", all), ["--x → (no value) → rgb(1, 2, 3) (fallback)"]);
  assert.deepEqual(resolveChain("var(--c", all), ["--c → red"], "CSS closes a bracket at the end of the text");
  for (const broken of ["var(", "var()", "var(--)", "var(,)", "var(c)", ")var(--c))(", "var(var(--c))", "\\"]) resolveChain(broken, all);
});

test("the computed value wins over a declaration that a hidden sheet replaced", () => {
  assert.deepEqual(resolveChain("var(--a)", vars({ "--a": "6px" }, { "--a": "9px" })), ["--a → 9px"]);
  assert.deepEqual(resolveChain("var(--a)", vars({ "--a": "calc(var(--b) * 2)", "--b": "6px" }, { "--a": "calc(6px*2)", "--b": "6px" })), ["--a → calc(var(--b) * 2)", "--b → 6px"], "the same but for its spaces");
});

test("variables that multiply stay short", () => {
  const bomb: Record<string, string> = { "--v60": "x" };
  for (let i = 0; i < 60; i++) bomb[`--v${i}`] = `var(--v${i + 1}) var(--v${i + 1})`;
  assert.ok(resolveChain("var(--v0)", vars(bomb)).length < 150);
  const long = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`--l${i}`, `var(--l${i + 1}, 1px)`]));
  assert.ok(resolveChain("var(--l0)", vars(long))[0]!.endsWith("…"));
});

test("specificity follows CSS", () => {
  for (const [selector, expected] of [
    ["*", [0, 0, 0]],
    ["button", [0, 0, 1]],
    [".btn", [0, 1, 0]],
    ["#a .b > c::before", [1, 1, 2]],
    ["a:before", [0, 0, 2]],
    ['a[href="](.x"]:hover', [0, 2, 1]],
    [":is(.a, #b) p", [1, 0, 1]],
    [":not(.a, p)", [0, 1, 0]],
    ["a:has(> .b .c)", [0, 2, 1]],
    [":where(#a, .b) p", [0, 0, 1]],
    ["li:nth-child(2n + 1 of .x, #y)", [1, 1, 1]],
    ["li:nth-child(2n+1)", [0, 1, 1]],
    [".md\\:p-4", [0, 1, 0]],
    [".\\32 xl\\:p-4", [0, 1, 0]],
    [".w-\\[calc\\(1px\\+2px\\)\\]", [0, 1, 0]],
    ["svg|a", [0, 0, 1]],
    ["p, .a, #b", [1, 0, 0]],
  ] as const) assert.deepEqual(specificity(selector), expected, selector);
});

test("the cascade: importance, style attribute, layer, specificity, then order", () => {
  const weight = (over: Partial<Weight>): Weight => ({ important: false, inline: false, layer: [Infinity], specificity: [0, 1, 0], order: [1, 0], ...over });
  const wins = (a: Partial<Weight>, b: Partial<Weight>, why: string) => {
    assert.ok(compareCascade(weight(a), weight(b)) > 0, why);
    assert.ok(compareCascade(weight(b), weight(a)) < 0, `${why}, the other way`);
  };
  wins({ important: true }, { inline: true }, "!important over the style attribute");
  wins({ inline: true }, { specificity: [1, 0, 0] }, "the style attribute over a rule");
  wins({ inline: true, important: true }, { important: true, layer: [0, Infinity] }, "an important style attribute over an important layer");
  wins({ specificity: [0, 0, 1] }, { layer: [1, Infinity], specificity: [1, 0, 0] }, "no layer over a layer");
  wins({ layer: [1, Infinity] }, { layer: [0, Infinity], specificity: [1, 0, 0] }, "the last layer");
  wins({ layer: [0, Infinity] }, { layer: [0, 3, Infinity] }, "a layer over its own layers");
  wins({ important: true, layer: [0, Infinity] }, { important: true, layer: [1, Infinity] }, "!important: the first layer");
  wins({ important: true, layer: [0, Infinity] }, { important: true }, "!important: a layer over no layer");
  wins({ specificity: [0, 1, 0] }, { specificity: [0, 0, 9], order: [9, 0] }, "specificity over order");
  wins({ order: [2, 0] }, { order: [1, 5] }, "the last rule");
  wins({ order: [1, 5] }, { order: [1, 0] }, "the last declaration of a rule");
});

test("nested selectors and lists", () => {
  assert.deepEqual(splitList(':is(a, b), [x=","], c'), [":is(a, b)", '[x=","]', "c"]);
  assert.equal(nestSelector("&:hover, & .b, .c", ".a"), ".a:hover, .a .b, .a .c");
  assert.equal(nestSelector("&:hover", ".md\\:p-4"), ".md\\:p-4:hover");
  assert.equal(nestSelector("&:hover", ".a, .b"), ":is(.a, .b):hover");
  assert.equal(nestSelector('[x="&"]', "div"), ':is(div) [x="&"]');
  assert.equal(nestSelector("&div", ".a"), ":is(.a)div");
  assert.equal(replaceScope(':scope > .a\\:scope[x=":scope &"] &', ":root", "X"), ':root > .a\\:scope[x=":scope &"] X');
});

test("logical names follow the direction of the text", () => {
  assert.equal(logicalName("padding-left", "horizontal-tb", "ltr"), "padding-inline-start");
  assert.equal(logicalName("padding-left", "horizontal-tb", "rtl"), "padding-inline-end");
  assert.equal(logicalName("margin-top", "horizontal-tb", "ltr"), "margin-block-start");
  assert.equal(logicalName("margin-top", "vertical-rl", "ltr"), "margin-inline-start");
  assert.equal(logicalName("border-right-width", "vertical-rl", "ltr"), "border-block-start-width");
  assert.equal(logicalName("border-top-right-radius", "horizontal-tb", "ltr"), "border-start-end-radius");
  assert.equal(logicalName("border-top-right-radius", "vertical-rl", "ltr"), "border-start-start-radius");
  assert.equal(logicalName("width", "horizontal-tb", "ltr"), "inline-size");
  assert.equal(logicalName("width", "vertical-lr", "ltr"), "block-size");
  assert.equal(logicalName("color", "horizontal-tb", "ltr"), null);
  assert.deepEqual(shorthandsOf("padding-inline-start"), ["padding-inline"]);
  assert.deepEqual(shorthandsOf("border-top-color"), ["border", "border-color", "border-top"]);
  assert.deepEqual(shorthandsOf("line-height"), ["font"]);
  assert.deepEqual(shorthandsOf("color"), []);
});

const origin = (over: Partial<StyleOrigin> = {}): StyleOrigin => ({ property: "border-radius", name: "border-radius", value: "var(--radius-md)", selector: ".btn", file: "src/styles/button.css", chain: ["--radius-md → var(--radius-base) → 6px"], ...over });

test("cleanStyleOrigins keeps what is well formed, and nothing private", () => {
  assert.deepEqual(cleanStyleOrigins([origin()]), [origin()]);
  for (const bad of [undefined, null, "x", {}, [], [null], [{}], [origin({ property: "cursor" as never })], [origin({ name: "x: y" })], [origin({ value: "" })], [origin({ selector: 3 as never })]]) {
    assert.equal(cleanStyleOrigins(bad), undefined);
  }
  const token = `ghp_${"a1B2".repeat(10)}`;
  const [kept] = cleanStyleOrigins([
    origin({
      value: `var(--a)\n\u202e${token}`,
      selector: `.token:focus-visible[data-token="s3cretValue"]`,
      file: `https://me:pass@cdn.test/a.css?key=1#x`,
      chain: [`--a → ${token}`, 4 as never, "", `--b → url("https://cdn.test/x.png?sig=abc") red`],
    }),
  ])!;
  assert.deepEqual(kept, origin({
    value: "var(--a)  [masqué]",
    selector: `.token:focus-visible[data-token="[masqué]"]`,
    file: "https://cdn.test/a.css",
    chain: ["--a → [masqué]", "--b → url(…) red"],
  }));
  assert.equal(cleanStyleOrigins([origin({ file: "/src/App.vue?vue&type=style" })])![0]!.file, "/src/App.vue");
  assert.equal(cleanStyleOrigins([origin({ file: "data:text/css,x" })])![0]!.file, null);
  const long = cleanStyleOrigins([origin({ value: "v".repeat(999), chain: [`--a → ${"var(--b) → ".repeat(50)}6px`] })])![0]!;
  assert.equal(long.value.length, 200);
  assert.ok(long.chain[0]!.length === 200 && long.chain[0]!.startsWith("--a →") && long.chain[0]!.endsWith("→ 6px"), "a long chain keeps its final value");
});

test("the value of a private attribute is masked, whatever the operator, the quotes and the escapes", () => {
  const of = (selector: string) => cleanStyleOrigins([origin({ selector })])![0]!.selector;
  for (const operator of ["=", "~=", "|=", "^=", "$=", "*="]) {
    for (const value of ['"sample"', "'example value'", '"ab"', "ab", '"a]b\\"c] d"', "a\\]b", '"unclosed']) {
      const masked = of(`.x[data-token${operator}${value}]`);
      assert.equal(masked, `.x[data-token${operator}"[masqué]"]`, value);
      assert.equal(of(masked), masked);
    }
  }
  for (const name of ["data-api_key", "data-apikey", "data-private-key", "data-private_key", "privateKey", "data-pwd"]) {
    for (const operator of ["=", "~=", "|=", "^=", "$=", "*="]) {
      for (const value of ['"sample"', "ab", "'a b'"]) assert.equal(of(`[${name}${operator}${value}]`), `[${name}${operator}"[masqué]"]`, name);
    }
    assert.equal(of(`.data-\\[${name}\\=ab\\]`), ".[masqué]", name);
  }
  // An address in the name of a class (Tailwind's arbitrary values), on the element or on an ancestor.
  assert.equal(of(".bg-\\[url\\(\\/img\\?signature\\=example\\)\\]"), ".[masqué]", "the name of the parameter announces a secret");
  assert.equal(of(".bg-\\[url\\(\\/img\\?v\\=example\\)\\]"), ".bg-\\[url\\(…\\)\\]");
  assert.equal(of(".bg-\\[url\\(\\'\\/img\\?v\\=example\\'\\)\\] > .btn"), ".bg-\\[url\\(…\\)\\] > .btn");
  assert.equal(of(".bg-\\[\\/img\\?v\\=example\\]:hover"), ".bg-\\[\\/img\\?…\\]:hover");
  assert.ok(!of(".\\[--img\\:https\\:\\/\\/a\\.test\\/private\\/x\\.png\\]").includes("private"));
  for (const selector of [".bg-\\[url\\(\\/img\\?signature\\=example\\)\\]", ".bg-\\[url\\(\\/img\\?v\\=example\\)\\] .btn"]) assert.ok(!describeStyleOrigin(cleanStyleOrigins([origin({ selector })])![0]!).includes("example"), selector);
  for (const kept of [".md\\:p-4", ".\\32 xl\\:p-6", ".w-1\\/2", ".text-\\[17px\\]", ".m-1\\!"]) assert.equal(of(kept), kept);
  assert.equal(of('a:not([ data-api-key = "x" i ]) b'), 'a:not([ data-api-key ="[masqué]" i]) b');
  assert.equal(of('[*|data-token="x"]'), '[*|data-token="[masqué]"]');
  assert.equal(of('[data-to\\6b en="x"]'), '[data-to\\6b en="[masqué]"]');
  assert.ok(!of('[data-config="{\\"token\\":\\"s3cretValue\\"}"]').includes("s3cret"));
  assert.ok(!of(".data-\\[token\\=s3cretValue\\]").includes("s3cret"));
  assert.ok(!of('a[href="https://a.test/?key=s3cret"]').includes("s3cret"));
  for (const kept of ["[data-token]", '[type="text" i]', "[dir=rtl]", "svg|a[href]", ".token:focus-visible"]) assert.equal(of(kept), kept);
});

test("no part of an address stays in a value or in a file", () => {
  const value = (text: string) => cleanStyleOrigins([origin({ value: text })])![0]!.value;
  assert.equal(value('url("https://a.test/x\\")?key=s3cret") red'), "url(…) red");
  assert.equal(value("url('a)?key=s3cret' ) red"), "url(…) red");
  assert.equal(value("URL( a\\)?key=s3cret) red"), "URL(…) red");
  assert.equal(value("u\\72l(a?key=s3cret) red"), "u\\72l(…) red");
  assert.equal(value('image-set("https://a.test/?key=s3cret" 1x) /* s3cret */'), 'image-set("…" 1x) /**/');
  assert.equal(value('url("a?key=s3cret'), "url(…)");
  assert.equal(value('"Inter", sans-serif'), '"Inter", sans-serif');
  const file = (text: string) => cleanStyleOrigins([origin({ file: text })])![0]!.file;
  assert.equal(file("//me:pass@cdn.test/a.css?key=1"), "//cdn.test/a.css");
  assert.equal(file("https:me:pass@cdn.test/a.css"), "https://cdn.test/a.css");
  assert.equal(file("//me:p#ss@cdn.test/a.css"), null);
  assert.equal(file("C:/src/a.css"), "C:/src/a.css");
});

test("over the budget, whole origins go, first those without a variable", () => {
  const properties = ["color", "width", "height", "margin", "padding", "gap", "opacity", "display"] as const;
  const many = Array.from({ length: 80 }, (_, i) => origin({ property: properties[i % 8]!, value: `é${i}`.padEnd(60, "x"), chain: i % 5 === 0 ? [`--v${i} → 1px`] : [] }));
  const kept = cleanStyleOrigins(many)!;
  assert.ok(kept.length < many.length);
  assert.equal(kept.filter((o) => o.chain.length > 0).length, 16, "every origin with a variable is kept");
  assert.deepEqual(kept, many.filter((o) => kept.some((k) => k.value === o.value)), "in the order of the note, untouched");
  const file = (styleOrigins?: StyleOrigin[]) => Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", styleOrigins } } }, null, 2));
  const added = file(kept) - file();
  assert.ok(added <= ORIGINS_BUDGET && added > ORIGINS_BUDGET - 500, `${added} bytes`);
  assert.equal(ORIGINS_BUDGET, 5120);
});

test("one line per origin; a utility class takes the place of its selector", () => {
  assert.equal(
    describeStyleOrigin(origin()),
    'border-radius: written "border-radius: var(--radius-md)", class "btn", file "src/styles/button.css", chain "--radius-md → var(--radius-base) → 6px"',
  );
  const text = (selector: string) => describeStyleOrigin(origin({ selector, value: "1rem", file: null, chain: [] }));
  assert.equal(text(".rounded-md"), 'border-radius: written "border-radius: 1rem", class "rounded-md"');
  assert.match(text(".md\\:p-4"), /class "md:p-4"$/);
  assert.match(text(".\\32 xl\\:w-\\[3px\\]:hover"), /class "2xl:w-\[3px\]"$/);
  assert.match(text(".dark\\:p-1:where(.dark, .dark *)"), /class "dark:p-1"$/);
  for (const selector of [".a .b", ".a.b", ".a:hover > p", "button", "element.style"]) assert.ok(text(selector).endsWith(`rule ${JSON.stringify(selector)}`), selector);
  assert.ok(text('p[x="\n"]').includes('\\n'), "page text cannot start a new line");
});
