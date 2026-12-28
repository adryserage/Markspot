// The steps the person recorded before a note, and the Playwright test they give. A typed value never
// comes here: only the name of the field. Names and addresses come from the page: they are untrusted
// data, and reach the generated code only inside a string (quote).
// Pure, tested in tests/unit/steps.test.ts and tests/unit/fuzz.test.ts.

import { t } from "./i18n.ts";
import { redactText } from "./model.ts";
import { INVISIBLE, RAW_MAX, cleanAddress, cutText, type PageEvent } from "./page-events.ts";
import { MASK } from "./secrets.ts";
import { UNSAFE } from "./source-hint.ts";

export const STEPS_MAX = 30;
const NAME_MAX = 80;
const SELECTOR_MAX = 300;

/** The roles a step can name. */
export const STEP_ROLES = [
  "button", "link", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox", "radio", "switch",
  "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
] as const;
export type StepRole = (typeof STEP_ROLES)[number];

/** The types of field that refuse the text "TODO", with a value that each one takes. A slider goes to its start, a file field gets no file. */
const FIELD_ACTIONS = {
  number: 'fill("1")',
  date: 'fill("2000-01-01")',
  time: 'fill("12:00")',
  "datetime-local": 'fill("2000-01-01T12:00")',
  month: 'fill("2000-01")',
  week: 'fill("2000-W01")',
  color: 'fill("#000000")',
  range: 'press("Home")',
  file: "setInputFiles([])",
} as const;
export type StepField = keyof typeof FIELD_ACTIONS;

/** How a test finds the element again. exact: another element has a longer name that contains this one. */
export type Locator =
  | { by: "role"; role: StepRole; name: string; exact?: true }
  | { by: "label"; name: string; exact?: true }
  | { by: "testid"; value: string }
  | { by: "css"; selector: string };

/** The first request that failed after the step. path: with its site when it is another one. */
interface Failure { method: string; path: string; status: number | null }

/** name: what the person sees. locator: absent when it would hold a secret, or a name that was cut. */
interface Target { name?: string; locator?: Locator }

export type Step = { failed?: Failure } & (
  | { kind: "open"; url: string }
  | ({ kind: "click" } & Target)
  | ({ kind: "fill"; field?: StepField } & Target)
  /** option: the place of the first option one can choose, never the one that was chosen. */
  | ({ kind: "select"; option: number } & Target)
  | ({ kind: "press"; key: "Enter" | "Escape" } & Target)
  | { kind: "submit" }
);

/** at: when the step began, in ms since 1970. Kept during the recording only. */
export type RecordedStep = Step & { at: number };

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);

/** What a person sees of a text of the page, on one line, masked then cut. */
function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let name = cutText(raw, RAW_MAX);
  // Cutting or masking can bring two parts together: again, until nothing changes.
  for (let before = ""; before !== name; ) {
    before = name;
    name = cutText(redactText(name.replace(/\s+/g, " ").replace(UNSAFE, "").replace(INVISIBLE, "").trim()), NAME_MAX);
  }
  return name;
}

/** A text the generated test can search for: whole, and without a secret. */
function isPlain(raw: unknown, max: number): raw is string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > max || raw.includes(MASK)) return false;
  // An invisible character stays in the locator, where it is written \uXXXX: here it must not hide a secret.
  const seen = raw.replace(UNSAFE, "").replace(INVISIBLE, "");
  return redactText(seen) === seen;
}

export function cleanLocator(raw: unknown): Locator | null {
  if (!raw || typeof raw !== "object") return null;
  const { by, role, name, exact, value, selector } = raw as Record<string, unknown>;
  const whole = exact === true ? { exact: true as const } : {};
  if (by === "role" && isOneOf(STEP_ROLES, role) && isPlain(name, NAME_MAX)) return { by, role, name, ...whole };
  if (by === "label" && isPlain(name, NAME_MAX)) return { by, name, ...whole };
  if (by === "testid" && isPlain(value, NAME_MAX)) return { by, value };
  // As in the anchor of a note: the selector is read without its escapes too.
  if (by === "css" && isPlain(selector, SELECTOR_MAX) && isPlain(selector.replaceAll("\\", ""), SELECTOR_MAX)) return { by, selector };
  return null;
}

/** Only the first address keeps its query: in the others, a search or a form puts what was typed. A route (#/…) is a page. */
export function cleanStepUrl(raw: unknown, first: boolean): string | null {
  if (typeof raw !== "string" || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (!first) {
    url.search = "";
    url.hash = /^#!?\//.test(url.hash) ? url.hash.split("?", 1)[0]! : "";
  }
  return cleanAddress(url.href);
}

const NO_SITE = "http://site.invalid";
function cleanFailure(raw: unknown): Failure | null {
  if (!raw || typeof raw !== "object") return null;
  const { method, path, status } = raw as Record<string, unknown>;
  if (typeof method !== "string" || !/^[A-Z][A-Z-]{0,19}$/.test(method) || typeof path !== "string") return null;
  const url = cleanStepUrl(path.startsWith("/") ? NO_SITE + path : path, false);
  if (!url) return null;
  const { origin, pathname } = new URL(url);
  return {
    method,
    path: origin === NO_SITE ? pathname : origin + pathname,
    status: Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599 ? (status as number) : null,
  };
}

function cleanStep(raw: unknown, first: boolean): Step | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, url, key, field, option, ...rest } = raw as Record<string, unknown>;
  const failure = cleanFailure(rest.failed);
  const failed = failure ? { failed: failure } : {};
  if (kind === "open") {
    const address = cleanStepUrl(url, first);
    return address === null ? null : { kind, url: address, ...failed };
  }
  if (kind === "submit") return { kind, ...failed };
  const name = cleanName(rest.name);
  const locator = cleanLocator(rest.locator);
  const target = { ...(name ? { name } : {}), ...(locator ? { locator } : {}), ...failed };
  if (kind === "click") return { kind, ...target };
  if (kind === "fill") return { kind, ...(typeof field === "string" && Object.hasOwn(FIELD_ACTIONS, field) ? { field: field as StepField } : {}), ...target };
  if (kind === "select") return { kind, option: Number.isInteger(option) && (option as number) >= 0 && (option as number) < 10_000 ? (option as number) : 0, ...target };
  if (kind === "press" && (key === "Enter" || key === "Escape")) return { kind, key, ...target };
  return null;
}

function cleanAll<T>(raw: unknown, keep: (step: Step, raw: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(raw)) return [];
  const kept: T[] = [];
  for (const item of raw.slice(0, STEPS_MAX)) {
    const step = cleanStep(item, kept.length === 0);
    if (step) kept.push(keep(step, item));
  }
  return kept;
}

/** The first 30 steps, rebuilt field by field, masked and cut; everything else is dropped. Cleaning twice changes nothing. */
export const cleanSteps = (raw: unknown): Step[] => cleanAll(raw, (step) => step);

/** The same during a recording, with the time of each step. */
export const cleanRecording = (raw: unknown): RecordedStep[] =>
  cleanAll(raw, (step, { at }) => ({ ...step, at: typeof at === "number" && Number.isFinite(at) ? at : 0 }));

/** Links the first request that failed after each step, and before the next one, to that step. end: the same limit for the last one. */
export function attachFailures(steps: RecordedStep[], requests: { at: number; event: PageEvent }[], end = Infinity): RecordedStep[] {
  const site = originOf(steps);
  return cleanRecording(steps.map((step, i) => {
    const until = steps[i + 1]?.at ?? end;
    const failure = requests.filter(({ at }) => at >= step.at && at < until).sort((a, b) => a.at - b.at)[0]?.event;
    if (failure?.kind !== "request") return step;
    const { origin, pathname } = new URL(failure.url);
    return { ...step, failed: { method: failure.method, path: origin === site ? pathname : origin + pathname, status: failure.status } };
  }));
}

const originOf = (steps: Step[]): string | null => {
  const open = steps.find((step) => step.kind === "open");
  return open ? new URL(open.url).origin : null;
};
/** Without the site of the test. "//x" alone would be another site. */
function shortAddress(address: string, site: string | null): string {
  const url = new URL(address);
  return url.origin === site && !url.pathname.startsWith("//") ? url.pathname + url.search + url.hash : url.href;
}

/** What names the element for a person: its name, or else what finds it in the page. */
function nameOf({ name, locator }: Target): string {
  if (name) return name;
  return locator?.by === "css" ? locator.selector : locator?.by === "testid" ? locator.value : (locator?.name ?? "?");
}

function describeAction(step: Step, site: string | null): string {
  switch (step.kind) {
    case "open": return t("step.open", { address: shortAddress(step.url, site) });
    case "submit": return t("step.submit");
    case "press": {
      const key = t(step.key === "Enter" ? "step.enterKey" : "overlay.escKey");
      return step.name || step.locator ? t("step.pressIn", { key, name: nameOf(step) }) : t("step.press", { key });
    }
    default: return t(`step.${step.kind}`, { name: nameOf(step) });
  }
}

/** One line for each step, in the current language: "clicks “Save” → POST /api/profile → 500". */
export function describeSteps(steps: Step[]): string[] {
  const site = originOf(steps);
  return steps.map((step) => {
    const { failed } = step;
    const line = `${describeAction(step, site)}${failed ? ` → ${failed.method} ${failed.path} → ${failed.status ?? t("overlay.requestFailed")}` : ""}`;
    // A selector can hold a line break: a step stays on its line.
    return line.replace(/\s+/g, " ").replace(UNSAFE, "").replace(INVISIBLE, "");
  });
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Variation_Selector}\p{Default_Ignorable_Code_Point}\u2028\u2029`]/gu;
/** The only way for a text of the page into the generated code: a string on one line, that neither the text nor a Markdown fence around it can end. */
const quote = (text: string): string =>
  JSON.stringify(text).replace(HIDDEN, (char) => char.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));

function locate(locator: Locator): string {
  const exact = "exact" in locator ? "exact: true" : "";
  switch (locator.by) {
    case "role": return `page.getByRole("${locator.role}", { name: ${quote(locator.name)}${exact && `, ${exact}`} })`;
    case "label": return `page.getByLabel(${quote(locator.name)}${exact && `, { ${exact} }`})`;
    case "testid": return `page.getByTestId(${quote(locator.value)})`;
    case "css": return `page.locator(${quote(locator.selector)})`;
  }
}

/** masked: the address holds the mask, the test cannot open it as it is. */
const maskedNote = (address: string) => (address.includes(encodeURIComponent(MASK)) ? " // TODO: a part of this address was masked" : "");

function openLine(address: string, site: string | null, before: Step | undefined): string {
  const { pathname, hash } = new URL(address);
  // The page went there by itself after an action. After a field, or another page, only the person did.
  if (!before || before.kind === "open" || before.kind === "fill") return `await page.goto(${quote(shortAddress(address, site))});${maskedNote(address)}`;
  const route = hash ? ` && url.hash === ${quote(hash)}` : "";
  return `await page.waitForURL((url) => url.pathname === ${quote(pathname)}${route});${maskedNote(address)}`;
}

function actionLine(step: Exclude<Step, { kind: "open" }>): string {
  if (step.kind === "submit") return "// The page submitted a form here.";
  if (step.kind === "press" && !step.locator) return `await page.keyboard.press("${step.key}");`;
  if (!step.locator) return `// TODO: ${step.kind} an element whose name was masked or cut`;
  const element = `await ${locate(step.locator)}`;
  switch (step.kind) {
    case "click": return `${element}.click();`;
    case "press": return `${element}.press("${step.key}");`;
    case "select": return `${element}.selectOption({ index: ${step.option} }); // TODO: the choice`;
    case "fill": return step.field ? `${element}.${FIELD_ACTIONS[step.field]}; // TODO: the value` : `${element}.fill("TODO");`;
  }
}

/** The skeleton of a test that replays the steps, to complete with what the note expects. */
export function playwrightTest(seq: number, steps: Step[]): string {
  const site = originOf(steps);
  return [
    'import { test } from "@playwright/test";',
    "",
    ...(site ? [`// baseURL in playwright.config.ts: ${quote(site)}`] : []),
    `test("note ${seq}", async ({ page }) => {`,
    ...[
      ...(steps[0]?.kind === "open" ? [] : ["// TODO: open the page"]),
      ...steps.map((step, i) => (step.kind === "open" ? openLine(step.url, site, steps[i - 1]) : actionLine(step))),
      "// TODO: what the note expects",
    ].map((line) => `  ${line}`),
    "});",
  ].join("\n");
}
