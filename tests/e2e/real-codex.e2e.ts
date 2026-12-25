// Real test of the whole chain with Codex, by hand (not in CI, costs a few Codex turns): a real `codex exec`
// session listens, the dedicated Chrome, a note, choosing the session, "Send to the agent", then Codex resolves
// the note. Codex keeps your account and your config.toml; only this run approves the Markspot tools.
// Before: codex login, then npm run build && node dist/cli.js install --agent claude,codex
// Run: npm run e2e:real:codex   (MARKSPOT_CDP: address of Chrome)

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { claudeCommand, realProbe } from "../../src/cli/claude-command.ts";
import { liveListeners } from "../../src/store/dispatch.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { button, classes, click, flat, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
/** Waits longer than until(): a turn of the model takes a while. */
async function wait(check: () => Promise<boolean>, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end && !(await check()); ) await new Promise((r) => setTimeout(r, 500));
}

const projectDir = await mkdtemp(join(tmpdir(), "essai-codex-"));
const project = basename(projectDir);
await writeFile(join(projectDir, "README.md"), "Projet d'essai de Markspot.\n");
await mkdir(ARTIFACTS, { recursive: true });
const config = await loadConfig();
const agent = await openAgentStore(config);
const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;

// The page never sees a permission request: codex exec cannot answer one. No quotes: codex.cmd refuses them.
const command = claudeCommand(
  ["exec", "--skip-git-repo-check", "-c", "mcp_servers.markspot.default_tools_approval_mode=approve", "Listen for my Markspot annotations with the markspot_wait_for_annotations tool. If the wait ends without a note, call it again. Do what the notes ask, answer each one, then stop."],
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
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await page.waitForTimeout(800);
  await page.keyboard.type("Essai de bout en bout : ne change aucun fichier, résous seulement cette note avec la réponse OK.");
  await page.keyboard.press("Enter");
  await until(async () => (await agent.list({ urlPrefix: url })).length === 1);
  const [mine] = await agent.list({ urlPrefix: url });
  assert.ok(mine, "the note was not written");

  // The menu, like a person: open, choose the session, "Send to the agent".
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  const options = async () => (await flat(dom)).filter((n) => n.nodeName === "OPTION").map(textOf);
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

  const resolution = async () => (await agent.get(mine.annotation.id))?.resolution;
  await wait(async () => Boolean(await resolution()), 180);
  const done = await resolution();
  assert.ok(done?.reply, `the note was not resolved.\n${screen.slice(-2000)}`);
  assert.equal(done.author.id, "codex", "the reply is signed by Codex");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(ARTIFACTS, "real-codex-2-resolved.png") });
  log(`note resolved by Codex: "${done.reply}"`);
  console.log("real codex test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  // codex.cmd runs under cmd.exe: stop the whole tree.
  if (process.platform === "win32" && session.exitCode === null) execFileSync("taskkill", ["/pid", String(session.pid), "/T", "/F"], { stdio: "ignore" });
  else session.kill();
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: test note not cleared (${error.message}): clear ${url} by hand`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
