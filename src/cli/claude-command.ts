// Comment lancer la CLI de Claude Code sans shell, sur chaque système.
// Sous Windows, `shell: true` colle les arguments sans échappement (DEP0190) : un chemin avec
// un espace se coupe en deux. On cherche donc nous-mêmes claude.exe (installation native) ou
// claude.cmd (installation npm) sur le PATH, sans jamais regarder le dossier courant.
// Tout est pur sauf realProbe et parentCommand ; testé dans tests/unit/claude-command.test.ts.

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
  /** Passer à spawn en windowsVerbatimArguments : la ligne de cmd.exe est déjà écrite. */
  verbatim: boolean;
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** Le premier claude.<ext> du PATH, puis l'emplacement de l'installation native ; null s'il n'y en a pas. */
export function findClaude(probe: Probe): string | null {
  const exts = (probe.env.PATHEXT || DEFAULT_PATHEXT).split(";").map((e) => e.trim()).filter(Boolean);
  for (const raw of (probe.env.PATH ?? "").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !win32.isAbsolute(dir)) continue; // jamais le dossier courant ni un chemin relatif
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
 * Un argument entre guillemets pour cmd.exe. Les caractères que cmd ou le script .cmd
 * réinterprètent même entre guillemets (" % ! fins de ligne) sont refusés plutôt qu'échappés.
 */
export function cmdQuote(arg: string): string {
  if (/["%!\r\n]/.test(arg)) {
    throw new Error(`argument not supported by a claude.cmd install (contains " % ! or a line break): ${arg}`);
  }
  // Une barre oblique inverse finale échapperait le guillemet fermant : on la double.
  return `"${arg.replace(/(\\+)$/, "$1$1")}"`;
}

/** La commande à lancer, ou null si Claude Code n'est pas installé. */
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

/** La sonde du poste : PATH et fichiers réels. */
export function realProbe(): Probe {
  return {
    platform: currentPlatform(),
    env: process.env,
    isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
  };
}

/**
 * Les options de `markspot claude` : une session réveillée seule demande la permission avant
 * chaque commande, sauf si la personne a choisi elle-même un mode.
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

/** Ces options lancent-elles une session qui agit sans demander ? Pur. */
export function bypassesPermissions(args: string[]): boolean {
  return args.some(
    (a, i) =>
      a === "--dangerously-skip-permissions" ||
      a === "--permission-mode=bypassPermissions" ||
      (a === "--permission-mode" && args[i + 1] === "bypassPermissions"),
  );
}

/** Une ligne de commande de Claude Code. */
const CLAUDE = /(^|[\\/])claude(\.exe)?(\s|$)|[\\/]claude-code[\\/]/i;

/**
 * La session qui a lancé ce programme agit-elle sans demander ? markspot launch et markspot claude le
 * disent par MARKSPOT_BYPASS. Sinon on lit la ligne de commande des processus parents : markspot listen
 * est lancé par un shell, lui-même lancé par Claude Code. Sous Windows, seule la variable compte.
 */
export function actsWithoutAsking(env: NodeJS.ProcessEnv = process.env, pid: number = process.ppid): boolean {
  if (env.MARKSPOT_BYPASS) return env.MARKSPOT_BYPASS === "1"; // "0" : pour les essais, lancés par une telle session
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    const command = parentCommand(undefined, pid);
    if (command && CLAUDE.test(command) && bypassesPermissions(command.split(" "))) return true;
    pid = parentOf(pid);
  }
  return false;
}

/**
 * Claude Code a-t-il gardé le canal ? Il peut se relancer lui-même au démarrage sans
 * --dangerously-load-development-channels, alors que MARKSPOT_CHANNEL reste dans l'environnement :
 * il jette alors chaque message du canal. Ligne de commande inconnue ou autre que claude : on croit
 * la variable. Pur.
 */
export function keepsChannel(parent: string | null): boolean {
  return !parent || !CLAUDE.test(parent) || parent.includes("server:markspot");
}

/** La ligne de commande du processus qui a lancé ce serveur ; null si on ne peut pas la lire (Windows). */
export function parentCommand(platform: Platform = currentPlatform(), pid: number = process.ppid): string | null {
  try {
    if (platform === "win32") return null;
    if (platform === "linux") return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim() || null;
    return execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 }).trim() || null;
  } catch {
    return null;
  }
}

/** Le parent d'un processus ; 0 si on ne peut pas le lire. */
function parentOf(pid: number): number {
  try {
    const platform = currentPlatform();
    if (platform === "win32") return 0;
    // Le nom du programme, entre parenthèses, peut contenir des espaces : on lit après la dernière.
    if (platform === "linux") return Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").pop()!.split(" ")[1]) || 0;
    return Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 })) || 0;
  } catch {
    return 0;
  }
}
