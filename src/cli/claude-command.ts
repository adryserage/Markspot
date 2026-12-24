// How to start the Claude Code CLI without a shell, on each system.
// On Windows, `shell: true` joins the arguments without escaping (DEP0190): a path with
// a space is cut in two. So we look ourselves for claude.exe (native install) or
// claude.cmd (npm install) on the PATH, never in the current folder.
// Everything is pure except realProbe and parentCommand; tested in tests/unit/claude-command.test.ts.

import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { currentPlatform, type Platform } from "../core/paths.ts";

export interface Probe {
  platform: Platform;
  env: { PATH?: string | undefined; PATHEXT?: string | undefined; USERPROFILE?: string | undefined; ComSpec?: string | undefined };
  isFile(path: string): boolean;
}

export interface Command {
  file: string;
  args: string[];
  /** To pass to spawn as windowsVerbatimArguments: the cmd.exe line is already written. */
  verbatim: boolean;
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** The first claude.<ext> on the PATH, then the location of the native install; null if there is none. */
export function findClaude(probe: Probe): string | null {
  const exts = (probe.env.PATHEXT || DEFAULT_PATHEXT).split(";").map((e) => e.trim()).filter(Boolean);
  for (const raw of (probe.env.PATH ?? "").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !win32.isAbsolute(dir)) continue; // never the current folder or a relative path
    for (const ext of exts) {
      const file = win32.join(dir, `claude${ext.toLowerCase()}`);
      if (probe.isFile(file)) return file;
    }
  }
  if (probe.env.USERPROFILE) {
    const native = win32.join(probe.env.USERPROFILE, ".local", "bin", "claude.exe");
    if (probe.isFile(native)) return native;
  }
  return null;
}

/**
 * An argument in quotes for cmd.exe. The characters that cmd or the .cmd script
 * reinterprets even inside quotes (" % ! line endings) are refused rather than escaped.
 */
export function cmdQuote(arg: string): string {
  if (/["%!\r\n]/.test(arg)) {
    throw new Error(`argument not supported by a claude.cmd install (contains " % ! or a line break): ${arg}`);
  }
  // A trailing backslash would escape the closing quote: double it.
  return `"${arg.replace(/(\\+)$/, "$1$1")}"`;
}

/** The command to run, or null if Claude Code is not installed. */
export function claudeCommand(args: string[], probe: Probe): Command | null {
  if (probe.platform !== "win32") return { file: "claude", args, verbatim: false };
  const file = findClaude(probe);
  if (!file) return null;
  if (/\.(cmd|bat)$/i.test(file)) {
    const line = [file, ...args].map(cmdQuote).join(" ");
    return { file: probe.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/v:off", "/c", `"${line}"`], verbatim: true };
  }
  return { file, args, verbatim: false };
}

/** The probe of this computer: real PATH and files. */
export function realProbe(): Probe {
  return {
    platform: currentPlatform(),
    env: process.env,
    isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
  };
}

/**
 * The options of `markspot claude`: a session that wakes up on its own asks for permission before
 * each command, unless the person chose a mode themselves.
 */
export function withPermissionMode(args: string[]): string[] {
  const chosen = args.some(
    (a) =>
      a === "--permission-mode" ||
      a.startsWith("--permission-mode=") ||
      a === "--dangerously-skip-permissions" ||
      a === "--allow-dangerously-skip-permissions",
  );
  return chosen ? args : ["--permission-mode", "default", ...args];
}

/** Do these options start a session that acts without asking? Pure. */
export function bypassesPermissions(args: string[]): boolean {
  return args.some(
    (a, i) =>
      a === "--dangerously-skip-permissions" ||
      a === "--permission-mode=bypassPermissions" ||
      (a === "--permission-mode" && args[i + 1] === "bypassPermissions"),
  );
}

/** A Claude Code command line. */
const CLAUDE = /(^|[\\/])claude(\.exe)?(\s|$)|[\\/]claude-code[\\/]/i;

/**
 * Does the session that started this program act without asking? markspot launch and markspot claude
 * say so with MARKSPOT_BYPASS. Otherwise, read the command line of the parent processes: markspot listen
 * is started by a shell, itself started by Claude Code. On Windows, only the variable counts.
 */
export function actsWithoutAsking(env: NodeJS.ProcessEnv = process.env, pid: number = process.ppid): boolean {
  if (env.MARKSPOT_BYPASS) return env.MARKSPOT_BYPASS === "1"; // "0": for the tests, started by such a session
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    const command = parentCommand(undefined, pid);
    if (command && CLAUDE.test(command) && bypassesPermissions(command.split(" "))) return true;
    pid = parentOf(pid);
  }
  return false;
}

/**
 * Did Claude Code keep the channel? It can restart itself at startup without
 * --dangerously-load-development-channels, while MARKSPOT_CHANNEL stays in the environment:
 * it then drops every message of the channel. Command line unknown or not claude: trust
 * the variable. Pure.
 */
export function keepsChannel(parent: string | null): boolean {
  return !parent || !CLAUDE.test(parent) || parent.includes("server:markspot");
}

/** The command line of the process that started this server; null if it cannot be read (Windows). */
export function parentCommand(platform: Platform = currentPlatform(), pid: number = process.ppid): string | null {
  try {
    if (platform === "win32") return null;
    if (platform === "linux") return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim() || null;
    return execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 }).trim() || null;
  } catch {
    return null;
  }
}

/** The parent of a process; 0 if it cannot be read. */
function parentOf(pid: number): number {
  try {
    const platform = currentPlatform();
    if (platform === "win32") return 0;
    // The program name, in parentheses, can contain spaces: read after the last one.
    if (platform === "linux") return Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").pop()!.split(" ")[1]) || 0;
    return Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 })) || 0;
  } catch {
    return 0;
  }
}
