// install, uninstall and doctor. Each step reads the state before writing:
// running install again changes nothing, uninstall undoes each step.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { binDirOf, consumedDirOf, currentPlatform, pathsFor, type Paths } from "../core/paths.ts";
import { HOST_NAME } from "../core/protocol.ts";
import { BROWSER_STEP } from "../core/setup.ts";
import { BROWSER_IDS, hostTargets, isBrowserId, type BrowserId } from "./browsers.ts";
import { connectCdp, evaluateInExtension } from "./cdp.ts";
import { claudeCommand, realProbe } from "./claude-command.ts";
import { launcherFor } from "./launcher.ts";
import { openPage, waitTime } from "./open-page.ts";
import { hasBlock, psBlock, rcTargets, removeBlock, shBlock, upsertBlock } from "./shell.ts";
import { newDispatchKey, readDispatchKey } from "../store/dispatch.ts";

export interface Settings {
  /** Browsers where the native host is registered (see browsers.ts). */
  browsers: BrowserId[];
  /** Profile started with --user-data-dir (a Chrome set aside for tests, for example). */
  chromeProfile?: string;
  /** Debugging port of a Chrome, to load the extension there and check it without a click. */
  cdpUrl?: string;
  /**
   * Notes folder, if it is not the system's one: for example a folder shared between
   * two computers. The launcher and the host manifest always stay local.
   */
  dataDir?: string;
  /** false: do not add the `claude` function to the shell startup files (--no-shell). */
  shell?: false;
  /**
   * CLAUDE_CONFIG_DIR of the terminal that ran install: the Claude Code profile that got the MCP
   * server and the skill. Kept, because the program started by the browser does not have this variable.
   */
  claudeConfigDir?: string;
}

export interface Context extends Settings {
  extensionId: string;
  extensionDir: string;
  cliPath: string;
  nodePath: string;
  /** skill/ folder of the package, linked in skills/markspot of the Claude Code folder. */
  skillDir: string;
  /** Dispatch key copied from the other computer (--key-file), in base64. */
  importKey?: string;
}

interface InstallStep {
  name: string;
  satisfied(): Promise<boolean>;
  apply(): Promise<void>;
  revert(): Promise<void>;
  /** Step to do by hand: install shows this text instead of writing. */
  manual?: string;
  /** Satisfied while its browser is missing: install checks it again while it waits for the click. */
  late?: true;
}

const PLATFORM = currentPlatform();
const HOME = homedir();
const PATHS = pathsFor(PLATFORM, process.env, HOME);
const CONFIG_FILE = join(PATHS.configDir, "config.json");
export const KEY_FILE = PATHS.keyFile;
export const HOST_STATUS_FILE = join(PATHS.dataDir, "host-status.json");
const BIN_DIR = binDirOf(PATHS.keyFile);
/** The markspot command for Claude Code sessions (markspot listen), always local to this computer. */
export const CLI_LAUNCHER = join(BIN_DIR, launcherFor(PLATFORM, "", "", "cli").fileName);

const storePage = (extensionId: string) => `https://chromewebstore.google.com/detail/${extensionId}`;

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

/** Asks the service worker for a round trip with the host. Returns the answer or the reason of the failure. */
async function pingThroughChrome(cdpUrl: string, extensionId: string): Promise<{ ok: boolean; detail: string }> {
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
  // Cleanup last: everything already points to the new launchers when the old ones go away.
  return [...browserSteps(ctx), ...shellSteps(ctx), ...claudeSteps(ctx), oldLaunchersStep(PATHS.dataDir)];
}

/**
 * Up to 0.5.0, the launchers were in the notes folder. Shared on the network, this folder
 * let anyone who can write to it change a program that this computer runs.
 */
export function oldLaunchersStep(dataDir: string): InstallStep {
  const bin = join(dataDir, "bin");
  const files = [
    ...["markspot", "markspot-host", "markspot.bat", "markspot-host.bat"].map((name) => join(bin, name)),
    join(dataDir, `${HOST_NAME}.json`), // host manifest on Windows: it names the program to start
  ];
  const remove = async () => {
    for (const file of files) await rm(file, { force: true });
    await rmdir(bin).catch(() => undefined); // absent, or other files are in it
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
 * The `claude` function that goes through `markspot launch`, in each shell startup file.
 * With --no-shell, install does not touch them; uninstall always removes the block.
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
        // writeFile keeps a linked file (dotfiles): the link stays a link.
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

/** The profile of each installed PowerShell (7 and 5.1), as it reports it itself. */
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
      // this PowerShell is not installed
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

  // The notes folder can be shared: the key is never in it.
  const notesDir = ctx.dataDir ?? PATHS.dataDir;
  const fold = (p: string) => (PLATFORM === "win32" ? p.toLowerCase() : p); // Windows ignores case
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
        // Never a new key over a good one: the other computer has the same.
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
        late: true,
        // A missing browser (no profile folder) is skipped instead of being created.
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
      name: BROWSER_STEP,
      // The host writes host-status.json at each connection of the extension.
      satisfied: () => exists(HOST_STATUS_FILE),
      apply: async () => {},
      revert: async () => {},
      manual:
        `add Markspot from the Chrome Web Store: ${storePage(ctx.extensionId)} ` +
        `(for a beta from npm: in chrome://extensions, turn on developer mode, click "Load unpacked" and choose ${ctx.extensionDir})`,
    });
  }
  return steps;
}

/** Runs the Claude Code CLI. ok=false if it fails or is not installed; out is its output. */
async function claude(ctx: Context, args: string[]): Promise<{ ok: boolean; missing: boolean; out: string }> {
  try {
    // Inside the try: cmdQuote refuses a path that contains " % or ! (claude.cmd install).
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

/** The command and arguments that `claude mcp get markspot` shows, or null if the output does not have this shape. */
export function registeredMcpCommand(output: string): { command: string; args: string } | null {
  const field = (name: string) => output.match(new RegExp(`^[ \t]*${name}:[ \t]*(.*?)[ \t\r]*$`, "m"))?.[1];
  const command = field("Command");
  const args = field("Args");
  return command === undefined || args === undefined ? null : { command, args };
}

/**
 * Does the registered server run this command? Claude Code shows the arguments
 * joined with a space: compare the same join. On Windows, case is ignored.
 */
export function mcpCommandMatches(output: string, [command, ...args]: string[], ignoreCase: boolean): boolean {
  const got = registeredMcpCommand(output);
  if (!got) return false;
  const same = (a: string, b: string | undefined) => (ignoreCase ? a.toLowerCase() === b?.toLowerCase() : a === b);
  return same(got.command, command) && same(got.args, args.join(" "));
}

/**
 * Does `claude plugin list --json` show the Markspot plugin, active in every project? false if the
 * output cannot be read: a Claude Code without plugins. Pure.
 */
export function hasActivePlugin(output: string): boolean {
  try {
    const plugins = JSON.parse(output) as { id?: unknown; enabled?: unknown; scope?: unknown }[];
    return plugins.some((p) => String(p.id).startsWith("markspot@") && p.enabled === true && p.scope === "user");
  } catch {
    return false;
  }
}

function claudeSteps(ctx: Context): InstallStep[] {
  const skillLink = join(ctx.claudeConfigDir ?? join(HOME, ".claude"), "skills", "markspot");
  // The plugin brings the skill and an MCP server. Read once, when a step first needs it.
  let reading: Promise<boolean> | undefined;
  const plugin = () => (reading ??= claude(ctx, ["plugin", "list", "--json"]).then(({ out }) => hasActivePlugin(out)));
  // With the same command as the plugin, Claude Code starts only one server. Ours stays: the
  // automatic wake-up needs a server named markspot.
  const mcpCommand = async () => ((await plugin()) ? ["markspot", "mcp"] : [ctx.nodePath, ctx.cliPath, "mcp"]);
  const isLink = async () => (await lstat(skillLink).catch(() => null))?.isSymbolicLink() ?? false;
  return [
    {
      name: "MCP server in Claude Code (claude mcp add --scope user markspot)",
      // Registered, but with another path (a deleted clone, another installation): to redo.
      satisfied: async () => {
        const registered = await claude(ctx, ["mcp", "get", "markspot"]);
        return registered.ok && mcpCommandMatches(registered.out, await mcpCommand(), PLATFORM === "win32");
      },
      apply: async () => {
        if ((await claude(ctx, ["mcp", "get", "markspot"])).ok) await claude(ctx, ["mcp", "remove", "--scope", "user", "markspot"]);
        const result = await claude(ctx, ["mcp", "add", "--scope", "user", "markspot", "--", ...(await mcpCommand())]);
        if (result.missing) throw new Error("Claude Code CLI not found in PATH; install Claude Code, then run markspot install again");
        if (!result.ok) throw new Error("claude mcp add failed");
      },
      revert: async () => void (await claude(ctx, ["mcp", "remove", "--scope", "user", "markspot"])),
    },
    {
      name: `skill (${skillLink})`,
      satisfied: async () => {
        if (await plugin()) return !(await isLink());
        try {
          return (await readlink(skillLink)).replace(/[\\/]+$/, "") === ctx.skillDir;
        } catch {
          return false;
        }
      },
      apply: async () => {
        if (await isLink()) await unlink(skillLink);
        if (await plugin()) return;
        if (await exists(skillLink)) throw new Error(`${skillLink} exists and is not a link; move it away first`);
        await mkdir(dirname(skillLink), { recursive: true });
        await symlink(ctx.skillDir, skillLink, "junction");
      },
      revert: async () => {
        if (await isLink()) await unlink(skillLink);
      },
    },
  ];
}

type Log = (line: string) => void;

/** open: show the store page for the step that needs a click, once everything else is in place. */
export async function install(ctx: Context, log: Log, open: boolean): Promise<void> {
  let click: InstallStep | undefined;
  const steps = installSteps(ctx);
  for (const step of steps) {
    if (await step.satisfied()) {
      log(`ok       ${step.name}`);
      if (step.name === BROWSER_STEP) {
        // The connection is a past one: an extension removed since does not show.
        const at = await lastConnection();
        log(`         ${at ? `last connection: ${at}. ` : ""}If you removed the extension, add it again: ${storePage(ctx.extensionId)}`);
      }
      continue;
    }
    if (step.manual && open) {
      click = step;
      continue;
    }
    if (step.manual) {
      log(`to do    ${step.name}: ${step.manual}`);
      continue;
    }
    await step.apply();
    log(`applied  ${step.name}`);
  }
  if (!click) return;
  // The extension opens its setup page when it is added, and connects from there.
  const late = steps.filter((step) => step.late);
  if ((await click.satisfied()) || (await openStorePage(ctx, log, click, late))) log("ok       Extension connected");
  else log(`to do    ${click.name}: ${click.manual}`);
}

/**
 * Opens the store page, then waits. Returns true once the step is done.
 * A browser started for the first time creates its folder only now: the late steps follow it.
 */
async function openStorePage(ctx: Context, log: Log, step: InstallStep, late: InstallStep[]): Promise<boolean> {
  const url = storePage(ctx.extensionId);
  const catchUp = async () => {
    for (const other of late) {
      if (await other.satisfied()) continue;
      await other.apply();
      log(`applied  ${other.name}`);
    }
  };
  if (!(await openPage(PLATFORM, url))) {
    await catchUp();
    return false;
  }
  log(`opened   the Markspot page of the Chrome Web Store: click "Add to Chrome"`);
  log(`         if it opened in another browser, go to ${url} in Chrome or Brave`);
  log("         waiting for the extension, one minute at most");
  const end = Date.now() + waitTime(process.env.MARKSPOT_INSTALL_WAIT_MS); // the variable: for the tests
  for (let left; (left = end - Date.now()) > 0; ) {
    await sleep(Math.min(1000, left));
    await catchUp();
    if (await step.satisfied()) return true;
  }
  await catchUp();
  return false;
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
 * After the steps: the notes, the consumed dispatches and Markspot's folders.
 * A notes folder chosen with --data-dir may be used by another computer: it stays.
 * The configuration folder and the key's folder are only removed when empty, because on Linux
 * the configuration folder can hold other files (the extension's private key).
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

/** When the extension last reached the host, or null if the file is absent or damaged. */
async function lastConnection(): Promise<string | null> {
  try {
    const at = (JSON.parse(await readFile(HOST_STATUS_FILE, "utf8")) as { at?: unknown } | null)?.at;
    return typeof at === "string" ? at : null;
  } catch {
    return null;
  }
}

/** Returns true if everything is in place and the extension talks to the host. */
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
  const at = await lastConnection();
  if (at) log(`         last connection of the extension to the host: ${at}`);
  if (!ctx.cdpUrl) return healthy;
  const ping = await pingThroughChrome(ctx.cdpUrl, ctx.extensionId);
  log(`${ping.ok ? "ok     " : "failed "}  extension <-> host round trip: ${ping.detail}`);
  if (!ping.ok) {
    log(`         if Extensions.loadUnpacked is refused, load ${ctx.extensionDir} by hand in chrome://extensions`);
  }
  return healthy && ping.ok;
}
