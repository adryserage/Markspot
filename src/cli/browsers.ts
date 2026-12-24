// Where each browser looks for the native host, per system. To add a Chromium-based
// browser (Edge, Vivaldi, Arc…), add an entry to BROWSERS: install, uninstall and
// doctor pick it up by themselves. Pure, tested in tests/unit/browsers.test.ts.

import { posix, win32 } from "node:path";
import type { Platform } from "../core/paths.ts";
import { HOST_NAME } from "../core/protocol.ts";

/**
 * dir: NativeMessagingHosts folder where the manifest goes; root tells whether the browser
 *       is installed (its profile folder exists).
 * registry: HKCU key whose default value is the path of the manifest (Windows).
 */
export type HostLocation =
  | { kind: "dir"; path: string; root: string }
  | { kind: "registry"; key: string };

interface Browser {
  label: string;
  locations(platform: Platform, home: string): HostLocation[];
}

const CHROME_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

function macDir(home: string, ...vendor: string[]): HostLocation {
  const root = posix.join(home, "Library", "Application Support", ...vendor);
  return { kind: "dir", path: posix.join(root, "NativeMessagingHosts"), root };
}

function linuxDir(home: string, ...vendor: string[]): HostLocation {
  const root = posix.join(home, ".config", ...vendor);
  return { kind: "dir", path: posix.join(root, "NativeMessagingHosts"), root };
}

export const BROWSERS = {
  chrome: {
    label: "Google Chrome",
    locations: (platform, home) => {
      switch (platform) {
        case "win32":
          return [{ kind: "registry", key: CHROME_KEY }];
        case "darwin":
          return [macDir(home, "Google", "Chrome")];
        case "linux":
          return [linuxDir(home, "google-chrome")];
      }
    },
  },
  brave: {
    label: "Brave",
    locations: (platform, home) => {
      switch (platform) {
        // Brave reads Chrome's key on Windows (Chromium code, not overridden in Brave).
        case "win32":
          return [{ kind: "registry", key: CHROME_KEY }];
        // Conflicting sources on macOS: write in both folders.
        case "darwin":
          return [macDir(home, "BraveSoftware", "Brave-Browser"), macDir(home, "Google", "Chrome")];
        case "linux":
          return [linuxDir(home, "BraveSoftware", "Brave-Browser")];
      }
    },
  },
} satisfies Record<string, Browser>;

export type BrowserId = keyof typeof BROWSERS;
export const BROWSER_IDS = Object.keys(BROWSERS) as BrowserId[];

export function isBrowserId(value: string): value is BrowserId {
  return value in BROWSERS;
}

/** Locations to write, without duplicates. customProfile: profile started with --user-data-dir. */
export function hostTargets(
  browsers: readonly BrowserId[],
  platform: Platform,
  home: string,
  customProfile?: string,
): HostLocation[] {
  const all: HostLocation[] = browsers.flatMap((id) => BROWSERS[id].locations(platform, home));
  if (customProfile) {
    const join = platform === "win32" ? win32.join : posix.join;
    all.push({ kind: "dir", path: join(customProfile, "NativeMessagingHosts"), root: customProfile });
  }
  const seen = new Set<string>();
  return all.filter((l) => {
    const key = l.kind === "dir" ? `dir:${l.path}` : `reg:${l.key}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
