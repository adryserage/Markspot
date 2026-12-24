// L'état de l'installation, demandé par la page « Installation » de l'extension.
// Le rapide se relit toutes les 2 secondes ; le complet repasse les étapes de doctor, dont
// certaines lancent un programme (claude, reg, PowerShell) : seulement à la demande.

import { access, constants, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { InstallStatus } from "../core/protocol.ts";
import { liveListeners } from "../store/dispatch.ts";
import { installSteps, type Context } from "./install.ts";

/** Le navigateur lancé par un menu n'a pas toujours le PATH du terminal : on y ajoute les dossiers habituels de claude. */
function widenPath(nodePath: string): void {
  if (process.platform === "win32") return; // findClaude y cherche déjà l'installation native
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

/** context n'est lu que pour un état complet. Un seul contrôle complet à la fois : les demandes le partagent. */
export function installStatus(notesDir: string, context: () => Promise<Context>): (full: boolean) => Promise<InstallStatus> {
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
    return Promise.all(
      installSteps(ctx).map(async (step) => ({ name: step.name, ok: await step.satisfied().catch(() => false) })),
    );
  }

  return async (full) => {
    const steps = full ? await (running ??= checkSteps().finally(() => (running = null))) : null;
    return {
      notesWritable: await canWrite(notesDir, full),
      // Un dossier fermé en écriture fait échouer la lecture des écoutes : la page doit quand même le dire.
      sessions: (await liveListeners(notesDir).catch(() => [])).length,
      steps,
    };
  };
}
