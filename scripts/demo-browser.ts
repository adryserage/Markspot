// A headless Chromium, throwaway profile, with the extension loaded and the demo page open.
// Used for the store screenshots (store-screenshot.ts) and for filming the video (video/film.ts).
// Chromium: MARKSPOT_CHROMIUM, else Brave or Chrome.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../src/cli/cdp.ts";
import { loadConfig, openAgentStore, type AgentStore } from "../src/store/store.ts";

export type Lang = "en" | "fr";
export interface Box { x: number; y: number; width: number; height: number }

export interface Demo {
  browser: Browser;
  page: Page;
  /** CDP session of the page: boxes in the overlay's closed shadow root. */
  pageCdp: CDPSession;
  extensionId: string;
  url: string;
  /** Same effect as Alt+C. */
  toggleAnnotate(): Promise<void>;
  /** The notes written by this browser's local program (native mode only). */
  notes(): Promise<AgentStore>;
  /** Registers the local program; already done with native: true. */
  install(): void;
  /** The local program's throwaway environment, to run other markspot commands. */
  env: NodeJS.ProcessEnv;
  close(): Promise<void>;
}

export function findChromium(): string {
  const executable = [
    process.env.MARKSPOT_CHROMIUM,
    "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => p && existsSync(p));
  assert.ok(executable, "no Chromium found: set MARKSPOT_CHROMIUM");
  return executable;
}

/** The local program's running node processes, on Windows (once the browser is closed, they must exit). */
function hostProcesses(): number[] {
  if (process.platform !== "win32") return [];
  const query = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object CommandLine -match 'markspot.dist.cli.js.? host' | ForEach-Object ProcessId";
  const out = spawnSync("powershell", ["-NoProfile", "-Command", query], { encoding: "utf8" }).stdout ?? "";
  return out.split(/\s+/).filter(Boolean).map(Number);
}

/**
 * The window is width×height in CSS px; the images come out at width×scale by height×scale.
 * native: the full extension talks to the local program, with throwaway notes. On Windows,
 * it is the installed program, in a throwaway LOCALAPPDATA; elsewhere, the one in dist/, registered
 * in the browser's profile, with a throwaway home folder.
 */
export async function openDemo(options: {
  extensionDir: string;
  lang: Lang;
  width: number;
  height: number;
  scale: number;
  /** "later": the local program is there only after install(). */
  native?: boolean | "later";
  /** For the throwaway environment: prepares its home folder before the browser starts. */
  prepareHome?: (home: string) => Promise<void>;
}): Promise<Demo> {
  const extensionDir = resolve(options.extensionDir);
  assert.ok(existsSync(join(extensionDir, "manifest.json")), `no built extension in ${extensionDir}`);
  const pages = {
    "/": await readFile(join(import.meta.dirname, "store-demo.html")),
    "/fr": await readFile(join(import.meta.dirname, "store-demo.fr.html")),
  };
  const server = createServer((req, res) => {
    const body = pages[req.url as keyof typeof pages];
    if (body) res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/${options.lang === "fr" ? "fr" : ""}`;

  const profile = await mkdtemp(join(tmpdir(), "markspot-demo-"));
  // Without a French dictionary, the browser's spell checker would underline the whole comment in red.
  await mkdir(join(profile, "Default"));
  await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({ browser: { enable_spellchecking: false } }));
  const notesHome = options.native ? await mkdtemp(join(tmpdir(), "markspot-host-")) : null;
  const throwaway: Record<string, string> = !notesHome
    ? {}
    : process.platform === "win32"
      ? { LOCALAPPDATA: notesHome }
      : { HOME: notesHome, XDG_CONFIG_HOME: join(notesHome, ".config"), XDG_DATA_HOME: join(notesHome, "share") };
  // Reduced PATH and no CLAUDE_CONFIG_DIR: install does not find Claude Code and stops at the MCP
  // step, once the local program is registered. The person's configuration does not change.
  const { CLAUDE_CONFIG_DIR: _config, ...inherited } = process.env;
  const env: NodeJS.ProcessEnv = { ...inherited, ...throwaway, ...(process.platform === "win32" ? {} : { PATH: "/usr/bin:/bin" }) };
  const install = () => {
    if (!notesHome || process.platform === "win32") return;
    spawnSync(process.execPath, [resolve("dist/cli.js"), "install", "--browser", "chrome", "--chrome-profile", profile, "--no-shell", "--no-open"], {
      env: { ...env, PATH: `${join(notesHome, ".local", "bin")}:${env.PATH}` },
      stdio: "ignore",
    });
  };
  if (notesHome) await options.prepareHome?.(notesHome);
  if (options.native === true) install();
  const hostsBefore = new Set(hostProcesses());
  const child = spawn(findChromium(), [
    "--headless=new",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--enable-unsafe-extension-debugging",
    `--lang=${options.lang === "fr" ? "fr-CA" : "en-US"}`,
    "--no-first-run",
    "--hide-scrollbars",
    `--window-size=${options.width},${options.height}`,
    // The real scale, on top of the one emulated below: the comment field, an iframe in its own
    // process, does not follow the emulation and comes out at another size.
    `--force-device-scale-factor=${options.scale}`,
    "about:blank",
  ], { env });
  const close = async () => {
    child.kill();
    server.close();
    await new Promise((r) => setTimeout(r, 1000));
    const left = hostProcesses().filter((pid) => !hostsBefore.has(pid));
    for (const pid of left) {
      console.error(`warning: the local program (pid ${pid}) outlived the browser, stopping it`);
      process.kill(pid);
    }
    for (const dir of [profile, notesHome]) if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  };
  const notes = async () => {
    assert.ok(notesHome, "notes() needs openDemo({ native: true })");
    // loadConfig reads these variables when called: the throwaway folder while it is read, never the real one.
    const real = Object.keys(throwaway).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, throwaway);
    try {
      const config = await loadConfig();
      assert.ok(resolve(config.dataDir).startsWith(resolve(notesHome)), `notes folder outside the throwaway one: ${config.dataDir}`);
      return await openAgentStore(config);
    } finally {
      for (const [name, value] of real) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };

  try {
    let browser: Browser | undefined;
    let cdpUrl = "";
    for (let i = 0; i < 40 && !browser; i++) {
      // The free port that this browser took: with one chosen here, two runs could share a browser.
      const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n");
      cdpUrl = `http://127.0.0.1:${port}`;
      if (port) browser = await chromium.connectOverCDP(cdpUrl).catch(() => undefined);
      if (!browser) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(browser, "the browser did not open its debugging port");
    const cdp = await browser.newBrowserCDPSession();
    const { id: extensionId } = (await cdp.send("Extensions.loadUnpacked", { path: extensionDir })) as { id: string };

    // The interface language is read from chrome.storage.local, on the service worker side.
    const direct = await connectCdp(cdpUrl);
    try {
      let ready = null;
      for (let i = 0; i < 40 && !ready; i++) {
        ready = await evaluateInExtension(direct, extensionId, "globalThis.markspot?.status()").catch(() => null);
        if (!ready) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(ready, "the extension service worker did not start");
      await evaluateInExtension(direct, extensionId, `chrome.storage.local.set({ lang: ${JSON.stringify(options.lang)} })`);
    } finally {
      direct.close();
    }

    const context = browser.contexts()[0];
    assert.ok(context);
    const page = await context.newPage();
    const pageCdp = await context.newCDPSession(page);
    await pageCdp.send("Emulation.setDeviceMetricsOverride", {
      width: options.width,
      height: options.height,
      deviceScaleFactor: options.scale,
      mobile: false,
    });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    const [width, height, scale] = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    // At a non-integer scale, the window rounds to the screen pixel: 1 CSS px off.
    assert.ok(Math.abs(width! - options.width) <= 1 && Math.abs(height! - options.height) <= 1 && Math.abs(scale! - options.scale) < 1e-6, `the page did not take the asked size: ${width}x${height} at ${scale}`);

    const toggleAnnotate = async () => {
      const { targetInfos } = (await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] })) as {
        targetInfos: { targetId: string; url: string }[];
      };
      const tab = targetInfos.find((t) => t.url === page.url());
      assert.ok(tab, "no tab target for the demo page");
      await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
      await page.waitForFunction(() => document.querySelector("markspot-overlay") !== null);
      await page.waitForTimeout(400);
    };
    return { browser, page, pageCdp, extensionId, url, toggleAnnotate, notes, install, env, close: async () => (await browser.close(), await close()) };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Capture of the page (or of clip, in CSS px) in real pixels, scaling included. PNG without transparency. */
export async function capture(demo: Demo, clip?: Box): Promise<Buffer> {
  const { data } = (await demo.pageCdp.send("Page.captureScreenshot", {
    format: "png",
    ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
  })) as { data: string };
  return Buffer.from(data, "base64");
}

interface DomNode {
  nodeId: number;
  localName: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

/**
 * Box (CSS px) of the first overlay element whose name and class match, or whose text
 * equals text (or matches it), inside the within box if there is one. The overlay lives in a closed shadow root: only CDP (pierce) gets through it.
 */
export async function overlayBox(demo: Demo, match: { tag: string; cls?: string; text?: string | RegExp; within?: Box }): Promise<Box> {
  const { root } = (await demo.pageCdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: DomNode };
  const candidates: DomNode[] = [];
  const walk = (node: DomNode) => {
    if (node.localName === match.tag) {
      const attrs = node.attributes ?? [];
      const cls = attrs[attrs.indexOf("class") + 1] ?? "";
      if (!match.cls || (attrs.includes("class") && cls.split(/\s+/).includes(match.cls))) candidates.push(node);
    }
    for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) walk(child);
  };
  walk(root);
  for (const node of candidates) {
    if (match.text !== undefined) {
      const { object } = (await demo.pageCdp.send("DOM.resolveNode", { nodeId: node.nodeId })) as { object: { objectId: string } };
      const { result } = (await demo.pageCdp.send("Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration: "function () { return this.textContent.trim(); }",
        returnByValue: true,
      })) as { result: { value: string } };
      if (typeof match.text === "string" ? result.value !== match.text : !match.text.test(result.value)) continue;
    }
    const model = (await demo.pageCdp.send("DOM.getBoxModel", { nodeId: node.nodeId }).catch(() => null)) as {
      model: { border: number[] };
    } | null;
    if (!model) continue;
    const [x1, y1, x2, , , y3] = model.model.border as [number, number, number, number, number, number];
    const w = match.within;
    if (x2 <= x1 || (w && (x1 < w.x || y1 < w.y || x2 > w.x + w.width || y3 > w.y + w.height))) continue;
    return { x: x1, y: y1, width: x2 - x1, height: y3 - y1 };
  }
  throw new Error(`overlay element not found: ${JSON.stringify(match)}`);
}
