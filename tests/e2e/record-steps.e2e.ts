// Test on the dedicated Chrome (CDP 127.0.0.1:9223): "Record the steps". Does a scenario as a person would,
// reads what the note, the copy and the browser keep of it, then compiles the generated test and replays it
// on the same page. Needs the local program.
// Run: npm run build && node tests/e2e/record-steps.e2e.ts [file for a screenshot of the box]

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { transform } from "esbuild";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { describeSteps, playwrightTest, type Step } from "../../src/core/steps.ts";
import { renderThread } from "../../src/mcp/render.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { assertModal, assertTyping, button, classes, click, flat, isVisible, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const TYPED = ["Zebulon-typed", "2031-03-07", "chosen-lyon"];
const TOKEN = `ghp_${"a1B2".repeat(10)}`;

// did() is the page's own account of what happened: the replay must give the same one.
const SCRIPT = `
  const did = (what) => {
    const before = sessionStorage.getItem("did") ?? "";
    if (!before.endsWith(what + "|")) sessionStorage.setItem("did", before + what + "|"); // a date changes at each digit
  };
  const on = (id, type, run) => document.getElementById(id)?.addEventListener(type, run);
  on("edit", "click", () => did("edit"));
  on("email", "change", () => did("email"));
  on("day", "change", () => did("day"));
  on("city", "change", () => did("city"));
  on("agree", "change", (e) => did("agree " + e.target.checked));
  on("fancy", "change", (e) => did("fancy " + e.target.checked));
  on("tested", "click", () => did("tested"));
  on("plain", "click", () => did("plain"));
  on("find", "keydown", (e) => { if (e.key === "Enter") { did("find"); history.pushState(0, "", "/results?q=" + e.target.value); } });
  on("chat", "keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); did("chat"); } });
  on("save", "click", () => { did("save"); fetch("/api/profile?q=" + document.getElementById("email").value, { method: "POST" }); });
  on("sort", "change", (e) => e.target.form.requestSubmit());
  addEventListener("keydown", (e) => { if (e.key === "Escape") did("escape"); });
  const late = () => fetch("/api/late", { method: "POST" });
  on("late", "click", late);
  on("area", "input", late);
  on("pick", "change", (e) => e.target.form.requestSubmit());
  on("form", "submit", (e) => { e.preventDefault(); history.pushState(null, "", "/sent"); late(); });
  on("area", "keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") late(); });
`;
const PROFILE = `
  <button id="edit" type="button"><svg width="10" height="10" aria-hidden="true"><text>x</text></svg> <span>Edit</span></button>
  <p><label for="email">Email</label> <input id="email"> <label>Email for backup <input></label></p>
  <p><label>Birthday <input id="day" type="date"></label></p>
  <p><label>City <select id="city"><option value="">Choose…</option><option>first-paris</option><option>chosen-lyon</option></select></label></p>
  <p><label id="agree-label"><input id="agree" type="checkbox"> I agree</label>
     <label id="fancy-label"><input id="fancy" type="checkbox" style="display:none"> Fancy</label></p>
  <p><input id="find" placeholder="Find a person"> <label>Message <textarea id="message"></textarea></label></p>
  <div id="chat" contenteditable aria-label="Chat" style="border:1px solid;height:24px"></div>
  <p><button id="token" type="button">Copy <b>${TOKEN.slice(0, 12)}</b>${TOKEN.slice(12)}</button>
     <button id="tested" type="button" data-testid="tested">View</button> <button id="plain" type="button">View</button></p>
  <button id="save" type="button">Save</button>
  <form action="/search"><label>Name <input id="name" name="q"></label> <button id="go">Go</button></form>
  <form action="/sorted" onsubmit="event.preventDefault()"><label>Sort by <select id="sort"><option>a</option><option>chosen-lyon</option></select></label></form>`;
const PAGES: Record<string, string> = {
  "/profile": PROFILE,
  "/search": `<a id="details" href="/details">Details</a>`,
  "/details": `<button id="wrong" type="button">Wrong</button> <a id="old" href="/old">Old page</a> <button id="late" type="button">Late</button> <input id="area" aria-label="Area"> <form id="form"><button id="send">Send</button> <label>Pick <select id="pick"><option>a</option><option>chosen-lyon</option></select></label></form>`,
  "/away": `<p id="wrong">Elsewhere</p>`,
};
const server = createServer((request, response) => {
  const path = new URL(request.url!, "http://x").pathname;
  if (path === "/old") return void response.writeHead(302, { location: "/details" }).end();
  if (path === "/api/late") return void setTimeout(() => response.writeHead(500).end(), 300);
  const html = PAGES[path];
  response.writeHead(html ? 200 : 500, { "content-type": "text/html; charset=utf-8" });
  response.end(html ? `<!doctype html><title>Steps</title><body style="padding:70px 30px;font:16px sans-serif">${html}<script>${SCRIPT}</script>` : "no");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as { port: number };
const SITE = `http://localhost:${port}`;

const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const config = await loadConfig();
const store = await openAgentStore(config);
const work = await mkdtemp(join(tmpdir(), "markspot-steps-"));
const pages: Page[] = [];
const logs: string[] = [];

async function open(path: string): Promise<{ page: Page; dom: CDPSession }> {
  const opened = context.waitForEvent("page", (p) => p.url() === SITE + path);
  await cdp.send("Target.createTarget", { url: SITE + path, ...WINDOW });
  const page = await opened;
  pages.push(page);
  page.setDefaultTimeout(10_000);
  page.on("console", (message) => logs.push(message.text()));
  page.on("pageerror", (error) => logs.push(String(error)));
  await page.waitForLoadState("load");
  await page.bringToFront();
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  return { page, dom };
}
const texts = async (dom: CDPSession) => (await flat(dom)).map(textOf);
/** What the bar says, or null when it is not shown. */
async function bar(dom: CDPSession): Promise<string | null> {
  const nodes = await flat(dom);
  const node = nodes.find((n) => classes(n).includes("bar"));
  if (!node || !(await isVisible(dom, node))) return null;
  return nodes.filter((n) => n.parentId === node.nodeId).map(textOf)[0] ?? "";
}
async function recorded(dom: CDPSession, count: number, when: string): Promise<void> {
  const expected = `Recording: ${count} step${count === 1 ? "" : "s"}`;
  await until(async () => (await bar(dom).catch(() => null)) === expected);
  assert.equal(await bar(dom), expected, when);
}
async function startRecording(page: Page, dom: CDPSession): Promise<void> {
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "the notes menu");
  await click(page, dom, button("Record the steps"), "Record the steps");
  await recorded(dom, 1, "the page is the first step");
}
async function openBox(page: Page, dom: CDPSession, selector: string): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await until(async () => (await texts(dom)).includes("Save note"));
  await assertTyping(page, "the comment field is not ready");
}
/** The list of steps of the box, as the person reads it. */
async function listed(dom: CDPSession): Promise<string[]> {
  const nodes = await flat(dom);
  const list = nodes.find((n) => n.nodeName === "OL" && nodes.some((d) => d.nodeId === n.parentId && d.nodeName === "DETAILS"));
  if (!list || !(await isVisible(dom, list))) return [];
  const rows = new Set(nodes.filter((n) => n.parentId === list.nodeId).map((n) => n.nodeId));
  return nodes.filter((n) => n.nodeName === "CODE" && rows.has(n.parentId!)).map(textOf);
}
const noteOf = async (comment: string) => (await store.list()).find((t) => t.annotation.comment === comment);
async function saved(page: Page, comment: string) {
  await page.keyboard.type(comment);
  await page.keyboard.press("Enter");
  await until(async () => (await noteOf(comment)) !== undefined);
  const note = await noteOf(comment);
  assert.ok(note, `the note "${comment}" did not reach the local program`);
  await page.waitForTimeout(300);
  return note;
}
const kept = () => inExtension<string>(CDP_URL, "Promise.all([chrome.storage.session.get(), chrome.storage.local.get()]).then((all) => JSON.stringify(all))");
const held = () => inExtension<string>(CDP_URL, "chrome.storage.session.get().then((all) => JSON.stringify(all))");
function assertClean(text: string, where: string): void {
  for (const secret of [...TYPED, TOKEN, TOKEN.slice(4)]) assert.ok(!text.includes(secret), `${secret} is in ${where}:\n${text.slice(0, 3000)}`);
}

/** Compiles the generated test, then runs it with a small stand-in for @playwright/test. */
async function replay(code: string): Promise<string> {
  await writeFile(join(work, "stub.mjs"), "export const tests = []; export const test = (title, run) => tests.push({ title, run });");
  const compiled = await transform(code.replace('"@playwright/test"', '"./stub.mjs"'), { loader: "ts", format: "esm" });
  const file = join(work, `note-${Date.now()}.mjs`);
  await writeFile(file, compiled.code);
  await import(pathToFileURL(file).href);
  const { tests } = (await import(pathToFileURL(join(work, "stub.mjs")).href)) as { tests: { title: string; run: (fixtures: { page: Page }) => Promise<void> }[] };
  const clean = await browser.newContext({ baseURL: SITE, locale: "en-US" });
  try {
    const page = await clean.newPage();
    page.setDefaultTimeout(5000);
    await tests.pop()!.run({ page });
    return await page.evaluate(() => sessionStorage.getItem("did") ?? "");
  } finally {
    await clean.close();
  }
}

try {
  await loadExtension(cdp, CDP_URL);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: SITE });
  const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8")) as { permissions: string[]; host_permissions?: unknown };
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage", "unlimitedStorage", "contextMenus", "nativeMessaging"], "no new permission");
  assert.equal(manifest.host_permissions, undefined);

  // Annotation mode alone records nothing.
  const { page, dom } = await open("/profile");
  await startAnnotating(cdp, page);
  await page.keyboard.press("Escape");
  await page.click("#edit");
  await page.fill("#email", TYPED[0]!);
  await startAnnotating(cdp, page);
  assert.equal(await held(), "{}", "nothing is kept without a recording");
  await openBox(page, dom, "#save");
  assert.deepEqual(await listed(dom), []);
  await page.keyboard.press("Escape");
  await page.reload();
  await page.evaluate(() => sessionStorage.clear());
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  console.log("ok: nothing is recorded before the person asks for it, and the bar shows the recording");

  // One step of each kind.
  await page.click("#edit svg"); // its button is the step
  await recorded(dom, 2, "a click");
  await page.click("#email");
  await page.keyboard.type(TYPED[0]!);
  await recorded(dom, 3, "a field, whatever the number of letters; the click that put the cursor there is not a step");
  await page.focus("#day");
  await page.keyboard.type("03072031");
  await page.locator("#city").focus();
  await page.keyboard.type("chosen");
  await recorded(dom, 5, "a date and a choice");
  await page.click("#agree-label", { position: { x: 60, y: 8 } });
  await recorded(dom, 6, "a label and its box are one click");
  await page.click("#fancy-label");
  await recorded(dom, 7, "a label whose box is hidden");
  await page.click("#message");
  await page.keyboard.type(TYPED[0]!);
  await page.keyboard.press("Enter"); // a new line: typing
  await page.keyboard.type("more");
  await recorded(dom, 8, "a new line in an area is not a step");
  await page.click("#chat");
  await page.keyboard.type(TYPED[0]!);
  await page.keyboard.press("Enter"); // the page takes it
  await recorded(dom, 10, "Enter that the page handles in an area");
  await page.keyboard.press("Escape");
  await page.click("#token");
  await page.click("#tested");
  await page.click("#plain");
  await recorded(dom, 14, "Escape goes to the page, then three clicks");
  // What the page does by itself is not a step.
  await page.evaluate(() => {
    document.getElementById("save")!.dispatchEvent(new MouseEvent("mousemove"));
    document.getElementById("wrong")?.click();
    document.getElementById("message")!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.click("#save");
  await page.waitForTimeout(300);
  await page.click("#find");
  await page.keyboard.type(TYPED[0]!);
  await page.keyboard.press("Enter");
  await recorded(dom, 18, "a click, a field, Enter, and the address it changed");
  await page.click("#name");
  await page.keyboard.type(TYPED[0]!);
  await page.keyboard.press("Enter"); // sends the form: a whole new page
  await page.waitForURL("**/search?**");
  await recorded(dom, 21, "the recording goes on in the next page of the site");
  await page.click("#details");
  await page.waitForURL("**/details");
  await recorded(dom, 23, "and in the one after it");
  assert.match(await held(), /"recording":true/);
  assertClean(await kept(), "the extension's storage, during the recording");
  console.log("ok: clicks, fields, choices, Enter, Escape and pages are recorded, across the pages of the site");

  await click(page, dom, button("Stop"), "Stop");
  await until(async () => (await bar(dom)) === "23 steps recorded. Now mark what is wrong.");
  assert.equal(await bar(dom), "23 steps recorded. Now mark what is wrong.", "the click on Stop is not a step");
  await openBox(page, dom, "#wrong");
  const scenario = [
    "opens /profile",
    "clicks “Edit”",
    "fills “Email” (value not kept)",
    "fills “Birthday” (value not kept)",
    "chooses in “City” (choice not kept)",
    "clicks “I agree”",
    "clicks “Fancy”",
    "fills “Message” (value not kept)",
    "fills “Chat” (value not kept)",
    "presses Enter in “Chat”",
    "presses Esc in “Chat”",
    "clicks “Copy [masqué]”",
    "clicks “View”",
    "clicks “View”",
    "clicks “Save”",
    "fills “Find a person” (value not kept)",
    "presses Enter in “Find a person”",
    "opens /results",
    "fills “Name” (value not kept)",
    "presses Enter in “Name”",
    "opens /search",
    "clicks “Details”",
    "opens /details",
  ];
  assert.deepEqual(await listed(dom), scenario);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  // The first line goes, and stays out after "Cancel" too.
  await click(page, dom, (n, text) => button("Remove")(n, text), "Remove");
  await click(page, dom, button("Cancel"), "Cancel");
  await openBox(page, dom, "#wrong");
  assert.deepEqual(await listed(dom), scenario.slice(1));
  await page.keyboard.type("Nothing happens");
  await click(page, dom, (n, text) => button("Copy for Claude")(n, text) && !classes(n).includes("quick-button"), "Copy for Claude");
  await until(async () => (await noteOf("Nothing happens")) !== undefined && (await page.evaluate(() => navigator.clipboard.readText())).includes("Nothing happens"));
  const note = (await noteOf("Nothing happens"))!;
  const steps = note.annotation.steps!;
  assert.equal(steps.length, 22);
  const copy = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copy.includes("`clicks “Edit”`") && copy.includes(playwrightTest(note.annotation.seq, steps)), copy);
  const rendered = renderThread(note, {}, "token");
  assert.ok(rendered.includes("1. clicks “Edit”") && rendered.includes('page.getByRole("button", { name: "Edit" }).click();'), rendered);
  for (const text of [copy, rendered]) assert.ok(!text.includes('goto("/profile")'), "the removed line is in neither the scenario nor the test");
  assertClean(copy, "the copy");
  assertClean(rendered, "what Claude reads");
  assertClean(await readFile(join(config.dataDir, "local", note.annotation.id, "annotation.json"), "utf8"), "annotation.json");
  assertClean(await kept(), "the extension's storage");
  assertClean(logs.join("\n"), "the console");
  await until(async () => (await held()) === "{}");
  assert.equal(await held(), "{}", "nothing is left once the note is saved");
  console.log("ok: the list is shown first, a removed line stays out, and no typed or chosen value is kept anywhere");

  // How each element is found.
  const finder = (name: string, nth = 0) => {
    const { locator } = steps.filter((step): step is Extract<Step, { kind: "click" | "fill" | "select" | "press" }> => "name" in step && step.name === name)[nth]!;
    return locator;
  };
  assert.deepEqual(finder("Edit"), { by: "role", role: "button", name: "Edit" });
  assert.deepEqual(finder("Email"), { by: "label", name: "Email", exact: true });
  assert.deepEqual(finder("City"), { by: "label", name: "City" });
  assert.deepEqual(finder("I agree"), { by: "label", name: "I agree" });
  assert.deepEqual(finder("Find a person"), { by: "role", role: "textbox", name: "Find a person" });
  assert.deepEqual(finder("View"), { by: "testid", value: "tested" });
  assert.deepEqual(finder("View", 1), { by: "css", selector: "#plain" });
  assert.deepEqual(finder("Copy [masqué]"), { by: "css", selector: "#token" }, "a name with a secret is not searched for");
  console.log("ok: label or role and name first, then data-testid, then a selector");

  // The test it gives, with the first line back, does the same things in the page.
  const did = await page.evaluate(() => sessionStorage.getItem("did"));
  assert.equal(did, "edit|email|day|city|agree true|fancy true|chat|escape|tested|plain|save|find|", "the page saw everything, Escape too");
  assert.equal(await replay(playwrightTest(1, [{ kind: "open", url: `${SITE}/profile` }, ...steps])), did);
  console.log("ok: the generated test compiles and replays the scenario");

  // A failed request, a form that the page sends by itself, a reload, the way back, a redirection.
  await page.keyboard.press("Escape");
  await page.goto(`${SITE}/profile`);
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  await page.click("#save");
  await until(async () => (await page.evaluate(() => performance.getEntriesByType("resource").length)) > 0);
  await page.locator("#sort").focus();
  await page.keyboard.type("chosen");
  await recorded(dom, 4, "a click, a choice, and the form that the choice sends");
  await startAnnotating(cdp, page); // Alt+C stops it too, when a dialog of the page is over the bar
  await openBox(page, dom, "#save");
  assert.deepEqual(await listed(dom), ["opens /profile", "clicks “Save” → POST /api/profile → 500", "chooses in “Sort by” (choice not kept)", "submits the form"]);
  const failed = (await saved(page, "Save fails")).annotation.steps!;
  assert.deepEqual(failed[1], { kind: "click", name: "Save", locator: { by: "role", role: "button", name: "Save" }, failed: { method: "POST", path: "/api/profile", status: 500 } });
  assertClean(JSON.stringify(failed), "the steps");
  console.log("ok: a failed request is linked to its step");

  await page.keyboard.press("Escape");
  await page.goto(`${SITE}/search`);
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  await page.waitForTimeout(1100); // two pages within a second are one: a redirection
  await page.reload();
  await recorded(dom, 2, "a reload");
  await page.click("#details");
  await recorded(dom, 4, "the next page");
  await page.waitForTimeout(1100);
  await page.goBack({ waitUntil: "commit" }); // from the browser's memory: no "load"
  await recorded(dom, 5, "the way back");
  await page.click("#details");
  await recorded(dom, 7, "and it goes on there");
  await page.click("#old");
  await page.waitForURL("**/details");
  await recorded(dom, 9, "a redirection of the site");
  const back = JSON.parse(await held()) as Record<string, { steps: Step[] }>;
  const round = Object.values(back)[0]!.steps;
  assert.deepEqual(describeSteps(round), ["opens /search", "opens /search", "clicks “Details”", "opens /details", "opens /search", "clicks “Details”", "opens /details", "clicks “Old page”", "opens /details"]);
  await replay(playwrightTest(1, round));
  console.log("ok: a reload, the way back and a redirection are followed, and replayed");

  // Another site: Chrome keeps Markspot out. The recording stops, says so, and its steps wait.
  await page.goto(`http://127.0.0.1:${port}/away`);
  await until(async () => (await held()).includes('"recording":false'));
  assert.match(await held(), /"recording":false/);
  const icon = await inExtension<[string, string]>(CDP_URL, `(async () => {
    const [id] = Object.keys(await chrome.storage.session.get()).map((key) => Number(key.split(":")[1]));
    for (let i = 0; i < 30 && !(await chrome.action.getBadgeText({ tabId: id })); i++) await new Promise((r) => setTimeout(r, 100));
    return [await chrome.action.getBadgeText({ tabId: id }), await chrome.action.getTitle({ tabId: id })];
  })()`);
  assert.deepEqual(icon, ["!", "Markspot stopped recording: the tab left the site. Press Alt+C to find your steps again."]);
  await page.click("#wrong");
  await startAnnotating(cdp, page);
  await until(async () => (await bar(dom))?.startsWith("The recording has stopped.") === true);
  assert.equal(await bar(dom), "The recording has stopped. 9 steps are kept for your next note.", "the click on the other site is not one of them");
  // Leaving annotation mode forgets them.
  await page.keyboard.press("Escape");
  await until(async () => (await held()) === "{}");
  assert.equal(await held(), "{}");
  await page.click("#wrong");
  assert.equal(await held(), "{}", "nothing is recorded once the mode is closed");
  console.log("ok: on another site, the recording stops, says so, and gives its steps back");

  // 30 steps at most, even when the last one leaves the page. Closing the tab forgets.
  await page.goto(`${SITE}/details`);
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  for (let i = 0; i < 28; i++) await page.click("#wrong");
  await recorded(dom, 29, "one step left");
  await page.click("#late"); // its request fails after the recording stopped
  await until(async () => (await bar(dom))?.startsWith("The recording stopped at 30 steps.") === true);
  assert.equal(await bar(dom), "The recording stopped at 30 steps. Now mark what is wrong.");
  await openBox(page, dom, "#wrong");
  assert.equal((await listed(dom)).at(-1), "clicks “Late” → POST /api/late → 500");
  await page.keyboard.press("Escape"); // the box
  await assertModal(page, false, "the box is closed");
  await page.keyboard.press("Escape"); // the mode
  // The person goes on while the last request is waited for: what this sends is not the doing of the 30th step.
  const goesOn: [string, () => Promise<void>][] = [
    ["a click", () => page.click("#late")],
    ["Enter", () => page.keyboard.press("Enter")],
    ["Escape", () => page.keyboard.press("Escape")],
    ["typing", () => page.keyboard.type("x")],
  ];
  let missed = 0;
  for (const [what, act] of goesOn) for (let done = false; !done; ) {
    await startAnnotating(cdp, page);
    await startRecording(page, dom);
    for (let i = 0; i < 28; i++) await page.click("#wrong");
    await recorded(dom, 29, "one step left");
    await page.click("#area"); // the page answers each key pressed there with a request
    await page.waitForTimeout(300);
    const [answered] = await Promise.all([page.waitForResponse("**/api/late", { timeout: 3000 }).catch(() => null), act()]);
    // Markspot takes the page back a second after the 30th step: on a busy computer, the act can come too late to reach it.
    if (!answered) {
      assert.ok(++missed <= 5, `${what} never reaches the page`);
      for (let i = 0; i < 2; i++) await page.keyboard.press("Escape"); // the box that a click opened, then the mode
      await until(async () => (await held()) === "{}");
      continue;
    }
    done = true;
    await until(async () => (await bar(dom))?.startsWith("The recording stopped at 30 steps.") === true);
    await openBox(page, dom, "#wrong");
    const rows = await listed(dom);
    assert.deepEqual([rows.length, rows.at(-1)], [30, "clicks “Area”"], what);
    await page.keyboard.press("Escape");
    await assertModal(page, false, "the box is closed");
    await page.keyboard.press("Escape");
  }
  // The form that the 30th step sends, and the address that changes with it, are still its doing.
  const sends: [string, () => Promise<void>][] = [
    ["clicks “Send”", () => page.click("#send")],
    ["chooses in “Pick” (choice not kept)", () => page.keyboard.type("chosen")],
  ];
  for (const [what, act] of sends) {
    await startAnnotating(cdp, page);
    await startRecording(page, dom);
    for (let i = 0; i < 28; i++) await page.click("#wrong");
    await recorded(dom, 29, "one step left");
    await page.focus("#pick");
    await act();
    await until(async () => (await bar(dom))?.startsWith("The recording stopped at 30 steps.") === true);
    await openBox(page, dom, "#wrong");
    assert.equal((await listed(dom)).at(-1), `${what} → POST /api/late → 500`);
    await page.goto(`${SITE}/details`);
  }
  // Away and back while the last request is still waited for: the page left, and does not take up its recording.
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  for (let i = 0; i < 28; i++) await page.click("#wrong");
  await recorded(dom, 29, "one step left");
  await page.evaluate(() => Object.assign(window, { left: true }));
  await page.click("#wrong");
  await page.goto(`${SITE}/search`);
  await page.goBack({ waitUntil: "commit" });
  await page.waitForTimeout(1500);
  assert.ok(await page.evaluate(() => "left" in window), "the page came back from the browser's memory");
  assert.equal(await bar(dom), null);
  await startAnnotating(cdp, page);
  await startRecording(page, dom);
  for (let i = 0; i < 28; i++) await page.click("#wrong");
  await recorded(dom, 29, "one step left");
  await page.click("#old");
  await page.waitForURL("**/details");
  await until(async () => (await held()).includes('"recording":false'));
  assert.equal((Object.values(JSON.parse(await held()) as Record<string, { steps: Step[] }>)[0]!).steps.length, 30, "the last click is kept though its page is gone");
  await page.close();
  await until(async () => (await held()) === "{}");
  await new Promise((resolve) => setTimeout(resolve, 1200)); // past the wait for the last request
  assert.equal(await held(), "{}", "a closed tab leaves nothing");
  console.log("ok: 30 steps at most, and nothing is left of a closed tab");
} finally {
  for (const page of pages) await page.close().catch(() => undefined);
  server.close();
  server.closeAllConnections();
  await rm(work, { recursive: true, force: true });
  await browser.close();
}
