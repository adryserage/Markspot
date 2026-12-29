// Test in Chrome: a second home folder stands in for another computer. The link from
// `markspot link`, pasted into the "Setup" page, sends the notes there; that computer's
// session receives them, its reply comes back to the page. Link cut, then back to this computer.
// Run: npm run build && node tests/e2e/remote-link.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { LOCAL_SCOPE } from "../../src/core/model.ts";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, classes, click, flat, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const SETUP = `chrome-extension://${EXTENSION_ID}/dist/setup.html`;
const NAME = `ailleurs-${process.pid}`;

const site = await serveFixtures();
const away = await mkdtemp(join(tmpdir(), "markspot-away-"));
const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: undefined, HOME: away, USERPROFILE: away, LOCALAPPDATA: away, XDG_CONFIG_HOME: join(away, ".config"), XDG_DATA_HOME: join(away, "share"), MARKSPOT_BYPASS: "0" };
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const here = await openAgentStore(await loadConfig());
const children: ChildProcess[] = [];
const pages: Page[] = [];
let restoreLang: (() => Promise<void>) | undefined;

function markspot(...args: string[]): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, [resolve("dist/cli.js"), ...args], { cwd: away, env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let output = "";
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output };
}
async function link(port = "0"): Promise<{ child: ChildProcess; output: () => string; url: string }> {
  const started = markspot("link", "--port", port);
  await until(async () => /#[\w-]{43}/.test(started.output()));
  return { ...started, url: /http:\S+#[\w-]{43}/.exec(started.output())![0] };
}
/** Stands in for the ssh tunnel to the other computer: cut, it lets nothing through and the link stays good. */
const tunnel = { to: 0, cut: false, sockets: new Set<Socket>() };
const tunnelServer = createServer((from) => {
  if (tunnel.cut) return void from.destroy();
  const to = connect(tunnel.to, "127.0.0.1");
  for (const [socket, other] of [[from, to], [to, from]] as const) {
    tunnel.sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => (tunnel.sockets.delete(socket), other.destroy()));
    socket.pipe(other);
  }
});
async function open(url: string): Promise<Page> {
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  const page = await opened;
  pages.push(page);
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  return page;
}

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  // Without Claude Code, install stops at the MCP step: the dispatch key is already there.
  const installed = markspot("install", "--browser", "chrome", "--chrome-profile", join(away, "chrome"), "--no-shell", "--no-open");
  await new Promise((done) => installed.child.on("exit", done));

  const setup = await open(SETUP);
  await setup.locator("#remote-link").waitFor();
  const paste = async (text: string) => {
    await setup.locator("#remote-link").fill(text);
    await setup.locator("#remote-link").press("Enter");
  };
  await paste("http://192.168.1.4:8737/#nope");
  await setup.getByText("colle tout le lien").waitFor();

  const first = await link();
  await paste(first.url);
  await setup.getByText("Autre ordinateur relié").waitFor({ timeout: 20_000 });
  await setup.waitForFunction(() => (document.getElementById("remote-form") as HTMLFormElement).hidden);
  assert.equal(await setup.evaluate(() => document.activeElement?.id), "remote-stop", "the keyboard focus moves to the button that replaces the field");
  assert.ok(!(await setup.locator("body").innerText()).includes(first.url.split("#")[1]!), "the token is not shown");
  console.log("ok: the pasted link connects the other computer");

  const listening = markspot("listen", "--name", NAME, "--timeout", "120");
  await setup.locator('[data-step="session"].ok').waitFor({ timeout: 20_000 });

  const page = await open(site.url);
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const seen = async () => (await flat(dom)).map(textOf).join(" ");
  const annotate = async (selector: string, text: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    await page.mouse.click(box.x + 20, box.y + box.height / 2);
    const writing = async () => (await flat(dom)).some((n) => n.nodeName === "IFRAME" && classes(n).includes("comment-frame"));
    await until(writing);
    await assertTyping(page, "the field takes the typing");
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await until(async () => !(await writing()));
    assert.equal(await writing(), false, `the note "${text}" is saved`);
  };
  await annotate("#acheter", "Vu de loin");
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, dom, (n, text) => n.nodeName === "BUTTON" && text.startsWith("Envoyer à Claude"), "Envoyer à Claude");
  await until(async () => listening.output().includes("Vu de loin"));
  assert.match(listening.output(), /Vu de loin/, "the session of the other computer receives the note");
  assert.equal((await here.list({ urlPrefix: site.url })).length, 0, "nothing is written on this computer");
  console.log("ok: the note reaches the session of the other computer, and only it");

  // The server goes away then comes back: the old secret is no longer worth anything, the notes wait, nothing goes here.
  first.child.kill();
  await setup.bringToFront();
  await setup.getByText("Autre ordinateur pas relié").waitFor({ timeout: 20_000 });
  assert.equal(await setup.locator("#remote-link").isVisible(), true);
  await page.bringToFront();
  await annotate("h1", "Pendant la coupure");
  assert.equal((await here.list({ urlPrefix: site.url })).length, 0, "a cut link never falls back to this computer");
  const second = await link();
  await setup.bringToFront();
  await paste(first.url.replace(/:\d+/, `:${new URL(second.url).port}`));
  await setup.getByText("ce lien a déjà servi").waitFor();
  tunnel.to = Number(new URL(second.url).port);
  await new Promise<void>((done) => tunnelServer.listen(0, "127.0.0.1", done));
  await paste(second.url.replace(/:\d+/, `:${(tunnelServer.address() as AddressInfo).port}`));
  await setup.getByText("Autre ordinateur relié").waitFor({ timeout: 20_000 });
  await until(async () => !/en attente/i.test(await seen()));
  assert.match(await seen(), /Pendant la coupure/);
  console.log("ok: after a cut, the note waits, then a new link takes it");

  // A note removed over there while the tunnel is cut: no push says so, the page learns it once the connection is back.
  tunnel.cut = true;
  for (const socket of tunnel.sockets) socket.destroy();
  await until(async () => second.output().includes("disconnected"));
  const there = await openHostStore({ dataDir: join(away, "share", "markspot"), scope: LOCAL_SCOPE });
  const removed = (await there.list()).filter((t) => t.annotation.comment === "Pendant la coupure").map((t) => t.annotation.id);
  assert.deepEqual(await there.clearNotes(removed, { includeOpen: true }), removed);
  assert.equal(removed.length, 1);
  const cutAt = second.output().length;
  tunnel.cut = false;
  await until(async () => second.output().slice(cutAt).includes("browser connected"));
  await until(async () => !(await seen()).includes("Pendant la coupure"));
  assert.doesNotMatch(await seen(), /Pendant la coupure/, "a note removed during the cut leaves the page");
  assert.match(await seen(), /Vu de loin/, "the others stay");
  console.log("ok: the notes removed while the tunnel was cut leave the page");

  // Idle for more than 30 s: the service worker stays alive and the connection holds.
  await setup.close();
  await new Promise((r) => setTimeout(r, 40_000));
  assert.doesNotMatch(second.output().slice(cutAt), /disconnected/, "the connection holds while nothing happens");

  const back = await open(SETUP);
  await back.locator("#remote-stop").click();
  await back.locator("#remote-link").waitFor();
  assert.equal(await back.evaluate(() => document.activeElement?.id), "remote-link", "and back to the field");
  await until(async () => second.output().slice(cutAt).includes("disconnected"));
  assert.match(second.output().slice(cutAt), /disconnected/);
  // The menu closes with its last note, and keeps its lines hidden: the count tells.
  await until(async () => (await seen()).includes("Tout le site (0)"));
  assert.match(await seen(), /Tout le site \(0\)/, "the notes of the other computer leave the page");
  assert.doesNotMatch(await back.locator("#steps").innerText(), /Autre ordinateur/);
  console.log("remote link test passed");
} finally {
  for (const child of children) child.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  for (const page of pages) await page.close().catch(() => undefined);
  await here.clear({ state: "all", urlPrefix: site.url }).catch(() => undefined);
  await browser.close().catch(() => undefined);
  site.server.close();
  tunnelServer.close();
  await rm(away, { recursive: true, force: true });
}
