// Finds and runs a program of the computer (gh, the system's keychain), without a shell and never from the current folder.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { currentPlatform, type Platform } from "../core/paths.ts";

export interface Ran { code: number | null; stdout: string; stderr: string; timedOut: boolean }
/** Rejects if the program cannot be started. */
export type RunProgram = (file: string, args: string[], options: { input: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<Ran>;

const MAX_OUTPUT = 32 * 1024 * 1024;

export const runProgram: RunProgram = (file, args, { input, env, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, cwd: homedir(), windowsHide: true, timeout: timeoutMs, killSignal: "SIGKILL" });
    const out = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let size = 0;
    for (const name of ["stdout", "stderr"] as const) {
      child[name].on("data", (chunk: Buffer) => {
        if ((size += chunk.length) > MAX_OUTPUT) child.kill("SIGKILL");
        else out[name].push(chunk);
      });
    }
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, stdout: Buffer.concat(out.stdout).toString("utf8"), stderr: Buffer.concat(out.stderr).toString("utf8"), timedOut: signal !== null }));
    child.stdin.on("error", () => undefined); // it stopped without reading
    child.stdin.end(input);
  });

export interface Computer { platform: Platform; env: Record<string, string | undefined>; home: string; isFile(path: string): boolean }

export const thisComputer = (): Computer => ({
  platform: currentPlatform(),
  env: process.env,
  home: homedir(),
  isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
});

/** The program on the PATH, then in the usual folders: a browser started from a menu does not have the terminal's PATH. */
export function findProgram(name: string, { platform, env, home, isFile }: Computer): string | null {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const usual = windows
    ? [env.ProgramFiles, env["ProgramFiles(x86)"]].flatMap((dir) => (dir ? [win32.join(dir, "GitHub CLI")] : []))
    : ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/usr/bin", posix.join(home, ".local", "bin")];
  const onPath = (env.PATH ?? env.Path ?? "").split(path.delimiter).map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"));
  for (const dir of [...onPath, ...usual]) {
    if (!path.isAbsolute(dir)) continue; // never the current folder
    const file = path.join(dir, windows ? `${name}.exe` : name);
    try {
      if (isFile(file)) return file;
    } catch {
      // a folder this account cannot read: the next one
    }
  }
  return null;
}
