// Real test of the whole chain with Codex, by hand (not in CI, costs a few Codex turns): a real `codex exec`
// session listens, the dedicated Chrome, a note, choosing the session, "Send to the agent", then Codex changes the
// file as asked and resolves the note. Nothing may happen before the click. Codex keeps your account and your
// config.toml; only this run approves the Markspot tools, and Codex can write only in the temporary project.
// Before: codex login, then npm run build && node dist/cli.js install --agent claude,codex
// Run: npm run e2e:real:codex   (MARKSPOT_CDP: address of Chrome)

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { claudeCommand, realProbe } from "../../src/cli/claude-command.ts";
import { liveListeners } from "../../src/store/dispatch.ts";
import { loadConfig, openHostStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, openTab, startAnnotating } from "./extension.ts";
import { useFrench } from "./french.ts";
import { ownNotes } from "./own-notes.ts";
import { assertTyping, button, classes, click, flat, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
/** Waits longer than until(): a turn of the model takes a while. */
async function wait(check: () => Promise<boolean>, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end && !(await check()); ) await new Promise((r) => setTimeout(r, 500));
}

const projectDir = await mkdtemp(join(tmpdir(), "essai-codex-"));
const project = basename(projectDir);
const file = join(projectDir, "page.html");
const before = '<h1>Abonnement</h1>\n<button id="acheter">Acheter</button>\n<p>Acheter en ligne.</p>\n';
const after = before.replace(">Acheter<", ">Commander<");
await writeFile(file, before);
await mkdir(ARTIFACTS, { recursive: true });
const config = await loadConfig();
const store = await openHostStore(config);
const { url, server } = await serveFixtures();
const mine = await ownNotes(store, url);
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;

// The page never sees a permission request: codex exec cannot answer one. No quotes: codex.cmd refuses them.
// On Windows, workspace-write stays read-only until config.toml chooses a sandbox (#217): this run chooses the one without administrator rights.
const sandbox = ["--sandbox", "workspace-write", ...(process.platform === "win32" ? ["-c", "windows.sandbox=unelevated"] : [])];
const command = claudeCommand(
  ["exec", "--json", "--skip-git-repo-check", ...sandbox, "-c", "mcp_servers.markspot.default_tools_approval_mode=approve", "Listen for my Markspot annotations with the markspot_wait_for_annotations tool. If the wait ends without a note, call it again. Do what the notes ask, answer each one, then stop."],
  realProbe(),
  "codex",
);
assert.ok(command, "Codex CLI not found in PATH");
const session = spawn(command.file, command.args, { cwd: projectDir, stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: command.verbatim });
let screen = "";
session.on("error", (error) => (screen += error.message));
for (const stream of [session.stdout, session.stderr]) stream.on("data", (chunk: Buffer) => (screen += chunk.toString("utf8")));

let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;
try {
  log(`Codex session "${project}" started, waiting for its announcement`);
  const listed = async () => (await liveListeners(config.dataDir)).some((l) => l.name === project && l.agent === "codex");
  await wait(async () => session.exitCode !== null || (await listed()), 120);
  assert.ok(await listed(), `the session never announced itself.\n${screen.slice(-1500)}`);
  log("the session listens");

  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  page = await openTab(cdp, context, url);
  await startAnnotating(cdp, page);
  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await assertTyping(page, "the field takes the typing");
  await page.keyboard.type("Dans page.html, remplace le texte du bouton, Acheter, par Commander. Ne change rien d'autre. Pas besoin de navigateur pour vérifier.");
  await page.keyboard.press("Enter");
  await until(async () => (await mine.list()).length === 1);
  const [note] = await mine.list();
  assert.ok(note, "the note was not written");
  const id = note.annotation.id;
  const resolution = async () => (await store.get(id))?.resolution;
  const consumed = async () => new Set(await readdir(config.consumedDir!).catch(() => [] as string[]));

  // The session listens, the note is open, but not sent: it must not see it. The wait reads the folder every 2 s.
  await page.waitForTimeout(8000);
  assert.ok(!screen.includes(id), `Codex got the note before it was sent.\n${screen.slice(-1500)}`);
  assert.equal(await readFile(file, "utf8"), before);
  assert.equal(await resolution(), null);
  const consumedBefore = await consumed();

  // The menu, like a person: open, choose the session, "Send to the agent".
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  const options = async () => {
    const nodes = await flat(dom);
    const list = nodes.find((n) => classes(n).includes("menu-target-select"));
    return nodes.filter((n) => n.nodeName === "OPTION" && n.parentId === list?.nodeId).map(textOf);
  };
  const isOurs = (option: string) => option.startsWith(`${project} (`) && option.includes("Codex)");
  await until(async () => (await options()).some(isOurs));
  const shown = await options();
  assert.ok(shown.some(isOurs), `the Codex session is not in "Send to": ${shown.join(" | ")}`);
  const select = (await flat(dom)).find((n) => n.nodeName === "SELECT" && classes(n).includes("menu-target-select"))!;
  await dom.send("DOM.focus", { nodeId: select.nodeId });
  await page.keyboard.press("Home");
  for (let i = 0; i < shown.findIndex(isOurs); i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab"); // leave the list: the menu ignores the send while it has the focus
  await page.waitForTimeout(500);
  await click(page, dom, button("Envoyer à l'agent"), "Envoyer à l'agent");
  await page.screenshot({ path: join(ARTIFACTS, "real-codex-1-sent.png") });
  log("sent to Codex");

  await wait(async () => Boolean(await resolution()), 180);
  const done = await resolution();
  assert.ok(done?.reply, `the note was not resolved.\n${screen.slice(-2000)}`);
  assert.equal(await readFile(file, "utf8"), after, "the file has the change that the note asks for, and nothing else");
  assert.equal(done.author.id, "codex", "the reply is signed by Codex");
  // The dispatch that Codex received is the one of the click, and it is used up.
  const received = [...new Set([...screen.matchAll(/dispatch_id\\*":\s*\\*"([0-9A-Z]{26})/g)].map((m) => m[1]!))];
  assert.equal(received.length, 1, `one dispatch in the output of Codex: ${received.join(", ")}`);
  assert.ok(!consumedBefore.has(received[0]!) && (await consumed()).has(received[0]!), "the dispatch is marked as delivered");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(ARTIFACTS, "real-codex-2-resolved.png") });
  log(`note resolved by Codex: "${done.reply}"`);
  console.log("real codex test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  // codex.cmd runs under cmd.exe: stop the whole tree.
  if (process.platform === "win32" && session.exitCode === null) execFileSync("taskkill", ["/pid", String(session.pid), "/T", "/F"], { stdio: "ignore" });
  else session.kill();
  await mine.clear().catch((error: Error) => console.error(`warning: test note not cleared (${error.message}): clear ${url} by hand`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
