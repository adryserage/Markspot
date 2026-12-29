// Random data on every entry point that reads what a page, a shared folder or another program wrote.
// The seed is fixed: a failure comes back at each run. MARKSPOT_FUZZ_SEED tries another one.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { ACCESSIBILITY_BUDGET, cleanAccessibility, describeAccessibility } from "../../src/core/accessibility.ts";
import { sanitizeStrokes } from "../../src/core/drawing.ts";
import { pageKeyOf, redactAttribute, redactText, redactUrl, sameSite, underUrl } from "../../src/core/model.ts";
import { cleanPageEvents } from "../../src/core/page-events.ts";
import { parseLink } from "../../src/core/remote-link.ts";
import { AnnotationSchema, ExtensionToHostSchema } from "../../src/core/schema.ts";
import { SCREENS_BUDGET, cleanScreens, describeScreen, parseScreenWidths } from "../../src/core/screens.ts";
import { findSecrets, maskBearer, maskJsonBody, maskNamedValues, maskPath, maskSecrets } from "../../src/core/secrets.ts";
import { cleanSourceHint } from "../../src/core/source-hint.ts";
import { attachFailures, cleanRecording, cleanSteps, describeSteps, playwrightTest, type Step } from "../../src/core/steps.ts";
import { ORIGINS_BUDGET, cleanStyleOrigins, describeStyleOrigin, nestSelector, resolveChain, specificity, type Lookup } from "../../src/core/style-origin.ts";
import { FrameDecoder, runHost } from "../../src/host/host.ts";
import { claimNext, writeDispatch, type Listener } from "../../src/store/dispatch.ts";
import type { HostStore } from "../../src/store/store.ts";
import { sampleNote } from "../fixtures/note.ts";

const SEED = Number(process.env.MARKSPOT_FUZZ_SEED ?? 20261224);

/** mulberry32. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (max: number) => Math.floor(next() * max);
  return { int, pick: <T>(from: readonly T[]): T => from[int(from.length)]! };
}
type Random = ReturnType<typeof randomFrom>;

const WORDS = ["", "a", "é", "\u0000", "\ud800", "💥", "%", "%2", "%zz", "%C3", "%2F", "%3D", "?", "#", "&", "=", "/", "//", ":", "@", ".", "-", " ", "http://", "https://a.test", "token", "reset", "eyJ", "sk-", "__proto__", "constructor", "x".repeat(500)];
const text = (r: Random) => Array.from({ length: r.int(8) }, () => r.pick(WORDS)).join("");

function value(r: Random, depth = 0): unknown {
  const kind = r.int(depth > 3 ? 6 : 8);
  if (kind === 6) return Array.from({ length: r.int(4) }, () => value(r, depth + 1));
  if (kind === 7) return Object.fromEntries(Array.from({ length: r.int(4) }, () => [text(r), value(r, depth + 1)]));
  return [null, undefined, r.pick([0, -1, 1.5, NaN, Infinity, 1e308, 2 ** 53]), text(r), r.int(2) === 0, ""][kind];
}

/** A copy of a valid object with one to three of its fields, at any depth, replaced. */
function damaged(r: Random, valid: object): unknown {
  const copy = structuredClone(valid) as Record<string, unknown>;
  for (let n = 1 + r.int(3); n > 0; n--) {
    let at = copy;
    for (;;) {
      const key = r.pick(Object.keys(at));
      const inner = at?.[key];
      if (inner && typeof inner === "object" && Object.keys(inner).length > 0 && r.int(4) > 0) at = inner as Record<string, unknown>;
      else {
        if (key !== undefined) at[key] = value(r);
        break;
      }
    }
  }
  return copy;
}

function fuzz(runs: number, check: (r: Random) => void) {
  for (let i = 0; i < runs; i++) {
    try {
      check(randomFrom(SEED + i));
    } catch (error) {
      throw new Error(`seed ${SEED + i}: ${(error as Error).message}`, { cause: error });
    }
  }
}

const note = { ...sampleNote("01JD8000000000000000000001"), schemaVersion: 1, seq: 1 };
note.mark = {
  ...note.mark,
  drawing: [{ tool: "pen", color: "red", points: [[0, 0], [1, 1]] }],
  anchor: { ...note.mark.anchor, sourceHint: { framework: "vue", component: "A", file: "a.vue", line: 1, column: 1 }, styleOrigins: [{ property: "color", name: "color", value: "var(--a)", selector: ".a", file: "a.css", chain: ["--a → red"] }], screens: [{ width: 375, changes: [{ property: "color", before: "red", after: null }], problem: "partial" }],
    accessibility: { role: "button", implicit: true, name: "A", nameFrom: "text", states: ["disabled"], contrast: { text: "#9aabbc", background: "#ffffff", ratio: 2.35, required: 4.5 }, ancestors: [{ role: "list", name: null }], children: [{ role: "img", name: "B" }] } },
};

note.events = [
  { kind: "console", text: "TypeError: x\n    at a (http://a.test/b.ts:1:2)" },
  { kind: "request", method: "GET", url: "http://a.test/x?a=1", status: 500, ms: 3, excerpt: '{"error":"x","otp":1}' },
];

note.steps = [
  { kind: "open", url: "http://a.test/x?a=1" },
  { kind: "click", name: "Save", locator: { by: "role", role: "button", name: "Save", exact: true }, failed: { method: "POST", path: "/api", status: 500 } },
  { kind: "fill", name: "Day", field: "date", locator: { by: "label", name: "Day" } },
  { kind: "select", name: "City", option: 1, locator: { by: "testid", value: "city" } },
  { kind: "press", key: "Enter", locator: { by: "css", selector: "#a" } },
  { kind: "submit" },
];

test("a damaged note is refused or repaired, never an exception", () => {
  assert.ok(AnnotationSchema.safeParse(note).success, "the starting note is valid");
  assert.deepEqual(AnnotationSchema.parse(note).events, [note.events![0], { ...note.events![1], excerpt: '{"error":"x","otp":"[masqué]"}' }], "the excerpt stays in the note, masked");
  fuzz(5000, (r) => {
    AnnotationSchema.safeParse(damaged(r, note));
    const strokes = sanitizeStrokes([value(r), ...note.mark.drawing!, value(r)]);
    assert.deepEqual(sanitizeStrokes(strokes), strokes, "clean strokes do not change");
    cleanSourceHint(value(r));
    const events = cleanPageEvents([value(r), ...(damaged(r, note.events!) as unknown[])]);
    assert.deepEqual(cleanPageEvents(events), events, "clean events do not change");
    const console = { kind: "console", text: Array.from({ length: 8 }, () => r.pick(["/a", "?", "&", "x=", "code=", "\ud800", "\udc00", "'", '"', " ", "%3D", "http://a.test/"])).join("") };
    const site = { ...note.events![1], url: `http://${Array.from({ length: 4 }, () => r.pick(["a", ".test", ";", "&", "pin=", "code=", "%3D", "/", "?", ":80"])).join("")}` };
    assert.equal(cleanPageEvents([console, site, note.events![1]]).at(-1)?.kind, "request", "an event never takes the others away");
    cleanSourceHint(damaged(r, note.mark.anchor.sourceHint!));
    const steps = cleanSteps([value(r), ...(damaged(r, note.steps!) as unknown[]), value(r)]);
    assert.deepEqual(cleanSteps(steps), steps, "clean steps do not change");
    attachFailures(cleanRecording(damaged(r, note.steps!)), [{ at: r.int(3), event: note.events![1]! }]);
  });
});

test("a text of the page stays a text in the generated test: the code compiles, and the test asks for these names and nothing else", async () => {
  const NASTY = [
    '"', "'", "`", "${alert(1)}", "${", "}", "\\", "\\u0022", "*/", "/*", "//", "\n", "\r\n", "\u2028", "\u2029", "\u202e", "\u2066", "\u200b", "\u200d", "\ufe0f", "\u{e0061}", "\u0000", "\u0007", "\u0085", "\ud800", "\udc00", "💥",
    '");', "});", "```", "</script>", "<!--", "a", "Save", " ", "=", "&", "?", "#", ">>", "process.exit()", "[", "]", "{name}", "$&",
  ];
  const label = (r: Random) => Array.from({ length: 1 + r.int(7) }, () => r.pick(NASTY)).join("");
  let named = 0;
  const runs: Array<() => Promise<void>> = [];
  const IMPORT = 'import { test } from "@playwright/test";\n';
  fuzz(3000, (r) => {
    const target = () => {
      const text = label(r);
      return { name: text, locator: r.pick([{ by: "role", role: "button", name: text }, { by: "label", name: text, exact: true }, { by: "testid", value: text }, { by: "css", selector: text }]) };
    };
    const raw = [
      { kind: "open", url: `http://a.test/${label(r)}` },
      { kind: "click", ...target(), failed: { method: "GET", path: `/${label(r)}`, status: 500 } },
      { kind: "open", url: `http://a.test/${label(r)}#/${label(r)}` },
      { kind: "fill", ...target() },
      { kind: "select", option: 2, ...target() },
      { kind: "press", key: "Enter", ...target() },
      { kind: "submit" },
    ];
    const steps = cleanSteps(raw);
    assert.deepEqual(cleanSteps(steps), steps, "clean steps do not change");
    for (const line of describeSteps(steps)) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\u2028\u2029]/u);
    const code = playwrightTest(7, steps);
    assert.doesNotMatch(code, /[`\u2028\u2029\u202e\u2066]|[^\P{Cc}\n]/u, "nothing hidden, and no Markdown fence");
    assert.equal(code.split("\n").length, 6 + steps.length, "one line for each step");

    // What the page wrote, as it must come back from the code. A name that was masked or cut is not searched for.
    const expected: unknown[] = [];
    let before: Step | undefined;
    for (const step of steps) {
      if (step.kind === "open") {
        const { pathname, search, hash, href } = new URL(step.url);
        if (before === undefined || before.kind === "open") expected.push(["goto", pathname.startsWith("//") ? href : pathname + search + hash]);
        else expected.push(["waitForURL", true]);
      } else if (step.kind !== "submit") {
        const { locator } = step;
        const from = (raw.find((one) => one.kind === step.kind) as unknown as { name: string }).name;
        if (locator) {
          named++;
          assert.equal("name" in locator ? locator.name : "value" in locator ? locator.value : locator.selector, from, "the whole name, or none");
          expected.push([{ role: "getByRole", label: "getByLabel", testid: "getByTestId", css: "locator" }[locator.by], from]);
        }
        if (step.kind === "press") expected.push(["press", "Enter"]);
        else if (locator) expected.push(step.kind === "select" ? ["selectOption", 2] : step.kind === "fill" ? ["fill", "TODO"] : ["click", undefined]);
      }
      before = step;
    }
    const called: unknown[] = [];
    const say = (name: string) => (arg?: unknown) => void called.push([name, arg && typeof arg === "object" ? Object.values(arg)[0] : arg]);
    const element = { click: say("click"), fill: say("fill"), press: say("press"), selectOption: say("selectOption") };
    const find = (name: string) => (first: unknown, second?: { name?: string }) => (called.push([name, name === "getByRole" ? second!.name : first]), element);
    const last = steps.flatMap((step) => (step.kind === "open" ? [step.url] : [])).at(-1)!;
    const page = {
      goto: say("goto"),
      waitForURL: (test: (url: URL) => boolean) => void called.push(["waitForURL", test(new URL(last))]),
      keyboard: { press: say("press") },
      getByRole: find("getByRole"), getByLabel: find("getByLabel"), getByTestId: find("getByTestId"), locator: find("locator"),
    };
    runs.push(async () => {
      const tests: Array<[string, (fixtures: object) => Promise<void>]> = [];
      // No other name than these is known to the code: a call that a label would add fails.
      assert.ok(code.startsWith(IMPORT));
      new Function("test", "process", "alert", `"use strict";${code.slice(IMPORT.length)}`)((...args: (typeof tests)[number]) => tests.push(args), undefined, undefined);
      assert.deepEqual(tests.map(([title]) => title), ["note 7"]);
      await tests[0]![1]({ page });
      assert.deepEqual(called, expected, code);
    });
  });
  await Promise.all(runs.map((run) => run()));
  assert.ok(named > 1000, `enough names reach the code: ${named}`);
});

test("any CSS text is read without an exception, and the style origins keep to their budget", () => {
  const CSS_WORDS = [...WORDS, "var(", "var(--a", "var(--b, ", "--a", "--b", ")", "(", "[", "]", "{", "}", ",", '"', "'", "\\", "\\31 ", "/*", "*/", "url(", "url(\"", "calc(", ".a", "#b", ":is(", ":not(", ":nth-child(2 of ", "::", "&", ">", "|", "ghp_".padEnd(44, "a1B2")];
  const css = (r: Random) => Array.from({ length: r.int(12) }, () => r.pick(CSS_WORDS)).join("");
  const bytes = (styleOrigins?: unknown) => Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", styleOrigins } } }, null, 2));
  fuzz(1000, (r) => {
    const values = new Map([["--a", css(r)], ["--b", css(r)]]);
    const lookup: Lookup = (name) => (values.has(name) ? { value: values.get(name)!, computed: r.pick(["", "x"]), next: lookup } : null);
    const value_ = css(r);
    const chain = resolveChain(value_, lookup);
    assert.ok(specificity(css(r)).every(Number.isInteger));
    nestSelector(css(r), css(r));
    const properties = ["color", "border", "padding"];
    const raw = Array.from({ length: r.int(60) }, () => ({ property: r.pick(properties), name: "color", value: css(r), selector: css(r), file: css(r), chain }));
    const kept = cleanStyleOrigins(raw);
    assert.ok(bytes(kept) - bytes() <= ORIGINS_BUDGET);
    assert.ok(bytes(cleanStyleOrigins(kept)) - bytes() <= ORIGINS_BUDGET, "cleaned again by the local program");
    for (const origin of kept ?? []) assert.doesNotMatch(describeStyleOrigin(origin), /[\n\r]/);
    const screens = cleanScreens(Array.from({ length: r.int(7) }, () => ({ width: r.pick([200, 375, 768, 1440, 4000, 5]), changes: Array.from({ length: r.int(30) }, () => ({ property: "color", before: r.pick([null, css(r)]), after: css(r) })) })));
    assert.ok(Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", screens } } }, null, 2)) - bytes() <= SCREENS_BUDGET);
    for (const screen of screens ?? []) assert.doesNotMatch(describeScreen(screen), /[\n\r]/);
    for (const raw_ of [value(r), [value(r), damaged(r, note.mark.anchor.screens![0]!)]]) cleanScreens(raw_);
    parseScreenWidths(value(r));
    cleanStyleOrigins(value(r));
    cleanStyleOrigins([value(r), damaged(r, note.mark.anchor.styleOrigins![0]!)]);
  });
});

test("any accessibility field is cleaned once for all, within its budget, and adds no line of its own", () => {
  const bytes = (accessibility?: unknown) => Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", accessibility } } }, null, 2));
  const names = [...WORDS, "\n", "\u2028", "`", '"', "\\", "token=", "ghp_".padEnd(44, "a1B2")];
  fuzz(3000, (r) => {
    const name = () => Array.from({ length: r.int(30) }, () => r.pick(names)).join("");
    const neighbors = () => Array.from({ length: r.int(12) }, () => ({ role: r.pick(["list", "link", "generic", "x"]), name: name() }));
    const valid = { ...note.mark.anchor.accessibility!, name: name(), ancestors: neighbors(), children: neighbors() };
    for (const raw of [value(r), valid, damaged(r, valid)]) {
      const kept = cleanAccessibility(raw);
      if (!kept) continue;
      assert.ok(bytes(kept) - bytes() <= ACCESSIBILITY_BUDGET);
      assert.deepEqual(cleanAccessibility(kept), kept, "cleaned again by the local program");
      assert.equal(findSecrets(JSON.stringify(kept)).length, 0);
      const lines = describeAccessibility(kept);
      assert.ok(lines.length <= 4);
      for (const line of lines) assert.doesNotMatch(line, /[\n\r\u2028]/);
    }
  });
});

test("any text is accepted by the masking and address functions", () => {
  fuzz(5000, (r) => {
    const raw = text(r);
    for (const mask of [maskSecrets, maskNamedValues, maskPath, redactText]) {
      const once = mask(raw);
      assert.equal(mask(once), once, "masking twice changes nothing");
    }
    redactAttribute(raw, text(r));
    sameSite(raw, text(r));
    underUrl(raw, text(r));
    parseLink(raw);
    const address = `https://a.test/${raw}`;
    if (!URL.canParse(address)) return;
    const once = redactUrl(address);
    assert.equal(redactUrl(once), once, `masking ${address} twice changes nothing`);
    assert.equal(pageKeyOf(once), pageKeyOf(address), "a masked address stays on its page");
  });
});

test("a secret in an address never goes through, whatever surrounds it", () => {
  const secret = "s3cr3tValue42";
  fuzz(5000, (r) => {
    const name = r.pick(["token", "api_key", "session", "%74oken"]);
    const noise = () => r.pick(["", "%", "%zz", "%C3", "%E9", "é", "x"]);
    let address = `${r.pick(["/cb", "http://", "https://b.test/cb", "http://[", ""])}?${name}=${r.pick(["", "%E9"])}${secret}${noise()}`;
    if (r.int(2)) address = `https://a.test/?next=${r.int(2) ? encodeURIComponent(address).replaceAll("%25E9", "%E9") : address}${noise()}`;
    else address = `https://a.test/${noise()}${r.pick(["?", "#", "#/p?"])}${name}=${secret}${noise()}`;
    assert.ok(!redactUrl(address).includes(secret), `${address} -> ${redactUrl(address)}`);
    const quote = r.pick(["", "'", '"']);
    const message = `failed (${address}) at ${address}:3:4 /cb?${name}=${quote}${secret}${quote}`;
    assert.ok(!redactText(message).includes(secret), `${message} -> ${redactText(message)}`);
  });
  for (const levels of [1, 9, 10, 11, 1500, 50_000]) {
    const nested = redactUrl(`https://a.test/cb?code=${secret}&x=${"?=".repeat(levels)}token=${secret}`);
    assert.ok(!nested.includes(secret), `${levels} levels`);
    assert.equal(redactUrl(nested), nested);
  }
});

test("a secret under a sensitive key of a response never goes through, whatever surrounds it", () => {
  const secret = "s3cr3tValue42";
  const nameOf = (r: Random) => r.pick(["", "", '"', 'a"', "\\", "'", "\n", '\\"', "x:"]) + r.pick(["token", "otp", "password", "user_session", "Set-Cookie", "pass\u200bword", "authorization", "credentials", "apiKey", "pin"]) + r.pick(["", "", '"', '"field', "\\", "\\\"b", "'s", "\n", ":", "\tfield", "\rfield", "\u200bfield", "\u00adfield", "\u0000field"]);
  const noise = (r: Random) => r.pick([text(r).slice(0, 300), ":", '"', "\\", "'", "]}", ',"', "\n", "\t", "a b", "\\u0022", "\u0000", "password", 12, 1e30, null, true]);
  const hidden = (r: Random, depth = 0): unknown => {
    const kind = r.int(depth > 2 ? 2 : 4);
    if (kind === 2) return [noise(r), hidden(r, depth + 1), noise(r)];
    if (kind === 3) return { [`a${String(noise(r))}`]: hidden(r, depth + 1), b: noise(r) };
    return `${kind ? String(noise(r)) : ""}${secret}${String(noise(r))}`;
  };
  const build = (r: Random, depth = 0): unknown => {
    const pair = { [String(noise(r))]: noise(r), [nameOf(r)]: hidden(r), z: noise(r) };
    if (depth > 2) return pair;
    const inner = build(r, depth + 1);
    return r.pick([pair, [noise(r), inner], { a: inner, ...pair }, { [String(noise(r)) || "e"]: JSON.stringify(inner, null, r.pick([0, 2, "\t"])), ...pair }]);
  };
  const excerptOf = (excerpt: string) => (cleanPageEvents([{ ...note.events![1], excerpt }])[0] as { excerpt?: string }).excerpt ?? "";
  fuzz(2000, (r) => {
    const body = JSON.stringify(build(r), null, r.pick([0, 0, 2, "\t"]));
    assert.doesNotThrow(() => JSON.parse(maskJsonBody(body)), "a JSON text stays one");
    for (const raw of [body, body.slice(0, r.int(body.length))]) {
      const once = excerptOf(raw);
      assert.ok(!maskJsonBody(raw).includes(secret) && !once.includes(secret), `${raw} -> ${once}`);
      assert.equal(excerptOf(once), once, raw);
    }
    const named = `${r.pick(["", "x ", "{", "a&", "\n"])}${r.pick(["password", "token", "otp", "api_key", "Authorization"])}${r.pick(["=", ": ", " = ", ":\t"])}${r.pick(["", '"', "'", "Bearer ", "a, ", "1,"])}`;
    for (const raw of [`${named}zq7`, `${named}zq7${String(noise(r)).replaceAll("\n", "")}`, JSON.stringify({ [`k${String(noise(r))}`]: `${named}zq7` }), JSON.stringify({ a: JSON.stringify({ b: `${named}zq7` }, null, 2) })]) {
      const once = excerptOf(raw);
      assert.ok(!once.includes("zq7"), `${raw} -> ${once}`);
      assert.equal(excerptOf(once), once, raw);
    }
    const any = Array.from({ length: r.int(14) }, () => r.pick([...WORDS, '"', '\\"', "'", "\\", "{", "}", "[", "]", ",", ": ", '"otp":', '\\"tokens\\":', '"cookie"', "null", "\\u0022", "\n", " …", "[masqué]", "password=", "otp: ", "\\n"])).join("");
    const once = excerptOf(any);
    assert.equal(excerptOf(once), once, any);
    // A mask that the page wrote itself does not protect what follows it.
    for (const raw of [`${named}[masqué]zq7`, `${named}%5Bmasqu%C3%A9%5Dzq7`, JSON.stringify({ [`k${String(noise(r))}`]: `${named}[masqué]zq7` }), `{"${r.pick(["otp", "password"])}":${r.pick(["[masqué]", '"[masqué]"'])}zq7${r.pick(["", "}", ',"n":1}'])}`]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("zq7"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
    // A slash of a token (16 characters at least) escaped as JSON allows it, at any place.
    const hook = `whsec_${"zq7a".repeat(2 + r.int(8))}\\/${"zq7b".repeat(2 + r.int(8))}`;
    for (const raw of [`{"${r.pick(["message", "error"])}":"${r.pick(["", "Bad key "])}${hook}"}`, JSON.stringify({ a: `{"m":"${hook}"}` })]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("zq7"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
    // A private key, whole or cut, and a bearer token without a digit.
    const lines = Array.from({ length: 1 + r.int(4) }, () => "zqab".repeat(16)).join(r.pick(["\n", "\r\n"]));
    const message = r.pick([`-----BEGIN PRIVATE KEY-----\n${lines}${r.pick(["", "\nzqab=", "\nzqab=\n-----END PRIVATE KEY-----"])}`, `Bearer${r.pick([" ", "\n", "\t"])}${"zqab".repeat(4 + r.int(8))}`]);
    for (const raw of [JSON.stringify({ message, n: noise(r) }), JSON.stringify({ [`k${String(noise(r))}`]: JSON.stringify({ message }) }), message]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("zqab"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
    // A validation error that names the field beside its value, the keys in any order, at any level.
    const pointer = r.pick<[string, unknown]>([["path", "password"], ["param", "user.token"], ["loc", ["body", r.int(3), "password"]], ["field", "otp"], ["name", "db_pass"], ["key", "auth"], ["property", "password"], ["propertyPath", "user.token"], ["instancePath", "/password"], ["propertyName", "Password"], ["PropertyName", "password"], ["dataPath", ".password"], ["fieldName", "otp"], ["fieldPath", "user.token"], ["parameterName", "password"], ["property_name", "db_pass"], ["error-key", "auth"], ["path", [{ type: "object", key: "password", value: "zq7" }]], ["path", [{ key: "user" }, { key: "token" }]]]);
    const pairs: [string, unknown][] = [pointer, [r.pick(["value", "input", "rejectedValue", "invalidValue", "received", "data", "attemptedValue", "AttemptedValue", "attempted_value", "actualValue", "originalValue", "original-value", "rawInput", "USER_INPUT"]), r.pick<unknown>(["zq7", ["zq7"], { a: "zq7" }, `${String(noise(r))}zq7`])], ["msg", noise(r)]];
    // A pair whose value is not a text, at any place, and a name spelled as JSON allows it.
    pairs.push([r.pick(["key", "name", "param", "loc"].filter((name) => name !== pairs[0]![0])), r.pick<unknown>([0, null, false, 1e100, {}, [], [0], ""])]);
    const spell = (name: string) => r.pick([name, name, `${name[0]}_${name.slice(1)}`, `${name[0]}\u200b${name.slice(1)}`, name.toUpperCase()]);
    for (const pair of pairs.slice(0, 2)) pair[0] = spell(pair[0]);
    const failed = Object.fromEntries(Array.from({ length: 4 }, () => pairs.splice(r.int(pairs.length), 1)[0]!));
    for (const raw of [JSON.stringify({ errors: [{ path: "email", value: "kept" }, failed] }, null, r.pick([0, 2])), `${r.pick(["Don't: ", "it's bad, isn't it ", "' "])}${JSON.stringify(failed)}`, JSON.stringify(failed).replace(/"(\w)(\w+)":/g, (all, first: string, rest: string) => (r.int(3) ? all : `"\\u00${first.charCodeAt(0).toString(16)}${rest}":`)), JSON.stringify({ [`k${String(noise(r))}`]: JSON.stringify([noise(r), failed]) })]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("zq7"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
    // An address whose slashes are escaped as JSON allows it: its password and its one-time token.
    const slash = r.pick(["\\/", "\\u002f", "\\u002F", "/"]);
    const address = r.pick(["postgres://app:zq7zq7@db/main", "https://a.test/reset/zq7a8f3k2l9d0s7f6g5", "https://a.test/cb?token=zq7&x=1"]).replaceAll("/", slash);
    for (const raw of [`{"${r.pick(["message", "link"])}":"${r.pick(["", "see "])}${address}"}`, JSON.stringify({ a: `{"m":"${address}"}` }), JSON.stringify({ a: JSON.stringify({ b: `{"m":"${address}"}` }) })]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("zq7"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
    // A token whose signs are escaped in the JSON text.
    const token = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".").replace(r.pick([".", "e", "J", "y"]), (sign) => `\\u00${sign.charCodeAt(0).toString(16)}`);
    for (const raw of [`{"${r.pick(["message", "error"])}":"${r.pick(["", "Bad key "])}${token}"}`, JSON.stringify({ a: `{"m":"${token}"}` })]) {
      const again = excerptOf(raw);
      assert.ok(!again.includes("c2lnbmF0dXJl"), `${raw} -> ${again}`);
      assert.equal(excerptOf(again), again, raw);
    }
  });
});

test("frames split anywhere give the same messages as in one piece", () => {
  fuzz(1000, (r) => {
    const bodies = Array.from({ length: 1 + r.int(5) }, () => (r.int(4) ? JSON.stringify({ a: text(r) }) : r.pick(["", "{", "é", "\u0000"])));
    const stream = Buffer.concat(bodies.flatMap((body) => {
      const bytes = Buffer.from(body);
      const header = Buffer.alloc(4);
      header.writeUInt32LE(bytes.length);
      return [header, bytes];
    }));
    const whole = new FrameDecoder().push(stream);
    assert.equal(whole.length, bodies.length);
    const decoder = new FrameDecoder();
    const pieces = [];
    for (let at = 0; at < stream.length; ) {
      const size = r.int(r.pick([3, 40, 2000]));
      pieces.push(...decoder.push(stream.subarray(at, at + size)));
      at += size;
    }
    assert.deepEqual(pieces, whole);
  });
});

test("the host answers every damaged message and keeps running", async () => {
  const id = note.id;
  const { schemaVersion: _version, seq: _seq, ...annotation } = note;
  const valid = [
    { type: "ping", requestId: 1 },
    { type: "create", requestId: 1, annotation, pngs: { zone: "", context: "" } },
    { type: "edit", requestId: 1, id, comment: "x", priority: "blocker" },
    { type: "clear", requestId: 1, ids: [id], includeOpen: true },
    { type: "send", requestId: 1, ids: [id], url: "https://a.test/" },
    { type: "send", requestId: 1, ids: [id], url: "https://a.test/", to: "app", host: "h", dir: "aaaaaaaaaaaa", agent: "codex" },
    { type: "resolve", requestId: 1, id, reply: "x" },
  ];
  for (const message of valid) assert.ok(ExtensionToHostSchema.safeParse(message).success, message.type);
  // Every call of the store fails: the host must report it, not stop.
  const store = new Proxy({}, { get: (_, name) => (name === "then" ? undefined : name === "watch" ? () => ({ close() {} }) : async () => { throw new Error("no store"); }) }) as HostStore;
  const input = new PassThrough();
  const output = new PassThrough();
  const decoder = new FrameDecoder();
  let replies = 0;
  output.on("data", (chunk: Buffer) => (replies += decoder.push(chunk).length));
  const done = runHost({ expectedOrigin: "x", origin: "x", version: "0", input, output, openStore: async () => store, status: async () => { throw new Error("no status"); } });
  await new Promise((resolve) => setImmediate(resolve));
  const send = (message: unknown) => {
    const body = Buffer.from(JSON.stringify(message) ?? "null");
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    input.write(Buffer.concat([header, body]));
  };
  // The one that ended the host: a null stroke.
  send({ ...valid[1], annotation: { ...annotation, mark: { ...note.mark, drawing: [null] } } });
  const runs = 2000;
  fuzz(runs, (r) => send(r.int(5) ? damaged(r, r.pick(valid)) : value(r)));
  input.end();
  assert.equal(await done, 0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies, runs + 1);
});

test("a dispatch altered in the shared folder is never taken, and never stops the listener", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-fuzz-"));
  try {
    const key = Buffer.alloc(32, 7);
    const auth = { key, consumedDir: join(dataDir, "consumed") };
    const listener = (id: string, agent?: "codex"): Listener => ({ id, name: "app", urlPrefix: "", startedAt: "2026-11-12T08:00:00.000Z", pid: 1, host: "h", dir: "aaaaaaaaaaaa", ...(agent ? { agent } : {}) });
    const sessions = [listener("01JD8000000000000000000171"), listener("01JD8000000000000000000172", "codex")];
    const sent = await writeDispatch(dataDir, key, { ids: [note.id], url: "https://a.test/", to: "app", toHost: "h", toDir: "aaaaaaaaaaaa", toAgent: "codex", hashes: ["h"], threads: ["h"] });
    const file = join(dataDir, ".dispatch", `${sent.id}.json`);
    // The file, not what writeDispatch returns: it also holds the signature of the threads.
    const intact = await readFile(file, "utf8");
    const written = JSON.parse(intact) as typeof sent;
    for (let i = 0; i < 300; i++) {
      const altered = JSON.stringify(damaged(randomFrom(SEED + i), written));
      if (altered === intact) continue;
      await writeFile(file, altered);
      for (const me of sessions) assert.equal(await claimNext(dataDir, me, auth), null, `seed ${SEED + i}: ${altered}`);
    }
    await writeFile(file, intact);
    assert.equal(await claimNext(dataDir, sessions[0]!, auth), null, "meant for Codex");
    assert.equal((await claimNext(dataDir, sessions[1]!, auth))?.id, sent.id);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("crafted text and large frames stay fast", () => {
  // Quadratic before: 4 to 8 s for each text, 5 s for the frame. The limit is wide for a busy computer.
  const quick = (what: string, run: () => void) => {
    const { user, system } = process.cpuUsage();
    run();
    const used = process.cpuUsage({ user, system });
    const ms = (used.user + used.system) / 1000;
    assert.ok(ms < 2000, `${what}: ${Math.round(ms)} ms`);
  };
  for (const piece of ["-eyJaaaaaaaaaaaa", "-sk-aaaa", "token-", "-----BEGIN PRIVATE KEY----- ", "Bearer ", "Bearer\\n,", "://", "?a=", "a&", "=&", "?a='", "?code='x ", ";a=", "%3Fcode%3D", ")", ":1", "//", "?a?"]) {
    const long = piece.repeat(100_000 / piece.length);
    quick(piece, () => void (findSecrets(long), maskNamedValues(long), redactText(long)));
  }
  for (const piece of ['"', "'", "\\", '\\"', '"a', '"a"', '"a" ', '"otp":', '"otp":[', '"otp":["', '"otp":"', '"otp":\\"', "\\u0070", '"a":', "[", "{\"a\":[", "a ", "otp=", "otp ", "otp:\n", "\\n", '"\\n', '"a:', "password", "[]",
    "password ", "password a1b2c3 ", "password provided:", "password provided: a1", "token a1", "<password>", "<password>a", "<a ", "<a><![CDATA[", "<![CDATA[]]>", '["cookie","', '"cookie","a', '"authorization","basic a', '"a":a', '"a"]=>', '["otp"]=>array(1) {', '{"card":{"number":"1', "A_KEY", "A_"]) {
    const long = piece.repeat(65_536 / piece.length);
    quick(piece, () => void (maskJsonBody(long), cleanPageEvents(Array(5).fill({ ...note.events![1], excerpt: long }))));
  }
  for (const long of [`<password>${"<![CDATA[]]>".repeat(5000)}`, `password ${"a1".repeat(30_000)}`, `<password>${"a".repeat(60_000)}`]) quick(long.slice(0, 30), () => void maskJsonBody(long));
  // "Bearer" before an escaped line break, in a JSON string: the search for the digit of the token stays within the token.
  for (const piece of ["Bearer\\n,", "Bearer\\\\n,", "Bearer\\n, ", "Bearer\\u0020,", "Bearer\\n\\/", "Bearer\\nab "]) {
    const long = `{"m":"${piece.repeat(Math.floor(65_000 / piece.length))}"}`;
    quick(piece, () => void (maskBearer(long), redactText(long), cleanPageEvents(Array(5).fill({ ...note.events![1], excerpt: long }))));
  }
  // The reading of the objects of a validation error, which starts only when a text names "value".
  for (const piece of ['"value":', "{'", "[' \\'", "' {", "'", "a'", '{"path":[', '"loc":["password",', '{"value":"', '{"path":"password","value":{', "['a',"]) {
    const long = `"value"${piece.repeat(Math.floor(65_000 / piece.length))}`;
    quick(`"value"${piece}`, () => void (maskJsonBody(long), cleanPageEvents(Array(5).fill({ ...note.events![1], excerpt: long }))));
  }
  // Then a value that never ends, in backslashes: 3 s for each response before.
  const barred = '{"path":"password","value":'.repeat(3000).slice(0, 32_768) + "\\".repeat(32_768);
  quick("path, value, then backslashes", () => void cleanPageEvents(Array(5).fill({ ...note.events![1], excerpt: barred })));
  for (const start of ['"otp":"', '"otp":[']) quick(`${start}\\…`, () => void maskJsonBody(`${start}${"\\".repeat(65_000)}a`));
  for (const piece of ["a-", "x ", "var(", "var(--a,", "--a:var(--a)", "url(\"", ":is(", "[", "\\", "(", "/*", ".a,"]) {
    const long = piece.repeat(100_000 / piece.length);
    const lookup: Lookup = () => ({ value: long, next: lookup });
    quick(piece, () => void (resolveChain(long, lookup), specificity(long), cleanStyleOrigins(Array(10).fill({ property: "color", name: "color", value: long, selector: `.${long}`, file: long, chain: [long] }))));
  }
  // 20 s before: the address of a page can end with a long run of slashes, then something else.
  quick("slashes in an address", () => void pageKeyOf(`https://site.test/${"/".repeat(100_000)}x`));
  const size = 16 * 1024 * 1024;
  const frame = Buffer.alloc(4 + size, " ");
  frame.writeUInt32LE(size);
  frame.write("1", 4);
  quick("16 MB frame", () => {
    const decoder = new FrameDecoder();
    let messages = 0;
    for (let at = 0; at < frame.length; at += 65_536) messages += decoder.push(frame.subarray(at, at + 65_536)).length;
    assert.equal(messages, 1);
  });
});
