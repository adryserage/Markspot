// The state of the installation, requested by the extension's "Setup" page.
// The quick one is read again every 2 seconds; the full one goes through the doctor steps, some
// of which start a program (claude, reg, PowerShell): only on request.

import { access, constants, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Agent, InstallStatus } from "../core/protocol.ts";
import { liveListeners } from "../store/dispatch.ts";
import { installSteps, removalOf, type Context } from "./install.ts";

/** A browser started from a menu does not always have the terminal's PATH: add the usual folders of claude and codex to it. */
function widenPath(nodePath: string): void {
  if (process.platform === "win32") return; // findClaude already looks for the native install there
  const extra = [join(homedir(), ".local", "bin"), join(homedir(), ".claude", "local"), dirname(nodePath), "/opt/homebrew/bin", "/usr/local/bin"];
  const known = (process.env.PATH ?? "").split(delimiter);
  process.env.PATH = [...known, ...extra.filter((dir) => !known.includes(dir))].filter(Boolean).join(delimiter);
}

async function canWrite(notesDir: string, probeFile: boolean): Promise<boolean> {
  try {
    if (!probeFile) {
      await access(notesDir, constants.W_OK);
      return true;
    }
    await mkdir(notesDir, { recursive: true });
    const probe = join(notesDir, `.doctor-${process.pid}`);
    await writeFile(probe, "ok");
    await rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** context is only read for a full state. One full check at a time: the requests share it. */
export function installStatus(notesDir: string, context: () => Promise<Context>, agents?: () => Promise<Agent[] | undefined>): (full: boolean) => Promise<InstallStatus> {
  let running: Promise<NonNullable<InstallStatus["steps"]>> | null = null;

  async function checkSteps(): Promise<NonNullable<InstallStatus["steps"]>> {
    let ctx: Context;
    try {
      const { cdpUrl: _debugPort, ...rest } = await context();
      ctx = rest;
    } catch (error) {
      return [{ name: `settings (${(error as Error).message})`, ok: false }];
    }
    widenPath(ctx.nodePath);
    if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";
    const left = (ctx.removedAgents ?? []).map((agent) => ({ name: removalOf(agent), ok: false }));
    return Promise.all([
      ...installSteps(ctx).map(async (step) => ({ name: step.name, ok: await step.satisfied().catch(() => false) })),
      ...left,
    ]);
  }

  return async (full) => {
    const steps = full ? await (running ??= checkSteps().finally(() => (running = null))) : null;
    const installed = await agents?.();
    return {
      ...(installed ? { agents: installed } : {}),
      notesWritable: await canWrite(notesDir, full),
      // A folder closed to writing makes reading the listeners fail: the page must still say so.
      sessions: (await liveListeners(notesDir).catch(() => [])).length,
      steps,
    };
  };
}
