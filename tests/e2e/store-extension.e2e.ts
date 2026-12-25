// The extension the Chrome Web Store serves today, with the local program of this folder. The two never
// go out together: Google reviews the extension after npm already serves the program. A note must arrive
// signed, reach a listening session, and Claude's reply must show on the page.
// Runs in its own Chrome, profile and notes folder. `npm publish` stops when it fails.
// Run: npm run build && node tests/e2e/store-extension.e2e.ts [version already on npm, instead of the store's]

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { startAnnotating, WINDOW } from "./extension.ts";
import { ownChrome } from "./own-chrome.ts";
import { classes, click, flat, textOf, until } from "./ui.ts";

const root = await mkdtemp(join(tmpdir(), "markspot-store-"));
const processes: ChildProcess[] = [];
let close: (() => Promise<unknown>) | undefined;
const site = await serveFixtures();

/** Unpacks the extension in root and returns its folder. */
async function fetchExtension(npmVersion: string | undefined): Promise<string> {
  if (npmVersion) {
    execFileSync("npm", ["pack", `markspot@${npmVersion}`, "--silent", "--pack-destination", root]);
    execFileSync("tar", ["-xzf", join(root, `markspot-${npmVersion}.tgz`), "-C", root]);
    return join(root, "package", "extension");
  }
  const query = new URLSearchParams({ response: "redirect", prodversion: "9999", acceptformat: "crx3", x: `id=${EXTENSION_ID}&uc` });
  const answer = await fetch(`https://clients2.google.com/service/update2/crx?${query}`, { signal: AbortSignal.timeout(30_000) });
  const crx = Buffer.from(await answer.arrayBuffer());
  assert.equal(crx.toString("latin1", 0, 4), "Cr24", `the store did not send the extension (HTTP ${answer.status})`);
  // A CRX is a ZIP after a header: magic, format, header length, header.
  await writeFile(join(root, "store.zip"), crx.subarray(12 + crx.readUInt32LE(8)));
  const dir = join(root, "extension");
  execFileSync("unzip", ["-q", join(root, "store.zip"), "-d", dir]);
  // Loaded from a folder, the extension needs our key to keep the store's ID. Chrome refuses _metadata there.
  await rm(join(dir, "_metadata"), { recursive: true, force: true });
  const file = join(dir, "manifest.json");
  const { key } = JSON.parse(await readFile("extension/manifest.json", "utf8")) as { key: string };
  await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), key }));
  return dir;
}

try {
  const extension = await fetchExtension(process.argv[2]);
  const { version } = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8")) as { version: string };

  const { browser, cdp, env, agent, chrome } = await ownChrome(root, extension);
  processes.push(chrome);
  close = () => browser.close();

  const session = spawn(process.execPath, [resolve("dist/cli.js"), "listen", "--name", "shop", "--timeout", "60"], { env, stdio: ["ignore", "pipe", "inherit"] });
  processes.push(session);
  let received = "";
  session.stdout.on("data", (chunk: Buffer) => (received += chunk.toString()));
  await until(async () => (await agent.listeners(site.url)).length === 1);

  const opened = browser.contexts()[0]!.waitForEvent("page", (p) => p.url().startsWith(site.url));
  await cdp.send("Target.createTarget", { url: site.url, ...WINDOW });
  const page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom = await browser.contexts()[0]!.newCDPSession(page);
  await dom.send("DOM.enable");
  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await page.waitForTimeout(800);
  await page.keyboard.type("The button is too small");
  await page.keyboard.press("Enter");
  await until(async () => (await agent.list()).length === 1);
  const [note] = await agent.list();
  assert.ok(note, `extension ${version}: the local program did not receive the note`);
  assert.equal(note.annotation.comment, "The button is too small");
  assert.equal(note.verified, true, `extension ${version}: the note is not signed`);

  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, dom, (n, text) => n.nodeName === "BUTTON" && text.startsWith("Send to Claude"), "Send to Claude");
  await until(async () => received.includes("The button is too small"));
  assert.match(received, /The button is too small/, `extension ${version}: the session did not receive the note`);

  await agent.resolve(note.annotation.id, "The button is bigger now", { kind: "agent", id: "claude-code", name: "Claude Code" });
  await page.waitForTimeout(1500);
  await page.mouse.click(box.x, box.y); // the pin opens the note's card
  const replied = async () => (await flat(dom)).some((n) => textOf(n).includes("The button is bigger now"));
  await until(replied);
  assert.ok(await replied(), `extension ${version}: the reply does not show on the page`);
  console.log(`extension ${version} works with this local program`);
} finally {
  await close?.().catch(() => undefined);
  for (const child of processes) child.kill();
  site.server.close();
  // Chrome still writes in its profile for a moment after the signal.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
