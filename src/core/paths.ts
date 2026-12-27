// Markspot's folders for each system. Pure: the platform, the environment and the home
// folder are passed as parameters, to test the three systems anywhere.

import { posix, win32 } from "node:path";

export type Platform = "linux" | "darwin" | "win32";

export interface Paths {
  /** Settings (config.json). */
  configDir: string;
  /** Notes and screenshots. Can be shared over the network: nothing that this computer runs goes there. */
  dataDir: string;
  /**
   * Key that signs the "Send to Claude" dispatches. Never in the notes folder, which can
   * be shared: on Windows and macOS, in a neighboring folder.
   */
  keyFile: string;
}

/** The dispatches already delivered by this computer, next to the key (outside the share). */
export const consumedDirOf = (keyFile: string) => keyFile.replace(/dispatch\.key$/, "dispatch-consumed");

/** The launchers that the browser, the shell and the sessions run: next to the key, outside the share. */
export const binDirOf = (keyFile: string) => keyFile.replace(/dispatch\.key$/, "bin");

/** The sites whose notes follow their ticket: next to the key, because the account that answers is the one of this computer. */
export const ticketSitesOf = (keyFile: string) => keyFile.replace(/dispatch\.key$/, "ticket-sites.json");

/** What install added to the agents, for uninstall: next to the key, never in a folder that others can write to. */
export const agentRecordOf = (keyFile: string) => keyFile.replace(/dispatch\.key$/, "agents.json");

export function pathsFor(platform: Platform, env: Record<string, string | undefined>, home: string): Paths {
  switch (platform) {
    case "win32": {
      const local = env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local");
      const dir = win32.join(local, "markspot");
      return { configDir: dir, dataDir: dir, keyFile: win32.join(local, "markspot-key", "dispatch.key") };
    }
    case "darwin": {
      const support = posix.join(home, "Library", "Application Support");
      const dir = posix.join(support, "markspot");
      return { configDir: dir, dataDir: dir, keyFile: posix.join(support, "markspot-key", "dispatch.key") };
    }
    case "linux": {
      const configDir = posix.join(env.XDG_CONFIG_HOME ?? posix.join(home, ".config"), "markspot");
      return {
        configDir,
        dataDir: posix.join(env.XDG_DATA_HOME ?? posix.join(home, ".local", "share"), "markspot"),
        keyFile: posix.join(configDir, "dispatch.key"),
      };
    }
  }
}

export function currentPlatform(): Platform {
  const platform = process.platform;
  if (platform === "win32" || platform === "darwin") return platform;
  return "linux";
}
