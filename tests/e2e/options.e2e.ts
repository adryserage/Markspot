// The "Options" page, in its own Chrome, profile and notes folder: each choice reaches the notes folder,
// a session that listens follows "Permanent listening", and the page says when the local program is missing.
// Run: npm run build && node tests/e2e/options.e2e.ts [folder for the screenshots] [dist/cli.js of an older version]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readAlwaysListen, readDesktopSend, readWakeUp } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { ownChrome } from "./own-chrome.ts";

const shots = process.argv[2];
const OPTIONS = `chrome-extension://${EXTENSION_ID}/dist/options.html`;

async function withOptions(cli: string | null, check: (t: Awaited<ReturnType<typeof ownChrome>> & { page: import("playwright-core").Page }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "markspot-options-"));
  let own: Awaited<ReturnType<typeof ownChrome>> | undefined;
  try {
    own = await ownChrome(root, "extension", cli);
    const opened = own.browser.contexts()[0]!.waitForEvent("page", (p) => p.url().startsWith(OPTIONS));
    await own.cdp.send("Target.createTarget", { url: OPTIONS });
    const page = await opened;
    await page.setViewportSize({ width: 1000, height: 900 });
    await check({ ...own, page });
  } finally {
    await own?.browser.close().catch(() => undefined);
    own?.chrome.kill();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

// Chrome adds "Options" to the icon's menu for this page.
const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8")) as { options_ui?: { page: string } };
assert.equal(manifest.options_ui?.page, "dist/options.html");

await withOptions(resolve("dist/cli.js"), async ({ page, dataDir, dispatchKey, env }) => {
  const saved = page.locator("#saved");
  const permanent = page.getByLabel("Permanent listening");
  await permanent.waitFor();
  assert.equal(await permanent.isChecked(), false, "off by default");
  assert.equal(await page.getByLabel("Ask each time").isChecked(), true);

  // One second counts as an hour for this session.
  const fast = "data:text/javascript,const now=Date.now,start=now();Date.now=()=>start+(now()-start)*3600";
  await permanent.check();
  await page.getByText("Saved.").waitFor();
  assert.equal(await readAlwaysListen(dataDir, dispatchKey), true);
  const session = spawn(process.execPath, ["--import", fast, resolve("dist/cli.js"), "listen"], { env, stdio: "ignore" });
  const ended = new Promise<number | null>((done) => session.on("exit", done));
  await page.waitForTimeout(5000);
  assert.equal(session.exitCode, null, "the session still listens after hours");
  if (shots) await page.screenshot({ path: join(shots, "options-en.png") });
  await permanent.uncheck();
  assert.equal(await ended, 2, "unchecked: the session stops");
  console.log("ok: permanent listening, on then off, for a session that listens");

  const fromLoad = page.getByLabel("Listen from page load on localhost");
  assert.equal(await fromLoad.isChecked(), false, "off by default");
  await fromLoad.check();
  await page.reload();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[name="eventsFromLoad"]')?.checked);
  console.log("ok: from page load, off by default, kept after a reload");

  const widths = page.getByLabel("Widths in pixels");
  assert.equal(await widths.inputValue(), "375, 768, 1440", "by default");
  await widths.fill("1280;390 390");
  await widths.press("Enter");
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[name="screenWidths"]')?.value === "1280, 390");
  await page.reload();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[name="screenWidths"]')?.value === "1280, 390");
  await widths.fill("390, wide");
  await widths.press("Tab");
  await page.getByText("Not saved: give one to five whole numbers").waitFor();
  assert.equal(await widths.inputValue(), "390, wide", "left there to be corrected");
  assert.equal(await widths.getAttribute("aria-invalid"), "true");
  if (shots) await page.screenshot({ path: join(shots, "options-widths.png") });
  await page.reload();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[name="screenWidths"]')?.value === "1280, 390");
  console.log("ok: screen sizes, changed, kept after a reload, refused when they are not valid");

  await page.getByLabel("Always listen to Markspot").check();
  await page.getByLabel("Claude Desktop and Claude Code can send notes").check();
  for (let i = 0; i < 40 && !(await readDesktopSend(dataDir, dispatchKey)); i++) await page.waitForTimeout(100);
  assert.equal(await readWakeUp(dataDir, dispatchKey), "on");
  assert.equal(await readDesktopSend(dataDir, dispatchKey), true);
  console.log("ok: wake-up and Review");

  await page.getByLabel("Français").check();
  await page.getByRole("heading", { name: "Options de Markspot" }).waitFor();
  assert.equal(await saved.innerText(), "Enregistré.");
  await page.reload();
  await page.getByLabel("Écoute permanente").waitFor();
  assert.equal(await page.getByLabel("Français").isChecked(), true, "kept after a reload");
  assert.equal(await page.getByLabel("Toujours écouter Markspot").isChecked(), true, "kept after a reload");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll on a narrow window");
  if (shots) await page.screenshot({ path: join(shots, "options-fr-narrow.png"), fullPage: true });
  console.log("ok: language, reload, narrow window");
});

const older = process.argv[3]; // dist/cli.js of an older version, when given
if (older) {
  await withOptions(older, async ({ page }) => {
    await page.getByText("Update the local program").waitFor();
    assert.equal(await page.getByLabel("Permanent listening").isVisible(), false);
    assert.equal(await page.getByLabel("Ask each time").isChecked(), true);
    console.log("ok: with an older local program, the options it knows and a word about the update");
  });
}

await withOptions(null, async ({ page }) => {
  await page.getByRole("link", { name: "Open setup" }).waitFor();
  assert.equal(await page.getByLabel("Permanent listening").isVisible(), false);
  assert.equal(await page.getByLabel("Auto (browser language)").isChecked(), true, "the language works without the local program");
  const fromLoad = page.getByLabel("Listen from page load on localhost");
  assert.equal(await fromLoad.isChecked(), false);
  await fromLoad.check();
  await page.getByText("Saved.").waitFor();
  const registered = () => page.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).flatMap((script) => script.js));
  for (const [on, files] of [[true, ["dist/page-key.js", "dist/page-hook-load.js"]], [false, []]] as const) {
    await fromLoad.setChecked(on);
    for (let i = 0; i < 40 && (await registered()).length !== files.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(await registered(), files);
  }
  if (shots) await page.screenshot({ path: join(shots, "options-no-host.png") });
  console.log("ok: without the local program, only the language and the page errors");
});
