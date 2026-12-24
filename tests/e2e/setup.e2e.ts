// Essai sur le Chrome dédié (CDP 127.0.0.1:9223) : la page « Installation ». Chaque ligne suit une
// vraie vérification : une session qui se met à l'écoute, puis s'arrête, change la page toute seule.
// Avec MARKSPOT_TEST_PROFILE (le profil jetable du Chrome d'essai), l'essai retire et remet aussi
// l'extension : la page s'ouvre une fois à l'ajout, jamais à une mise à jour ; et si le programme
// local manque, il l'installe pendant que la page est ouverte.
// Lancer : npm run build && node tests/e2e/setup.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chromium, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { resolve } from "node:path";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const PROFILE = process.env.MARKSPOT_TEST_PROFILE;
const SETUP = `chrome-extension://${EXTENSION_ID}/dist/setup.html`;

const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;
let listener: ChildProcess | undefined;
let restoreLang: (() => Promise<void>) | undefined;

const setupTabs = async () => {
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { type: string; url: string }[] };
  return targetInfos.filter((t) => t.type === "page" && t.url === SETUP).length;
};
async function tabsBecome(count: number): Promise<number> {
  for (let i = 0; i < 40 && (await setupTabs()) !== count; i++) await new Promise((r) => setTimeout(r, 250));
  return setupTabs();
}
const step = (id: string) => page!.locator(`[data-step="${id}"]`);
const becomes = (id: string, state: string) => page!.locator(`[data-step="${id}"].${state}`).waitFor({ timeout: 20_000 });
async function run(args: string[]): Promise<void> {
  // install s'arrête à l'étape MCP quand Claude Code manque : le programme local est déjà déclaré.
  await new Promise((done) => spawn(process.execPath, ["dist/cli.js", ...args], { stdio: "ignore" }).on("exit", done));
}

try {
  if (PROFILE) {
    await cdp.send("Extensions.uninstall" as never, { id: EXTENSION_ID } as never).catch(() => undefined);
    await cdp.send("Extensions.loadUnpacked" as never, { path: resolve("extension") } as never);
    assert.equal(await tabsBecome(1), 1, "the page opens when the extension is added");
    await loadExtension(cdp, CDP_URL); // ferme la page ouverte, après un second chargement
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await setupTabs(), 0, "the page does not open again on an update");
    console.log("ok: opens once, when the extension is added");
  } else await loadExtension(cdp, CDP_URL);

  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  const requests: string[] = [];
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(SETUP));
  await cdp.send("Target.createTarget", { url: SETUP, ...WINDOW });
  page = await opened;
  page.on("request", (r) => requests.push(r.url()));
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await step("shortcut").waitFor();
  assert.equal(await page.locator("h1").innerText(), "Installer Markspot");
  await becomes("extension", "ok");

  if ((await step("host").getAttribute("class"))!.includes("missing")) {
    assert.match(await step("host").innerText(), /npm install -g markspot/);
    for (const id of ["version", "notes", "claude", "session"]) await becomes(id, "wait");
    console.log("ok: without the local program, its step gives the command and the next ones wait");
    if (PROFILE) {
      await run(["install", "--browser", "chrome", "--chrome-profile", PROFILE, "--no-shell"]);
      await becomes("host", "ok");
      console.log("ok: the page turns green by itself after the install");
    }
  }
  if ((await step("host").getAttribute("class"))!.includes("ok")) {
    for (const id of ["version", "notes"]) await becomes(id, "ok");
    await page.waitForFunction(() => /\b(ok|missing)\b/.test(document.querySelector('[data-step="claude"]')!.className), null, { timeout: 60_000 });
    const sessionBefore = await step("session").getAttribute("class");
    if (sessionBefore!.includes("missing")) {
      listener = spawn(process.execPath, ["dist/cli.js", "listen", "--name", `essai-setup-${process.pid}`, "--url", "http://localhost:1/", "--timeout", "60"], { stdio: "ignore" });
      await becomes("session", "ok");
      listener.kill("SIGINT");
      await becomes("session", "missing");
      console.log("ok: a session that starts to listen, then stops, shows by itself");
    }
  }

  // Clavier : le bouton de copie s'atteint, garde le focus pendant les relectures, et copie.
  await page.locator(".command button").first().focus();
  await page.waitForTimeout(4500);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "the focus stays while the page reads the states again");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Copié");

  // Le raccourci : l'événement que Chrome envoie quand on appuie sur Alt+C sur cette page.
  const direct = await connectCdp(CDP_URL);
  try {
    if ((await evaluateInExtension(direct, EXTENSION_ID, `chrome.commands.getAll().then((all) => Boolean(all.find((c) => c.name === "toggle-annotate")?.shortcut))`)) === true) {
      await evaluateInExtension(direct, EXTENSION_ID, `chrome.tabs.query({ url: ${JSON.stringify(SETUP)} }).then((tabs) => void chrome.commands.onCommand.dispatch("toggle-annotate", { ...tabs[0], url: ${JSON.stringify(SETUP)} }))`);
      await becomes("shortcut", "ok");
      console.log("ok: the shortcut is confirmed on the page");
    } else console.log("skipped: this browser gave Markspot no shortcut");
  } finally {
    direct.close();
  }
  assert.deepEqual(requests.filter((u) => !u.startsWith("chrome-extension://")), [], "no network request");
  console.log("setup page test passed");
} finally {
  listener?.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
}
