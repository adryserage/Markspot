// The launcher the browser runs to start the host. It holds the absolute paths of node
// and cli.js: a browser started from the menu does not always have the shell's PATH.
// Pure, tested in tests/unit/browsers.test.ts.

import type { Platform } from "../core/paths.ts";

export interface Launcher {
  fileName: string;
  content: string;
  mode: number;
}

/**
 * The node to write in the launchers. Node installed by mise lives in …/mise/installs/node/<x.y.z>/,
 * and mise maintains one folder per major version (…/node/26): this path follows the updates of
 * the major version without depending on the current folder, unlike mise's shim, which would
 * take the Node asked for by the project where `markspot listen` runs. Pure: exists is passed in.
 */
export function stableNodePath(execPath: string, exists: (path: string) => boolean): string {
  const match = /^(.*[\\/]mise[\\/]installs[\\/]node[\\/])(\d+)\.\d+\.\d+([\\/].+)$/.exec(execPath);
  if (!match) return execPath;
  const [, installs, major, rest] = match;
  const majorPath = `${installs}${major}${rest}`;
  return exists(majorPath) ? majorPath : execPath;
}

/** Single quotes for sh: only the apostrophe needs special handling. */
export const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * kind "host": started by the browser (markspot-host); "cli": the markspot command
 * itself, which Claude Code runs to listen (markspot listen).
 */
export function launcherFor(platform: Platform, nodePath: string, cliPath: string, kind: "host" | "cli" = "host"): Launcher {
  const base = kind === "host" ? "markspot-host" : "markspot";
  const sub = kind === "host" ? " host" : "";
  if (platform === "win32") {
    // cmd.exe: double quotes, % doubled so that it is not read as a variable. CRLF line endings.
    const quote = (v: string) => `"${v.replaceAll("%", "%%")}"`;
    return {
      fileName: `${base}.bat`,
      content: ["@echo off", `${quote(nodePath)} ${quote(cliPath)}${sub} %*`, ""].join("\r\n"),
      mode: 0o700,
    };
  }
  return {
    fileName: base,
    content: `#!/bin/sh\nexec ${shQuote(nodePath)} ${shQuote(cliPath)}${sub} "$@"\n`,
    mode: 0o700,
  };
}
