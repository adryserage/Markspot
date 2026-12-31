// A fake computer in root: its own Chrome with the extension, its own key, notes folder and local program.
// Nothing touches the real notes or the shared test Chrome.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { launcherFor } from "../../src/cli/launcher.ts";
import { LOCAL_SCOPE } from "../../src/core/model.ts";
import { currentPlatform, pathsFor, ticketsDirOf } from "../../src/core/paths.ts";
import { HOST_NAME } from "../../src/core/protocol.ts";
import { openAgentStore } from "../../src/store/store.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension } from "./extension.ts";
import { until } from "./ui.ts";

/** Only this computer answers: a tab that the extension opens loads before Playwright can route it, and would reach the real site (#188). */
const NO_INTERNET = "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.localhost";

/** cli: the local program that Chrome starts; null: none is installed. flags: more arguments for Chrome. */
export async function ownChrome(root: string, extension: string, cli: string | null = resolve("dist/cli.js"), flags: string[] = []) {
  const profile = join(root, "chrome");
  // Programs that a test replaces (gh) go in bin: this Chrome and its local program find them first, nothing else does.
  const fakeBin = join(root, "bin");
  const env = { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH}`, MARKSPOT_FAKE_BIN: fakeBin, HOME: root, LOCALAPPDATA: join(root, "local"), XDG_CONFIG_HOME: join(root, ".config"), XDG_DATA_HOME: join(root, "share"), MARKSPOT_BYPASS: "0" };
  const paths = pathsFor(currentPlatform(), env, root);
  const dispatchKey = randomBytes(32);
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));
  await mkdir(join(profile, "NativeMessagingHosts"), { recursive: true });
  if (cli) {
    const launcher = launcherFor(currentPlatform(), process.execPath, cli);
    const launcherPath = join(root, launcher.fileName);
    await writeFile(launcherPath, launcher.content, { mode: launcher.mode });
    await writeFile(
      join(profile, "NativeMessagingHosts", `${HOST_NAME}.json`),
      JSON.stringify({ name: HOST_NAME, description: "Markspot native host", path: launcherPath, type: "stdio", allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }),
    );
  }
  // As loadConfig does: an answer is written for the ticket that this computer follows.
  const agent = await openAgentStore({ dataDir: paths.dataDir, scope: LOCAL_SCOPE, dispatchKey, ticketsDir: ticketsDirOf(paths.keyFile) });
  const chrome = spawn(
    process.env.MARKSPOT_CHROME ?? "google-chrome",
    ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--lang=en-US", `--host-resolver-rules=${NO_INTERNET}`, ...flags, "about:blank"],
    { env: { ...env, LANGUAGE: "en" }, stdio: "ignore" },
  );
  try {
    let port = "";
    await until(async () => Boolean((port = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]!)));
    assert.ok(port, "Chrome did not start (set MARKSPOT_CHROME to its path)");
    const cdpUrl = `http://127.0.0.1:${port}`;
    const browser = await chromium.connectOverCDP(cdpUrl);
    const cdp = await browser.newBrowserCDPSession();
    await loadExtension(cdp, cdpUrl, extension);
    return { chrome, browser, cdp, cdpUrl, env, agent, dataDir: paths.dataDir, dispatchKey };
  } catch (error) {
    chrome.kill();
    throw error;
  }
}
