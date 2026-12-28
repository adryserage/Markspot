import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setLang } from "../../src/core/i18n.ts";
import { STEPS_MAX, attachFailures, cleanRecording, cleanSteps, describeSteps, playwrightTest, type RecordedStep, type Step } from "../../src/core/steps.ts";

afterEach(() => setLang("en"));

const SITE = "http://localhost:3000";
const TOKEN = `ghp_${"a1B2".repeat(10)}`;
const role = (name: string, by = "button") => ({ by: "role", role: by, name });
const click = (name: string, over: object = {}) => ({ kind: "click", name, locator: role(name), ...over });
const open = (url: string) => ({ kind: "open", url: SITE + url });
/** The lines of the test's body, without the last TODO. */
const body = (steps: unknown[]) => playwrightTest(7, cleanSteps(steps)).split("\n").slice(4, -2).map((line) => line.trim());

// The example of the issue.
const EXAMPLE = [
  open("/profile"),
  click("Modifier"),
  { kind: "fill", name: "Courriel", locator: { by: "label", name: "Courriel" } },
  click("Enregistrer", { failed: { method: "POST", path: "/api/profile", status: 500 } }),
];

test("the steps read as a scenario, in both languages, and give a test to complete", () => {
  const steps = cleanSteps(EXAMPLE);
  assert.deepEqual(describeSteps(steps), ["opens /profile", "clicks “Modifier”", "fills “Courriel” (value not kept)", "clicks “Enregistrer” → POST /api/profile → 500"]);
  setLang("fr");
  assert.deepEqual(describeSteps(steps), ["ouvre /profile", "clique « Modifier »", "remplit « Courriel » (valeur non gardée)", "clique « Enregistrer » → POST /api/profile → 500"]);
  assert.equal(playwrightTest(7, steps), `import { test } from "@playwright/test";

// baseURL in playwright.config.ts: "http://localhost:3000"
test("note 7", async ({ page }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: "Modifier" }).click();
  await page.getByLabel("Courriel").fill("TODO");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  // TODO: what the note expects
});`);
});

test("only the known fields go through: a typed value, a chosen option or a key never do", () => {
  const leak = { value: "typed-secret", text: "typed-secret", data: "typed-secret", chosen: "typed-secret" };
  const raw = [
    { ...open("/"), ...leak },
    { ...click("Save"), ...leak, locator: { ...role("Save"), ...leak } },
    { kind: "fill", name: "City", field: "typed-secret", ...leak },
    { kind: "select", name: "Country", option: "typed-secret", ...leak },
    { kind: "press", key: "a", ...leak },
    { kind: "press", key: "Enter", ...leak },
    { kind: "submit", name: "typed-secret", ...leak, failed: { method: "POST", path: "/x?q=typed-secret", status: 500, body: "typed-secret" } },
    { kind: "typed-secret" },
  ];
  const steps = cleanSteps(raw);
  assert.deepEqual(steps, [
    open("/"),
    click("Save"),
    { kind: "fill", name: "City" },
    { kind: "select", option: 0, name: "Country" },
    { kind: "press", key: "Enter" },
    { kind: "submit", failed: { method: "POST", path: "/x", status: 500 } },
  ]);
  for (const text of [JSON.stringify(cleanRecording(raw)), describeSteps(steps).join(), playwrightTest(1, steps)]) assert.ok(!text.includes("typed-secret"), text);
});

test("30 steps at most, and malformed ones are dropped", () => {
  assert.equal(STEPS_MAX, 30);
  assert.equal(cleanSteps([open("/"), ...Array(40).fill(click("Next"))]).length, 30);
  for (const raw of [undefined, null, "x", {}, [], [null, 3, "x", {}, { kind: "open" }, { kind: "open", url: "file:///etc/x" }, { kind: "open", url: 3 }]]) assert.deepEqual(cleanSteps(raw), []);
});

test("a secret in a name or a selector is masked, and is never searched for by the test", () => {
  const long = "word ".repeat(40);
  for (const [name, hidden] of [[`Copy ${TOKEN}`, TOKEN], ["Password: hunter2-x", "hunter2"], [`See /cb?token=s3cr3tV4lue`, "s3cr3t"], [`Copy gh\u200bp_${"a1B2".repeat(10)}`, "a1B2"], [long, long]] as const) {
    for (const locator of [role(name), { by: "label", name }, { by: "testid", value: name }, { by: "css", selector: `button[aria-label="${name}"]`.padEnd(name === long ? 400 : 0) }]) {
      const steps = cleanSteps([open("/"), { kind: "click", name, locator }]);
      const [, step] = steps as [Step, Step & { name: string }];
      assert.ok(!("locator" in step), JSON.stringify(step));
      assert.ok(step.name.length <= 80);
      for (const text of [JSON.stringify(steps), playwrightTest(1, steps), ...describeSteps(steps)]) assert.ok(!text.includes(hidden), text);
      assert.match(playwrightTest(1, steps), /TODO: click an element whose name was masked or cut/);
      assert.deepEqual(cleanSteps(steps), steps);
    }
  }
});

test("only the first address keeps its query, masked; the others keep a route, and nothing a form or a search put there", () => {
  const steps = cleanSteps([open("/list?page=2&token=s3cr3t"), click("Go"), open("/search?q=typed#typed"), click("Go"), open("/app?x=typed#/orders/3?q=typed"), click("Go"), open("/reset/Zq9xW98765432109876")]);
  const urls = steps.flatMap((step) => (step.kind === "open" ? [step.url.slice(SITE.length)] : []));
  assert.deepEqual(urls, ["/list?page=2&token=%5Bmasqu%C3%A9%5D", "/search", "/app#/orders/3", "/reset/%5Bmasqu%C3%A9%5D"]);
  assert.deepEqual(cleanSteps(steps), steps);
  assert.deepEqual(body(steps).filter((line) => !line.includes("getByRole")), [
    'await page.goto("/list?page=2&token=%5Bmasqu%C3%A9%5D"); // TODO: a part of this address was masked',
    'await page.waitForURL((url) => url.pathname === "/search");',
    'await page.waitForURL((url) => url.pathname === "/app" && url.hash === "#/orders/3");',
    'await page.waitForURL((url) => url.pathname === "/reset/%5Bmasqu%C3%A9%5D"); // TODO: a part of this address was masked',
  ]);
});

test("a page the person opened by hand is opened, and a path that looks like another site stays on this one", () => {
  assert.deepEqual(body([open("/a"), open("/b"), { kind: "fill", name: "City", locator: role("City", "textbox") }, open("/c"), open("//evil.test/x")]), [
    'await page.goto("/a");',
    'await page.goto("/b");',
    'await page.getByRole("textbox", { name: "City" }).fill("TODO");',
    'await page.goto("/c");',
    'await page.goto("http://localhost:3000//evil.test/x");',
  ]);
  assert.match(playwrightTest(1, cleanSteps([click("Go")])), /\{\n {2}\/\/ TODO: open the page\n/, "the first line was removed");
});

test("each kind of locator, and each type of field gets a value it accepts", () => {
  const field = (type: string) => ({ kind: "fill", field: type, locator: { by: "testid", value: "f" } });
  assert.deepEqual(body([
    open("/"),
    click("Save", { locator: { ...role("Save"), exact: true } }),
    { kind: "click", locator: { by: "label", name: "Yes", exact: true } },
    { kind: "click", locator: { by: "css", selector: 'form > [name="a"]' } },
    { kind: "select", option: 1, locator: { by: "label", name: "Country" } },
    { kind: "press", key: "Enter", locator: role("Find", "searchbox") },
    { kind: "press", key: "Escape" },
    { kind: "submit" },
    ...["number", "date", "time", "datetime-local", "month", "week", "color", "range", "file", "email"].map(field),
  ]).slice(1), [
    'await page.getByRole("button", { name: "Save", exact: true }).click();',
    'await page.getByLabel("Yes", { exact: true }).click();',
    'await page.locator("form > [name=\\"a\\"]").click();',
    'await page.getByLabel("Country").selectOption({ index: 1 }); // TODO: the choice',
    'await page.getByRole("searchbox", { name: "Find" }).press("Enter");',
    'await page.keyboard.press("Escape");',
    "// The page submitted a form here.",
    ...['fill("1")', 'fill("2000-01-01")', 'fill("12:00")', 'fill("2000-01-01T12:00")', 'fill("2000-01")', 'fill("2000-W01")', 'fill("#000000")', 'press("Home")', "setInputFiles([])"].map((action) => `await page.getByTestId("f").${action}; // TODO: the value`),
    'await page.getByTestId("f").fill("TODO");',
  ]);
});

test("the first request that failed after a step, and before the next one, is linked to it", () => {
  const steps = cleanRecording([{ ...open("/"), at: 100 }, { ...click("A"), at: 200 }, { ...click("B"), at: 300 }, { ...click("C"), at: 400 }]);
  const failed = (at: number, url: string, status: number | null = 500) => ({ at, event: { kind: "request", method: "GET", url, status, ms: 1 } as const });
  const linked = attachFailures(steps, [failed(50, `${SITE}/early`), failed(299, `${SITE}/second`), failed(200, `${SITE}/first?q=typed`), failed(450, "https://api.test/x?q=typed", null)]);
  assert.deepEqual(linked.map(({ failed }) => failed), [undefined, { method: "GET", path: "/first", status: 500 }, undefined, { method: "GET", path: "https://api.test/x", status: null }]);
  assert.deepEqual(linked.map(({ at }) => at), [100, 200, 300, 400]);
  assert.equal(describeSteps(linked).at(-1), "clicks “C” → GET https://api.test/x → failed");
  const last = (at: number) => attachFailures(steps, [failed(at, `${SITE}/last`)], 450).at(-1)!.failed;
  assert.deepEqual([last(449)?.path, last(450)], ["/last", undefined], "the person went on at 450: the last step ends there");
  assert.ok(!JSON.stringify(cleanSteps(linked satisfies RecordedStep[])).includes('"at"'), "the note keeps no time");
});
