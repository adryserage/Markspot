// Real test of the whole chain, by hand (not in CI, costs a few Claude turns): a real
// Claude Code session started by `markspot launch`, the dedicated Chrome, a note, "Refresh",
// choosing the session, "Send to Claude", then the session wakes up and the note gets resolved.
// Then a note that starts with "?": the session may edit files, answers, and changes none.
// Run: npm run build && node tests/e2e/real-session.e2e.ts

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { liveListeners } from "../../src/store/dispatch.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, classes, flat, textOf, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const PROJECT = `essai-reel-${Date.now().toString(36)}`;
const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");
const LAUNCHER = join(process.env.HOME ?? "", ".config/markspot/bin/markspot");
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function centerOf(cdp: CDPSession, node: FlatNode | undefined) {
  assert.ok(node, "node not found in the overlay");
  const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: node.nodeId })) as { model: { content: number[] } };
  const [x1, y1, x2, , , y3] = model.content as [number, number, number, number, number, number];
  return { x: (x1 + x2) / 2, y: (y1 + y3) / 2 };
}

// 1. A real Claude Code session, started as by the shell's `claude` function. The Markspot
//    tools are allowed in advance: the session does not stop on a permission request. So are Edit and
//    Write: only the note's "?" keeps the session from changing the page's source, a small git repository.
const projectDir = join(tmpdir(), PROJECT);
await mkdir(projectDir, { recursive: true });
await writeFile(join(projectDir, "README.md"), "Projet d'essai de Markspot.\n");
await copyFile(join(import.meta.dirname, "../fixtures/page.html"), join(projectDir, "page.html"));
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=markspot", "-c", "user.email=markspot@example.invalid", ...args], { cwd: projectDir, encoding: "utf8" }).trim();
git("init", "--quiet");
git("add", "--all");
git("commit", "--quiet", "--message", "page");
const commit = git("rev-parse", "HEAD");
const stopFile = join(projectDir, ".stop");
const driver = `
import os, pty, select, sys, time, re
pid, fd = pty.fork()
if pid == 0:
    os.chdir(sys.argv[1])
    os.execv(sys.argv[2], ["markspot", "launch", "--model", "haiku", "--allowedTools",
        "mcp__markspot__markspot_list_annotations mcp__markspot__markspot_get_annotation mcp__markspot__markspot_resolve_annotation Read Grep Glob Edit Write"])
buf = b""; answered = 0; last = 0
ansi = re.compile(rb"\\x1b\\[[0-9;?]*[a-zA-Z]|\\x1b\\][^\\x07]*\\x07")
end = time.time() + 600
while time.time() < end and not os.path.exists(sys.argv[3]):
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        buf += chunk; sys.stdout.buffer.write(ansi.sub(b"", chunk)); sys.stdout.flush()
    tail = ansi.sub(b"", buf).decode("utf8", "ignore").replace(" ", "")[-400:]
    if answered < 6 and re.search(r"(\\[O/n\\]|\\[Y/n\\]|trust|Trust|Entertoconfirm|Yes,I)", tail) and time.time() - last > 3:
        os.write(fd, b"\\r"); answered += 1; last = time.time()
os.write(fd, b"\\x03"); time.sleep(0.5); os.write(fd, b"\\x03"); time.sleep(1)
try: os.killpg(pid, 9)
except Exception:
    try: os.kill(pid, 9)
    except Exception: pass
`;
const session = spawn("python3", ["-c", driver, projectDir, LAUNCHER, stopFile], { stdio: ["ignore", "pipe", "inherit"] });
let screen = "";
session.stdout.on("data", (c: Buffer) => (screen += c.toString("utf8")));
const flatScreen = () => screen.replace(/\s/g, "");

const config = await loadConfig();
const agent = await openAgentStore(config);
const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;
try {
  log(`session "${PROJECT}" started, waiting for its announcement`);
  let listed = false;
  for (let i = 0; i < 180 && !listed; i++) {
    listed = (await liveListeners(config.dataDir)).some((l) => l.name === PROJECT);
    if (!listed) await sleep(500);
  }
  assert.ok(listed, `the session never announced itself.\n${screen.slice(-1500)}`);
  log("the session listens (heartbeat seen)");

  // 2. The dedicated Chrome: up-to-date extension, test page, one note.
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const box = (await page.locator("#acheter").boundingBox())!;
  const write = async (dx: number, comment: string) => {
    await page!.mouse.move(box.x + dx, box.y + box.height / 2);
    await page!.mouse.down();
    await page!.mouse.up();
    await assertTyping(page!, "the field takes the typing");
    await page!.keyboard.type(comment);
    await page!.keyboard.press("Enter");
    await page!.waitForTimeout(1500);
    const mine = (await agent.list({ urlPrefix: url, state: "open" })).find((t) => t.annotation.comment === comment);
    assert.ok(mine, "the note was not written");
    log(`note ${mine.annotation.seq} written`);
    return mine.annotation.id;
  };
  const replyTo = async (noteId: Awaited<ReturnType<typeof write>>) => {
    let reply = "";
    for (let i = 0; i < 360 && !reply; i++) {
      reply = (await agent.get(noteId))?.resolution?.reply ?? "";
      if (!reply) await sleep(500);
    }
    assert.ok(reply, `the note was not resolved.\n${screen.slice(-2000)}`);
    log(`note resolved by Claude: "${reply}"`);
  };
  const noteId = await write(20, "Essai de bout en bout : ne change aucun fichier, résous seulement cette note avec la réponse OK.");

  // 3. The menu, like a person: open, "Refresh", choose the session, "Send to Claude".
  const pageCdp = await context.newCDPSession(page);
  await pageCdp.send("DOM.enable");
  const clickNode = async (pick: (n: FlatNode) => boolean, what: string) => {
    const where = await centerOf(pageCdp, (await flat(pageCdp)).find(pick)).catch(() => null);
    assert.ok(where, `${what} not found`);
    await page!.mouse.click(where.x, where.y);
    await page!.waitForTimeout(800);
  };
  await clickNode((n) => n.nodeName === "BUTTON" && classes(n).includes("menu-toggle"), "menu toggle");
  await clickNode((n) => n.nodeName === "BUTTON" && textOf(n) === "Rafraîchir", "Rafraîchir");
  const nodes = await flat(pageCdp);
  const select = nodes.find((n) => n.nodeName === "SELECT" && classes(n).includes("menu-target-select"));
  assert.ok(select, "picker not found");
  const options = nodes.filter((n) => n.nodeName === "OPTION" && n.parentId === select.nodeId).map(textOf);
  log(`"Send to" offers: ${options.join(" | ")}`);
  const index = options.findIndex((o) => o.startsWith(PROJECT));
  assert.ok(index > 0, "the listening session is not in the picker");
  // Choose with the keyboard, without opening the list: trusted events, like a person.
  await pageCdp.send("DOM.focus", { nodeId: select.nodeId });
  const current = options.findIndex((_, i) => i === 0);
  for (let i = current; i < index; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab"); // leave the list: the menu ignores the send while it has the focus
  await page.waitForTimeout(500);
  const send = () => clickNode((n) => n.nodeName === "BUTTON" && textOf(n) === "Envoyer à Claude" && classes(n).includes("primary"), "Envoyer à Claude");
  await send();
  await mkdir(ARTIFACTS, { recursive: true });
  await page.screenshot({ path: join(ARTIFACTS, "real-1-sent.png") });
  log("\"Send to Claude\" clicked");

  // 4. The session wakes up and resolves the note.
  let woke = false;
  for (let i = 0; i < 120 && !woke; i++) {
    woke = /Markspot:\d+notes?sentwith/.test(flatScreen());
    if (!woke) await sleep(500);
  }
  assert.ok(woke, `the session did not wake up.\n${screen.slice(-2000)}`);
  log("the session woke up with the note");
  await replyTo(noteId);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(ARTIFACTS, "real-2-resolved.png") });

  // 5. A question about the page: an answer, and the repository as it was.
  const question = await write(150, "? pourquoi ce bouton fait-il 340 px de large, et comment le ramener à la largeur de sa carte ?");
  await send();
  await replyTo(question);
  await sleep(5000); // a session that edits after its answer is caught too
  assert.equal(git("status", "--porcelain"), "", "a question must not change any file");
  assert.equal(git("rev-parse", "HEAD"), commit, "nor commit anything");
  log("the question was answered without changing any file");
  console.log("real session test passed");
} finally {
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await writeFile(stopFile, "");
  await sleep(3000);
  session.kill("SIGKILL");
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: test note not cleared (${error.message}): clear ${url} by hand`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(projectDir, { recursive: true, force: true });
  const left = (await liveListeners(config.dataDir)).filter((l) => l.name === PROJECT);
  if (left.length > 0) console.error(`warning: ${left.length} heartbeat(s) of the test session left (they expire in 30 s)`);
}
