// Opens a page in the default browser, for the one step of install that needs a click.
// Everything is pure except openPage; tested in tests/unit/open-page.test.ts.

import { spawn } from "node:child_process";
import type { Platform } from "../core/paths.ts";

/** The program that opens an address on each system, without a shell. Pure. */
export function openCommand(platform: Platform, url: string): { file: string; args: string[] } {
  if (platform === "win32") return { file: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { file: platform === "darwin" ? "open" : "xdg-open", args: [url] };
}

/**
 * Is there someone in front of a browser here? Pure.
 * A missing terminal does not count: Claude Code runs install without one.
 */
export function canOpen(platform: Platform, env: Record<string, string | undefined>): boolean {
  if (env.CI !== undefined) return false; // even empty
  return platform !== "linux" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

const MAX_WAIT_MS = 60_000;

/**
 * How long install waits for the extension, in ms: one minute, because Claude Code stops a command
 * after 2. The tests can shorten it, never extend it. Pure.
 */
export function waitTime(asked: string | undefined): number {
  const ms = asked ? Number(asked) : MAX_WAIT_MS;
  return ms >= 0 && ms < MAX_WAIT_MS ? ms : MAX_WAIT_MS;
}

/** false if the program is missing or fails within 3 s (on Windows: only if missing). It can also run for as long as the browser: do not wait for it. */
export function openPage(platform: Platform, url: string): Promise<boolean> {
  const { file, args } = openCommand(platform, url);
  return new Promise((resolve) => {
    // Detached: the browser stays open when install, or the agent that runs it, stops.
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => resolve(true), 3000);
    const finish = (opened: boolean) => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0 || platform === "win32")); // rundll32 documents no exit code
    child.unref();
  });
}
