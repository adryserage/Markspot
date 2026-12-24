// install, uninstall et doctor. Chaque étape lit l'état avant d'écrire :
// relancer install ne change rien, uninstall défait chaque étape.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { binDirOf, consumedDirOf, currentPlatform, pathsFor, type Paths } from "../core/paths.ts";
import { HOST_NAME } from "../core/protocol.ts";
import { BROWSER_IDS, hostTargets, isBrowserId, type BrowserId } from "./browsers.ts";
import { connectCdp, evaluateInExtension } from "./cdp.ts";
import { claudeCommand, realProbe } from "./claude-command.ts";
import { launcherFor } from "./launcher.ts";
import { hasBlock, psBlock, rcTargets, removeBlock, shBlock, upsertBlock } from "./shell.ts";
import { newDispatchKey, readDispatchKey } from "../store/dispatch.ts";

export interface Settings {
  /** Navigateurs où déclarer l'hôte natif (voir browsers.ts). */
  browsers: BrowserId[];
  /** Profil lancé avec --user-data-dir (Chrome dédié aux essais, par exemple). */
  chromeProfile?: string;
  /** Port de débogage d'un Chrome, pour y charger l'extension et la vérifier sans clic. */
  cdpUrl?: string;
  /**
   * Dossier des notes, s'il n'est pas celui du système : par exemple un dossier partagé
   * entre deux postes. Le lanceur et le manifeste de l'hôte restent toujours en local.
   */
  dataDir?: string;
  /** false : ne pas ajouter la fonction `claude` aux fichiers de démarrage du shell (--no-shell). */
  shell?: false;
  /**
   * CLAUDE_CONFIG_DIR du terminal qui a lancé install : le profil Claude Code qui a reçu le serveur
   * MCP et le skill. Gardé, car le programme lancé par le navigateur n'a pas cette variable.
   */
  claudeConfigDir?: string;
}

export interface Context extends Settings {
  extensionId: string;
  extensionDir: string;
  cliPath: string;
  nodePath: string;
  /** Dossier skill/ du paquet, lié dans skills/markspot du dossier de Claude Code. */
  skillDir: string;
  /** Clé d'envoi recopiée de l'autre poste (--key-file), en base64. */
  importKey?: string;
}

export interface InstallStep {
  name: string;
  satisfied(): Promise<boolean>;
  apply(): Promise<void>;
  revert(): Promise<void>;
  /** Étape à faire à la main : install affiche ce texte au lieu d'écrire. */
  manual?: string;
}

const PLATFORM = currentPlatform();
const HOME = homedir();
const PATHS = pathsFor(PLATFORM, process.env, HOME);
const CONFIG_FILE = join(PATHS.configDir, "config.json");
export const KEY_FILE = PATHS.keyFile;
export const HOST_STATUS_FILE = join(PATHS.dataDir, "host-status.json");
const BIN_DIR = binDirOf(PATHS.keyFile);
/** La commande markspot pour les sessions Claude Code (markspot listen), toujours sur le poste. */
export const CLI_LAUNCHER = join(BIN_DIR, launcherFor(PLATFORM, "", "", "cli").fileName);

export const DEFAULT_SETTINGS: Settings = { browsers: [...BROWSER_IDS] };

export async function readSettings(): Promise<Settings | null> {
  try {
    const saved = JSON.parse(await readFile(CONFIG_FILE, "utf8")) as Partial<Settings>;
    return {
      browsers: (saved.browsers ?? DEFAULT_SETTINGS.browsers).filter(isBrowserId),
      ...(saved.chromeProfile ? { chromeProfile: saved.chromeProfile } : {}),
      ...(saved.cdpUrl ? { cdpUrl: saved.cdpUrl } : {}),
      ...(saved.dataDir ? { dataDir: saved.dataDir } : {}),
      ...(saved.shell === false ? { shell: false as const } : {}),
      ...(saved.claudeConfigDir ? { claudeConfigDir: saved.claudeConfigDir } : {}),
    };
  } catch {
    return null;
  }
}

async function readOr(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function writePrivate(path: string, content: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, content, { mode });
  if (PLATFORM !== "win32") await chmod(path, mode);
}

/** Demande au service worker un aller-retour avec l'hôte. Rend la réponse ou la raison de l'échec. */
export async function pingThroughChrome(cdpUrl: string, extensionId: string): Promise<{ ok: boolean; detail: string }> {
  let cdp;
  try {
    cdp = await connectCdp(cdpUrl);
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  }
  try {
    const reply = await evaluateInExtension(cdp, extensionId, "globalThis.markspot.ping()");
    if (reply === null) return { ok: false, detail: "extension service worker not running" };
    const message = reply as { type?: string };
    return { ok: message.type === "pong", detail: JSON.stringify(reply) };
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  } finally {
    cdp.close();
  }
}

const run = promisify(execFile);

async function reg(args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout } = await run("reg", args, { windowsHide: true });
    return { ok: true, out: stdout };
  } catch {
    return { ok: false, out: "" };
  }
}

export function installSteps(ctx: Context): InstallStep[] {
  // Le ménage en dernier : tout pointe déjà vers les nouveaux lanceurs quand les anciens partent.
  return [...browserSteps(ctx), ...shellSteps(ctx), ...claudeSteps(ctx), oldLaunchersStep(PATHS.dataDir)];
}

/**
 * Jusqu'à la 0.5.0, les lanceurs étaient dans le dossier des notes. Partagé sur le réseau, ce dossier
 * laissait toute personne qui y écrit changer un programme que ce poste exécute.
 */
export function oldLaunchersStep(dataDir: string): InstallStep {
  const bin = join(dataDir, "bin");
  const files = [
    ...["markspot", "markspot-host", "markspot.bat", "markspot-host.bat"].map((name) => join(bin, name)),
    join(dataDir, `${HOST_NAME}.json`), // déclaration de l'hôte sous Windows : elle nomme le programme à lancer
  ];
  const remove = async () => {
    for (const file of files) await rm(file, { force: true });
    await rmdir(bin).catch(() => undefined); // absent, ou d'autres fichiers y sont
  };
  return {
    name: `no launcher left in the notes folder (${dataDir})`,
    satisfied: async () => {
      for (const file of files) if (await exists(file)) return false;
      return true;
    },
    apply: remove,
    revert: remove,
  };
}

/**
 * La fonction `claude` qui passe par `markspot launch`, dans chaque fichier de démarrage du shell.
 * Avec --no-shell, install n'y touche pas ; uninstall retire toujours le bloc.
 */
function shellSteps(ctx: Context): InstallStep[] {
  const wanted = ctx.shell !== false;
  const step = (name: string, files: () => Promise<string[]>, block: string[], bomIfNonAscii = false): InstallStep => ({
    name,
    satisfied: async () => {
      if (!wanted) return true;
      for (const file of await files()) if (!hasBlock((await readOr(file)) ?? "", block)) return false;
      return true;
    },
    apply: async () => {
      if (!wanted) return;
      for (const file of await files()) {
        await mkdir(dirname(file), { recursive: true });
        // writeFile garde un fichier lié (dotfiles) : le lien reste un lien.
        await writeFile(file, upsertBlock((await readOr(file)) ?? "", block, { bomIfNonAscii }));
      }
    },
    revert: async () => {
      for (const file of await files()) {
        const content = await readOr(file);
        if (content !== null && content !== removeBlock(content)) await writeFile(file, removeBlock(content));
      }
    },
  });
  if (PLATFORM === "win32") {
    return [step("shell: claude function in the PowerShell profiles", powershellProfiles, psBlock(ctx.nodePath, ctx.cliPath), true)];
  }
  const rcFiles = rcTargets(PLATFORM, HOME, process.env, (p) => existsSync(p));
  return rcFiles.map((file) => step(`shell: claude function (${file})`, async () => [file], shBlock(CLI_LAUNCHER)));
}

/** Le profil de chaque PowerShell installé (7 et 5.1), tel qu'il le donne lui-même. */
async function powershellProfiles(): Promise<string[]> {
  const found: string[] = [];
  for (const exe of ["pwsh", "powershell"]) {
    try {
      const { stdout } = await run(exe, ["-NoProfile", "-NonInteractive", "-Command", "$PROFILE.CurrentUserCurrentHost"], {
        timeout: 20_000,
        windowsHide: true,
      });
      const path = stdout.trim();
      if (path && !found.includes(path)) found.push(path);
    } catch {
      // ce PowerShell n'est pas installé
    }
  }
  return found;
}

function browserSteps(ctx: Context): InstallStep[] {
  const settingsJson =
    JSON.stringify(
      {
        browsers: ctx.browsers,
        ...(ctx.chromeProfile ? { chromeProfile: ctx.chromeProfile } : {}),
        ...(ctx.cdpUrl ? { cdpUrl: ctx.cdpUrl } : {}),
        ...(ctx.dataDir ? { dataDir: ctx.dataDir } : {}),
        ...(ctx.shell === false ? { shell: false } : {}),
        ...(ctx.claudeConfigDir ? { claudeConfigDir: ctx.claudeConfigDir } : {}),
      },
      null,
      2,
    ) + "\n";
  const launcher = launcherFor(PLATFORM, ctx.nodePath, ctx.cliPath);
  const launcherPath = join(BIN_DIR, launcher.fileName);
  const cliLauncher = launcherFor(PLATFORM, ctx.nodePath, ctx.cliPath, "cli");
  const hostManifest =
    JSON.stringify(
      {
        name: HOST_NAME,
        description: "Markspot native host",
        path: launcherPath,
        type: "stdio",
        allowed_origins: [`chrome-extension://${ctx.extensionId}/`],
      },
      null,
      2,
    ) + "\n";

  // Le dossier des notes peut être partagé : la clé n'y est jamais.
  const notesDir = ctx.dataDir ?? PATHS.dataDir;
  const fold = (p: string) => (PLATFORM === "win32" ? p.toLowerCase() : p); // Windows ignore la casse
  const keyInsideNotes = fold(KEY_FILE).startsWith(fold(`${notesDir.replace(/[\\/]+$/, "")}${PLATFORM === "win32" ? "\\" : "/"}`));
  const steps: InstallStep[] = [
    {
      name: `settings (${CONFIG_FILE})`,
      satisfied: async () => (await readOr(CONFIG_FILE)) === settingsJson,
      apply: () => writePrivate(CONFIG_FILE, settingsJson),
      revert: () => rm(CONFIG_FILE, { force: true }),
    },
    {
      name: `dispatch key (${KEY_FILE})`,
      satisfied: async () => {
        const key = await readDispatchKey(KEY_FILE);
        if (!key || keyInsideNotes) return false;
        return !ctx.importKey || key.toString("base64") === ctx.importKey;
      },
      apply: async () => {
        if (keyInsideNotes) throw new Error(`the dispatch key ${KEY_FILE} must not sit inside the notes folder`);
        // Jamais de nouvelle clé par-dessus une bonne : l'autre poste a la même.
        if (!ctx.importKey && (await readDispatchKey(KEY_FILE))) return;
        await writePrivate(KEY_FILE, `${ctx.importKey ?? newDispatchKey()}\n`);
      },
      revert: () => rm(KEY_FILE, { force: true }),
    },
    {
      name: `host launcher (${launcherPath})`,
      satisfied: async () => (await readOr(launcherPath)) === launcher.content,
      apply: () => writePrivate(launcherPath, launcher.content, launcher.mode),
      revert: () => rm(launcherPath, { force: true }),
    },
    {
      name: `markspot command (${CLI_LAUNCHER})`,
      satisfied: async () => (await readOr(CLI_LAUNCHER)) === cliLauncher.content,
      apply: () => writePrivate(CLI_LAUNCHER, cliLauncher.content, cliLauncher.mode),
      revert: () => rm(CLI_LAUNCHER, { force: true }),
    },
  ];

  for (const target of hostTargets(ctx.browsers, PLATFORM, HOME, ctx.chromeProfile)) {
    if (target.kind === "dir") {
      const file = join(target.path, `${HOST_NAME}.json`);
      steps.push({
        name: `host manifest (${file})`,
        // Un navigateur absent (pas de dossier de profil) est sauté au lieu d'être créé.
        satisfied: async () => !(await exists(target.root)) || (await readOr(file)) === hostManifest,
        apply: () => writePrivate(file, hostManifest, 0o644),
        revert: () => rm(file, { force: true }),
      });
    } else {
      const file = join(BIN_DIR, `${HOST_NAME}.json`);
      steps.push({
        name: `host manifest (${file}, registry ${target.key})`,
        satisfied: async () =>
          (await readOr(file)) === hostManifest && (await reg(["query", target.key, "/ve"])).out.includes(file),
        apply: async () => {
          await writePrivate(file, hostManifest, 0o644);
          const added = await reg(["add", target.key, "/ve", "/t", "REG_SZ", "/d", file, "/f"]);
          if (!added.ok) throw new Error(`reg add ${target.key} failed`);
        },
        revert: async () => {
          await reg(["delete", target.key, "/f"]);
          await rm(file, { force: true });
        },
      });
    }
  }

  const cdpUrl = ctx.cdpUrl;
  if (cdpUrl) {
    steps.push({
      name: `extension in Chrome (${cdpUrl})`,
      satisfied: async () => (await pingThroughChrome(cdpUrl, ctx.extensionId)).ok,
      apply: async () => {
        const cdp = await connectCdp(cdpUrl);
        try {
          const { id } = await cdp.send<{ id: string }>("Extensions.loadUnpacked", { path: ctx.extensionDir });
          if (id !== ctx.extensionId) throw new Error(`Chrome gave id ${id}, expected ${ctx.extensionId}`);
        } finally {
          cdp.close();
        }
      },
      revert: async () => {
        const cdp = await connectCdp(cdpUrl);
        try {
          await cdp.send("Extensions.uninstall", { id: ctx.extensionId });
        } finally {
          cdp.close();
        }
      },
    });
  } else {
    steps.push({
      name: "extension in the browser",
      // L'hôte écrit host-status.json à chaque connexion de l'extension.
      satisfied: () => exists(HOST_STATUS_FILE),
      apply: async () => {},
      revert: async () => {},
      manual:
        `add Markspot from the Chrome Web Store: https://chromewebstore.google.com/detail/${ctx.extensionId} ` +
        `(for a beta from npm: in chrome://extensions, turn on developer mode, click "Load unpacked" and choose ${ctx.extensionDir})`,
    });
  }
  return steps;
}

/** Lance la CLI de Claude Code. ok=false si elle échoue ou n'est pas installée ; out est sa sortie. */
async function claude(ctx: Context, args: string[]): Promise<{ ok: boolean; missing: boolean; out: string }> {
  try {
    // Dans le try : cmdQuote refuse un chemin qui contient " % ou ! (installation claude.cmd).
    const command = claudeCommand(args, realProbe());
    if (!command) return { ok: false, missing: true, out: "" };
    const { stdout } = await run(command.file, command.args, {
      timeout: 60_000,
      windowsHide: true,
      windowsVerbatimArguments: command.verbatim,
      env: { ...process.env, ...(ctx.claudeConfigDir ? { CLAUDE_CONFIG_DIR: ctx.claudeConfigDir } : {}) },
    });
    return { ok: true, missing: false, out: stdout };
  } catch (error) {
    return { ok: false, missing: (error as NodeJS.ErrnoException).code === "ENOENT", out: "" };
  }
}

/** La commande et les arguments que `claude mcp get markspot` affiche, ou null si la sortie n'a pas cette forme. */
export function registeredMcpCommand(output: string): { command: string; args: string } | null {
  const field = (name: string) => output.match(new RegExp(`^[ \t]*${name}:[ \t]*(.*?)[ \t\r]*$`, "m"))?.[1];
  const command = field("Command");
  const args = field("Args");
  return command === undefined || args === undefined ? null : { command, args };
}

/**
 * Le serveur enregistré lance-t-il ce node et ce cli.js ? Claude Code affiche les arguments
 * joints par une espace : on compare la même jointure. Sous Windows, sans tenir compte de la casse.
 */
export function mcpCommandMatches(output: string, nodePath: string, cliPath: string, ignoreCase: boolean): boolean {
  const got = registeredMcpCommand(output);
  if (!got) return false;
  const same = (a: string, b: string) => (ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b);
  return same(got.command, nodePath) && same(got.args, [cliPath, "mcp"].join(" "));
}

function claudeSteps(ctx: Context): InstallStep[] {
  const skillLink = join(ctx.claudeConfigDir ?? join(HOME, ".claude"), "skills", "markspot");
  return [
    {
      name: "MCP server in Claude Code (claude mcp add --scope user markspot)",
      // Enregistré, mais avec un autre chemin (un clone supprimé, une autre installation) : à refaire.
      satisfied: async () => {
        const registered = await claude(ctx, ["mcp", "get", "markspot"]);
        return registered.ok && mcpCommandMatches(registered.out, ctx.nodePath, ctx.cliPath, PLATFORM === "win32");
      },
      apply: async () => {
        if ((await claude(ctx, ["mcp", "get", "markspot"])).ok) await claude(ctx, ["mcp", "remove", "--scope", "user", "markspot"]);
        const result = await claude(ctx, ["mcp", "add", "--scope", "user", "markspot", "--", ctx.nodePath, ctx.cliPath, "mcp"]);
        if (result.missing) throw new Error("Claude Code CLI not found in PATH; install Claude Code, then run markspot install again");
        if (!result.ok) throw new Error("claude mcp add failed");
      },
      revert: async () => void (await claude(ctx, ["mcp", "remove", "--scope", "user", "markspot"])),
    },
    {
      name: `skill (${skillLink})`,
      satisfied: async () => {
        try {
          return (await readlink(skillLink)).replace(/[\\/]+$/, "") === ctx.skillDir;
        } catch {
          return false;
        }
      },
      apply: async () => {
        await mkdir(dirname(skillLink), { recursive: true });
        try {
          if ((await lstat(skillLink)).isSymbolicLink()) await unlink(skillLink);
          else throw new Error(`${skillLink} exists and is not a link; move it away first`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await symlink(ctx.skillDir, skillLink, "junction");
      },
      revert: async () => {
        try {
          if ((await lstat(skillLink)).isSymbolicLink()) await unlink(skillLink);
        } catch {
          // déjà absent
        }
      },
    },
  ];
}

type Log = (line: string) => void;

export async function install(ctx: Context, log: Log): Promise<void> {
  for (const step of installSteps(ctx)) {
    if (await step.satisfied()) {
      log(`ok       ${step.name}`);
      continue;
    }
    if (step.manual) {
      log(`to do    ${step.name}: ${step.manual}`);
      continue;
    }
    await step.apply();
    log(`applied  ${step.name}`);
  }
}

export async function uninstall(ctx: Context, log: Log): Promise<void> {
  for (const step of installSteps(ctx).reverse()) {
    try {
      await step.revert();
      log(`removed  ${step.name}`);
    } catch (error) {
      log(`skipped  ${step.name}: ${(error as Error).message}`);
    }
  }
  await removeLeftovers(PATHS, ctx.dataDir, log);
}

/**
 * Après les étapes : les notes, les envois consommés et les dossiers de Markspot.
 * Un dossier de notes choisi avec --data-dir peut servir à un autre poste : il reste.
 * Le dossier de configuration et celui de la clé ne partent que vides, car sous Linux
 * le dossier de configuration peut garder d'autres fichiers (la clé privée de l'extension).
 */
export async function removeLeftovers(paths: Paths, customDataDir: string | undefined, log: Log): Promise<void> {
  for (const dir of [paths.dataDir, consumedDirOf(paths.keyFile)]) {
    if (!(await exists(dir))) continue;
    try {
      await rm(dir, { recursive: true, force: true });
      log(`removed  ${dir}`);
    } catch (error) {
      log(`skipped  ${dir}: ${(error as Error).message}`);
    }
  }
  for (const dir of [binDirOf(paths.keyFile), dirname(paths.keyFile), paths.configDir]) {
    if (!(await exists(dir))) continue;
    try {
      await rmdir(dir);
      log(`removed  ${dir}`);
    } catch {
      log(`kept     ${dir}: it holds files that Markspot did not create`);
    }
  }
  if (customDataDir && customDataDir !== paths.dataDir && (await exists(customDataDir))) {
    log(`kept     ${customDataDir}: notes folder chosen with --data-dir, it may be shared with another computer; delete it by hand`);
  }
}

/** Rend true si tout est en place et que l'extension parle à l'hôte. */
export async function doctor(ctx: Context, log: Log): Promise<boolean> {
  let healthy = true;
  for (const step of installSteps(ctx)) {
    const ok = await step.satisfied();
    healthy &&= ok;
    log(`${ok ? "ok     " : "missing"}  ${step.name}`);
  }
  const notes = ctx.dataDir ?? PATHS.dataDir;
  const probe = join(notes, `.doctor-${process.pid}`);
  try {
    await mkdir(notes, { recursive: true });
    await writeFile(probe, "ok");
    await rm(probe, { force: true });
    log(`ok       notes folder (${notes})`);
  } catch (error) {
    healthy = false;
    log(`failed   notes folder (${notes}): ${(error as Error).message}`);
  }
  const status = await readOr(HOST_STATUS_FILE);
  if (status) log(`         last connection of the extension to the host: ${(JSON.parse(status) as { at: string }).at}`);
  if (!ctx.cdpUrl) return healthy;
  const ping = await pingThroughChrome(ctx.cdpUrl, ctx.extensionId);
  log(`${ping.ok ? "ok     " : "failed "}  extension <-> host round trip: ${ping.detail}`);
  if (!ping.ok) {
    log(`         if Extensions.loadUnpacked is refused, load ${ctx.extensionDir} by hand in chrome://extensions`);
  }
  return healthy && ping.ok;
}
