// markspot launch [claude options]: what the `claude` function added by install runs.
// An interactive session can listen to Markspot (channel). The automatic wake-up, chosen in the
// icon's menu and kept in the notes folder, says what to do: ask the question (no by default
// after 5 s), start with Markspot or without it. If a session already listens to this project on
// this computer, claude starts without the channel. The options go to claude as they are: no
// permission mode is added, the person keeps their own.

import { spawn } from "node:child_process";
import { constants, hostname } from "node:os";
import { basename } from "node:path";
import { agentOf, type WakeUp } from "../core/protocol.ts";
import { cleanName, liveListeners, projectOf } from "../store/dispatch.ts";
import { loadConfig, readWakeUp } from "../store/store.ts";
import { CHANNEL_OPTION, bypassesPermissions, claudeCommand, realProbe } from "./claude-command.ts";

/** claude subcommands that do not open a session: no question and no channel. */
const NOT_A_SESSION = new Set([
  "accept-program", "agents", "attach", "auth", "auto-mode", "config", "doctor", "gateway", "import", "install", "kill", "login", "logout", "logs",
  "mcp", "migrate-installer", "plugin", "plugins", "purge", "remote-control", "respawn", "rm", "setup-token", "stop", "ultrareview", "update", "upgrade",
]);
const NO_SESSION_FLAGS = new Set(["-p", "--print", "-v", "--version", "-h", "--help"]);

/** Does this launch open an interactive session that could listen? Pure. */
export function opensSession(args: string[], env: Record<string, string | undefined>, interactive: boolean): boolean {
  if (!interactive) return false;
  if (env.MARKSPOT_CHANNEL === "1") return false; // already started by markspot (nested call)
  if (args.some((a) => NO_SESSION_FLAGS.has(a))) return false;
  if (args[0] !== undefined && NOT_A_SESSION.has(args[0])) return false;
  return true;
}

/** Exit code of claude, or 128 + the number of the signal that stopped it. */
export function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return signal ? 128 + (constants.signals[signal] ?? 0) : 1;
}

/** How claude starts: after the question, with Markspot (channel) or without it. */
export type Start = "ask" | "channel" | "plain";

const START_FOR: Record<WakeUp, Start> = { ask: "ask", on: "channel", off: "plain" };

/**
 * Pure. A session that already listens to this project on this computer keeps listening: the new one starts without the channel.
 * A session that acts without asking never listens without an answer from the person.
 */
export function startFor(wakeUp: WakeUp, alreadyListening: boolean, bypass = false): Start {
  if (alreadyListening) return "plain";
  return bypass && wakeUp === "on" ? "ask" : START_FOR[wakeUp];
}

/** The wake-up chosen for the notes folder, and whether a Claude Code session already listens to this project (folder name) on this computer. */
async function readStart(bypass: boolean): Promise<Start> {
  try {
    const { dataDir, dispatchKey } = await loadConfig();
    const name = cleanName(basename(process.cwd()));
    const host = hostname().slice(0, 80);
    const { dir } = projectOf(name, process.cwd());
    const [wakeUp, listeners] = await Promise.all([readWakeUp(dataDir, dispatchKey), liveListeners(dataDir)]);
    return startFor(wakeUp, listeners.some((l) => agentOf(l) === "claude-code" && l.name === name && l.host === host && (l.dir === undefined || l.dir === dir)), bypass);
  } catch {
    return "ask";
  }
}

/** The question and the echo of the answer. Pure. */
interface PromptText {
  question: string;
  yes: string;
  no: string;
}

/** In French if the locale starts with fr, in English otherwise. o or y means yes in both. */
export function promptText(locale: string, bypass = false): PromptText {
  return /^fr/i.test(locale)
    ? {
        question: `${bypass ? "Cette session agit sans demander : une note envoyée depuis une page peut lui faire lancer des commandes.\n" : ""}Markspot écoute cette session ? [o/N] (non dans 5 s) `,
        yes: "oui",
        no: "non",
      }
    : {
        question: `${bypass ? "This session acts without asking: a note sent from a page can make it run commands.\n" : ""}Should Markspot listen to this session? [y/N] (no in 5 s) `,
        yes: "yes",
        no: "no",
      };
}

/** The answer for a key. true: o, O, y or Y; null: Ctrl+C; false: any other key. Pure. */
export function answerFor(key: string): boolean | null {
  if (key === "\u0003") return null;
  return /^[oOyY]/.test(key);
}

/** The locale of the terminal: LC_ALL, LC_MESSAGES then LANG (the first that is not empty), otherwise Intl's. */
export function terminalLocale(
  env: Record<string, string | undefined>,
  fallback: string = Intl.DateTimeFormat().resolvedOptions().locale,
): string {
  for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const value = env[name];
    if (value) return value;
  }
  return fallback;
}

/** One key, 5 s at most. true: o or y; false: Enter, another key or nothing; null: Ctrl+C. */
function askOnce(bypass: boolean): Promise<boolean | null> {
  const text = promptText(terminalLocale(process.env), bypass);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true); // before the question: a key typed right away is not shown twice
    process.stdout.write(text.question);
    const finish = (answer: boolean | null) => {
      clearTimeout(timer);
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause(); // gives the terminal back to claude
      process.stdout.write(answer === null ? "\n" : `${answer ? text.yes : text.no}\n`);
      resolve(answer);
    };
    const onData = (chunk: Buffer) => finish(answerFor(chunk.toString("utf8")));
    const timer = setTimeout(() => finish(false), 5000);
    stdin.resume();
    stdin.on("data", onData);
  });
}

export async function launch(args: string[]): Promise<number> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY && typeof process.stdin.setRawMode === "function");
  const env: NodeJS.ProcessEnv = { ...process.env };
  const bypass = bypassesPermissions(args);
  let channel = false;
  if (opensSession(args, env, interactive)) {
    const start = await readStart(bypass);
    if (start === "ask") {
      const answer = await askOnce(bypass);
      if (answer === null) return 130;
      channel = answer;
    } else channel = start === "channel";
  }
  // Without the channel, the variable is not passed on: a nested claude -p would not announce itself as a listener.
  if (channel) env.MARKSPOT_CHANNEL = "1";
  else delete env.MARKSPOT_CHANNEL;
  // Read by markspot listen and by the MCP server: the page shows that this session acts without asking.
  if (bypass) env.MARKSPOT_BYPASS = "1";
  else delete env.MARKSPOT_BYPASS;
  let command;
  try {
    command = claudeCommand(channel ? [CHANNEL_OPTION, ...args] : args, realProbe());
  } catch (error) {
    process.stderr.write(`markspot: ${(error as Error).message}\n`);
    return 1;
  }
  if (!command) {
    process.stderr.write("markspot: Claude Code not found. Install it, then run claude again.\n");
    return 1;
  }
  const child = spawn(command.file, command.args, { stdio: "inherit", env, windowsVerbatimArguments: command.verbatim });
  // Ctrl+C goes to claude; the launcher waits for it to exit.
  const ignore = () => undefined;
  process.on("SIGINT", ignore);
  process.on("SIGTERM", ignore);
  return new Promise<number>((done) => {
    child.on("error", (error) => {
      process.stderr.write(`markspot: could not start claude (${error.message})\n`);
      done(1);
    });
    child.on("exit", (code, signal) => done(exitCodeOf(code, signal)));
  });
}
