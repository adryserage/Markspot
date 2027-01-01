// How to start the Claude Code CLI, or the one of Codex, without a shell, on each system.
// On Windows, `shell: true` joins the arguments without escaping (DEP0190): a path with
// a space is cut in two. So we look ourselves for claude.exe (native install) or
// claude.cmd (npm install) on the PATH, never in the current folder.
// Everything is pure except realProbe, parentCommand and actsWithoutAsking; tested in tests/unit/claude-command.test.ts.

import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { currentPlatform, type Platform } from "../core/paths.ts";
import type { Agent } from "../core/protocol.ts";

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

type Program = "claude" | "codex";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** The first <name>.<ext> on the PATH, then the location of the native install of claude; null if there is none. */
export function findClaude(probe: Probe, name: Program = "claude"): string | null {
  const exts = (probe.env.PATHEXT || DEFAULT_PATHEXT).split(";").map((e) => e.trim()).filter(Boolean);
  for (const raw of (probe.env.PATH ?? "").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !win32.isAbsolute(dir)) continue; // never the current folder or a relative path
    for (const ext of exts) {
      const file = win32.join(dir, `${name}${ext.toLowerCase()}`);
      if (probe.isFile(file)) return file;
    }
  }
  if (name === "claude" && probe.env.USERPROFILE) {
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
    throw new Error(`argument not supported by a .cmd install of claude or codex (contains " % ! or a line break): ${arg}`);
  }
  // A trailing backslash would escape the closing quote: double it.
  return `"${arg.replace(/(\\+)$/, "$1$1")}"`;
}

/** The command to run, or null if the program is not installed. */
export function claudeCommand(args: string[], probe: Probe, name: Program = "claude"): Command | null {
  if (probe.platform !== "win32") return { file: name, args, verbatim: false };
  const file = findClaude(probe, name);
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
 * Codex does not pass the variable on: if its command line cannot be read, it counts as acting without asking.
 */
export function actsWithoutAsking(env: NodeJS.ProcessEnv = process.env, pid: number = process.ppid, agent: Agent = "claude-code"): boolean {
  if (env.MARKSPOT_BYPASS) return env.MARKSPOT_BYPASS === "1"; // "0": for the tests, started by such a session
  const codex: string[] = [];
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    const command = parentCommand(undefined, pid);
    if (command && CLAUDE.test(command) && bypassesPermissions(command.split(" "))) return true;
    if (command && CODEX.test(command)) codex.push(command);
    pid = parentOf(pid);
  }
  return agent === "codex" && (codex.length === 0 || codex.some((command) => codexActsFreely(command, codexSettings(env, process.cwd(), command))));
}

/** A Codex command line, started directly or by Node (npm install). A shell line that only names codex is not one. */
const CODEX = /^(\S*[\\/])?(node\s+(\S*[\\/])?)?codex(\.exe|\.js)?(\s|$)/i;
/** Options that remove the questions. exec never asks; a shared server does not say what its sessions may do. */
const CODEX_FREE_OPTION =
  /\s(--dangerously-bypass-approvals-and-sandbox|--yolo|--approve-for-me|(-s|--sandbox)[ =]?danger-full-access|(-a|--ask-for-approval)[ =]?never|e|exec|[\w-]*-server|remote-control)(\s|$)/;
/** The settings that decide whether Codex asks, with the values that keep the questions. Any other value counts as acting without asking. */
const CODEX_ASKS: Record<string, string[]> = {
  sandbox_mode: ["read-only", "workspace-write"],
  default_permissions: [":read-only", ":workspace"],
  approval_policy: ["untrusted", "on-request", "on-failure"],
  approvals_reviewer: ["user"],
};
/** -c key=value, or -ckey=value. The command line has lost its own quotes: what is read of the value stops at the first space. */
const CODEX_OVERRIDE = new RegExp(`(?:\\b|(?<=\\s-c))(${Object.keys(CODEX_ASKS).join("|")})["']?(\\.|\\s*=\\s*(\\S*))`, "g");
/** The parts of a TOML text that can hold a line break, a bracket or a # that means nothing: texts, then comments. */
const TOML_PART = /"""(?:\\[^]|(?!""")[^\\])*"{3,5}|'''(?:(?!''')[^])*'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[^]/g;

/** The settings before the first table, one per item, without the comments; the header of each table too, whole. Pure. */
function tomlStatements(toml: string): string[] {
  const statements = [""];
  let depth = 0;
  for (const [part] of toml.replaceAll("\r\n", "\n").matchAll(TOML_PART)) {
    if (part === "\n" && depth <= 0) statements.push("");
    else if (!part.startsWith("#")) statements[statements.length - 1] += part;
    if (part === "[" || part === "{") depth++;
    if (part === "]" || part === "}") depth--;
  }
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

/** Does this config.toml let Codex act without asking? Yes too for what is not understood: an escape, a table, a broken line. */
function tomlActsFreely(toml: string): boolean {
  const statements = tomlStatements(toml.replace(/^\uFEFF/, ""));
  const first = statements.findIndex((statement) => statement.startsWith("["));
  const top = first < 0 ? statements : statements.slice(0, first);
  // [approval_policy.granular]
  const tables = statements.slice(top.length).filter((statement) => statement.startsWith("["));
  if (tables.some((header) => /^\[+\s*["']?(\w*)/.exec(header)![1]! in CODEX_ASKS)) return true;
  return top.some((statement) => {
    const [, quoted, bare, rest] = /^(?:(?:"([^"]*)"|'[^']*'|([\w-]+))\s*)([.=][^]*)$/.exec(statement.replace(/^'([^']*)'/, '"$1"')) ?? [];
    const key = quoted ?? bare;
    if (key === undefined || key.includes("\\")) return true;
    if (!Object.hasOwn(CODEX_ASKS, key)) return false;
    // A plain text on one line or on several ("""…"""), without an escape: read as is.
    const value = /^=\s*(?:"""\n?([^"\\]*)"""|'''\n?([^']*)'''|"([^"\\]*)"|'([^']*)')$/.exec(rest!)?.slice(1).find((v) => v !== undefined);
    return value === undefined || !CODEX_ASKS[key]!.includes(value);
  });
}

/** Do these options, or one of these config.toml files, let Codex act without asking? In doubt, yes. Pure. */
export function codexActsFreely(command: string, settings: string[]): boolean {
  return (
    CODEX_FREE_OPTION.test(command) ||
    [...command.matchAll(CODEX_OVERRIDE)].some(([, key, , value]) => value === undefined || !CODEX_ASKS[key!]!.includes(value.replace(/^["']+|["']+$/g, ""))) ||
    settings.some(tomlActsFreely)
  );
}

/** The config.toml files that this Codex can read: the computer's, the person's, the one of --profile, the project's. */
function codexSettings(env: NodeJS.ProcessEnv, cwd: string, command: string): string[] {
  const home = env.CODEX_HOME || join(homedir(), ".codex");
  // All of them: the first one can be a word of the prompt.
  const profiles = [...command.matchAll(/\s(?:-p|--profile)[ =]?([\w-]+)/g)].map((match) => join(home, `${match[1]}.config.toml`));
  const files = ["/etc/codex/config.toml", join(home, "config.toml"), ...profiles];
  for (let dir = cwd; ; dir = dirname(dir)) {
    files.push(join(dir, ".codex", "config.toml"));
    if (dirname(dir) === dir) break;
  }
  return files.flatMap((file) => {
    try {
      return [readFileSync(file, "utf8")];
    } catch (error) {
      // Most often absent. A file that cannot be read may say anything.
      return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? [] : ["?"];
    }
  });
}

/**
 * Opens the Markspot channel. In one word: after a space, Claude Code takes every word up to the next option for a
 * channel, and does not start when one is the person's prompt.
 */
export const CHANNEL_OPTION = "--dangerously-load-development-channels=server:markspot";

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
