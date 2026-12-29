// Test on the dedicated Chrome (CDP 127.0.0.1:9223): two projects with the same name listen. "Send to"
// shows two choices, told apart by their parent folder, and the dispatch goes only to the chosen one. One
// acts without asking: the page says so, and refuses to send it a note that is not the person's. Then a Codex
// session listens too: each choice says its agent, the button says "agent", and only Codex receives the send.
// Run: npm run build && node tests/e2e/send-target.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { ulid } from "ulid";
import type { AnnotationId } from "../../src/core/model.ts";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const NAME = `app-${process.pid}`;

const site = await serveFixtures();
const root = await mkdtemp(join(tmpdir(), "markspot-target-"));
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const agent = await openAgentStore(await loadConfig());
const sessions: ChildProcess[] = [];
let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;

/** A session that listens in <client>/<NAME>, and what it received. */
async function session(client: string, bypass = false, codex = false): Promise<() => string> {
  const cwd = join(root, client, NAME);
  await mkdir(cwd, { recursive: true });
  const { CODEX_THREAD_ID: _mine, ...env } = process.env;
  const child = spawn(process.execPath, [resolve("dist/cli.js"), "listen", "--name", NAME, "--timeout", "90"], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...env, MARKSPOT_BYPASS: bypass ? "1" : "0", ...(codex ? { CODEX_THREAD_ID: "e2e" } : {}) },
  });
  sessions.push(child);
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return () => output;
}

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const [clientA, clientB] = [await session("client-a"), await session("client-b", true)];
  await until(async () => (await agent.listeners(site.url)).filter((l) => l.name === NAME).length === 2);

  const opened = context.waitForEvent("page", (p) => p.url().startsWith(site.url));
  await cdp.send("Target.createTarget", { url: site.url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await assertTyping(page, "the field takes the typing");
  await page.keyboard.type("Pour le client B");
  await page.keyboard.press("Enter");
  await until(async () => (await agent.list({ urlPrefix: site.url })).length === 1);
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");

  const options = async () => {
    const nodes = await flat(dom);
    const list = nodes.find((n) => classes(n).includes("menu-target-select"));
    return nodes.filter((n) => n.nodeName === "OPTION" && n.parentId === list?.nodeId).map(textOf);
  };
  const [a, b] = [`${NAME} (client-a)`, `${NAME} (client-b), agit sans demander`];
  await until(async () => (await options()).includes(b));
  const shown = await options();
  assert.ok(shown.includes(a) && shown.includes(b), `two choices, told apart by their parent folder: ${shown.join(" | ")}`);
  assert.ok(!shown.join().includes(root), "never the full path");

  // Without a choice, nothing is sent: the page asks which one.
  const send = () => click(page!, dom, (n, text) => n.nodeName === "BUTTON" && text.startsWith("Envoyer à Claude"), "Envoyer à Claude");
  await send();
  assert.ok((await flat(dom)).map(textOf).some((text) => text.startsWith("Plusieurs sessions écoutent")), "the page asks which one");
  assert.equal(clientA() + clientB(), "", "nothing is sent without a choice");

  const select = (await flat(dom)).find((n) => classes(n).includes("menu-target-select"))!;
  await dom.send("DOM.focus", { nodeId: select.nodeId });
  for (let i = 0; i < shown.indexOf(b); i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  const [mine] = await agent.list({ urlPrefix: site.url });
  const { seq: _seq, ...copy } = mine!.annotation;
  const theirs = { ...copy, id: ulid() as AnnotationId, author: { kind: "agent", id: "claude-desktop", name: "Claude Desktop" } as const, captures: {}, comment: "Suggestion" };
  await agent.create(theirs, {});
  await page.waitForTimeout(1500);
  await send();
  await until(async () => (await flat(dom)).map(textOf).some((text) => text.includes("cette session agit sans demander")));
  assert.equal(clientB(), "", "a note the person did not write is refused");
  // A note changed in the folder loses the author it claims.
  const file = join(dirname(agent.capturePath(theirs.id, "zone")), "annotation.json");
  await writeFile(file, (await readFile(file, "utf8")).replace('"kind": "agent"', '"kind": "user"'));
  await agent.resolve(theirs.id, "Retirée", { kind: "user", id: "local", name: "local" });
  await until(async () => (await flat(dom)).map(textOf).some((text) => text.includes("De source inconnue (note non signée)")));
  await send();
  await until(async () => clientB().includes("Pour le client B"));
  assert.match(clientB(), /Pour le client B/, "the chosen folder receives the note");
  await page.waitForTimeout(6000); // longer than the grace period: the other folder never takes it
  assert.equal(clientA(), "", "the project of the same name receives nothing");

  // A Codex session in the folder where Claude Code already listens.
  const codex = await session("client-a", false, true);
  await until(async () => (await agent.listeners(site.url)).some((l) => l.name === NAME && l.agent === "codex"));
  await click(page, dom, button("Rafraîchir"), "Rafraîchir");
  const [claudeA, codexA] = [`${NAME} (Claude Code)`, `${NAME} (Codex)`];
  await until(async () => (await options()).includes(codexA));
  const both = await options();
  assert.ok(both.includes(claudeA) && both.includes(codexA), `one choice per agent: ${both.join(" | ")}`);
  const claudeOnly = (await flat(dom)).filter((n) => n.nodeName === "BUTTON").map(textOf).filter((text) => text === "Envoyer à Claude");
  assert.deepEqual(claudeOnly, [], "the send buttons say agent");
  const list = (await flat(dom)).find((n) => classes(n).includes("menu-target-select"))!;
  await dom.send("DOM.focus", { nodeId: list.nodeId });
  await page.keyboard.press("Home");
  for (let i = 0; i < both.indexOf(codexA); i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  if (process.env.MARKSPOT_ARTIFACTS) await page.screenshot({ path: join(process.env.MARKSPOT_ARTIFACTS, "send-target-codex.png") });
  await click(page, dom, button("Envoyer à l'agent"), "Envoyer à l'agent");
  await until(async () => codex().includes("Pour le client B"));
  assert.match(codex(), /Pour le client B/, "Codex receives the note");
  await page.waitForTimeout(6000);
  assert.equal(clientA(), "", "Claude Code in the same folder receives nothing");

  // Codex answers, then stops listening. The person replies in the card: the send still waits for the chosen Codex
  // session, so the form names the agent, not Claude, and the thread goes to Codex when it is back.
  // The other note sits on the same element: its pin would take the click.
  assert.deepEqual(await (await openHostStore(await loadConfig())).clearNotes([theirs.id], { includeOpen: true }), [theirs.id]);
  assert.equal((await agent.resolve(mine!.annotation.id, "Marge corrigée", { kind: "agent", id: "codex", name: "Codex" })).kind, "resolved");
  sessions.at(-1)!.kill(); // the Codex session, if it has not left with its note
  const codexListens = async () => (await agent.listeners(site.url)).some((l) => l.name === NAME && l.agent === "codex");
  for (let i = 0; i < 6 && (await codexListens()); i++) await until(async () => !(await codexListens()));
  assert.equal(await codexListens(), false, "the chosen Codex session no longer listens");
  const label = (n: FlatNode) => n.attributes?.[n.attributes.indexOf("aria-label") + 1] ?? "";
  await until(async () => (await flat(dom)).some((n) => classes(n).includes("pin") && classes(n).includes("resolved") && label(n).includes("Pour le client B")));
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, dom, (n) => classes(n).includes("pin") && label(n).includes("Pour le client B"), "pin");
  await click(page, dom, button("Répondre"), "Répondre");
  await until(async () => (await flat(dom)).some((n) => n.nodeName === "BUTTON" && textOf(n).startsWith("Renvoyer")));
  const sendBack = (await flat(dom)).filter((n) => n.nodeName === "BUTTON").map(textOf).filter((text) => text.startsWith("Renvoyer"));
  assert.deepEqual(sendBack, ["Renvoyer à l'agent"], "the reply button does not say Claude when the chosen Codex session has stopped");
  assert.ok((await flat(dom)).some((n) => n.attributes?.some((value) => /^Réponse à l'agent sur la note \d+$/.test(value))), "nor does the field");
  if (process.env.MARKSPOT_ARTIFACTS) await page.screenshot({ path: join(process.env.MARKSPOT_ARTIFACTS, "send-target-codex-reply.png") });
  await assertTyping(page, "the reply field is ready");
  await page.keyboard.type("Encore trop large");
  await click(page, dom, button("Renvoyer à l'agent"), "Renvoyer à l'agent");
  await until(async () => (await agent.list({ urlPrefix: site.url }))[0]?.resolution === null);
  await page.waitForTimeout(3000);
  assert.equal(codex().includes("Encore trop large") || clientA() !== "", false, "nobody takes the reply while Codex is away");
  const codexAgain = await session("client-a", false, true);
  const toCodex = () => codex() + codexAgain();
  await until(async () => toCodex().includes("Encore trop large"));
  assert.match(toCodex(), /Marge corrigée[\s\S]*Encore trop large/, "Codex receives the thread");
  await page.waitForTimeout(6000);
  assert.equal(clientA(), "", "Claude Code in the same folder receives nothing of the reply");
  console.log("send target test passed");
} finally {
  for (const child of sessions) child.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await agent.clear({ state: "all", urlPrefix: site.url }).catch((error: Error) => console.error(`warning: clear ${site.url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  site.server.close();
  await rm(root, { recursive: true, force: true });
}
