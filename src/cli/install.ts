// install, uninstall and doctor. Each step reads the state before writing:
// running install again changes nothing, uninstall undoes each step.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { agentRecordOf, binDirOf, consumedDirOf, currentPlatform, pathsFor, ticketsDirOf, type Paths, type Platform } from "../core/paths.ts";
import { HOST_NAME, type Agent } from "../core/protocol.ts";
import { BROWSER_STEP } from "../core/setup.ts";
import { BROWSER_IDS, hostTargets, isBrowserId, type BrowserId } from "./browsers.ts";
import { connectCdp, evaluateInExtension } from "./cdp.ts";
import { claudeCommand, realProbe } from "./claude-command.ts";
import { launcherFor } from "./launcher.ts";
import { openPage, waitTime } from "./open-page.ts";
import { hasBlock, psBlock, rcTargets, removeBlock, shBlock, upsertBlock } from "./shell.ts";
import { systemKeychain, type Keychain } from "../host/keychain.ts";
import { forgetLinearKey, linearKeyKept } from "../host/ticket-sites.ts";
import { newDispatchKey, readDispatchKey } from "../store/dispatch.ts";

/** The agents of --agent, in the order of their steps. */
export const INSTALL_AGENTS = ["claude", "codex"] as const;
export type InstallAgent = (typeof INSTALL_AGENTS)[number];
export const isInstallAgent = (value: unknown): value is InstallAgent => INSTALL_AGENTS.includes(value as InstallAgent);

export interface Settings {
  /** Browsers where the native host is registered (see browsers.ts). */
  browsers: BrowserId[];
  /** The agents that get the notes (--agent). Not written in config.json for Claude Code only. */
  agents: InstallAgent[];
  /** Agents left out of --agent whose steps are not all undone yet: the next install tries again. */
  removedAgents?: InstallAgent[];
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
  /** The same for Codex: CODEX_HOME. */
  codexHome?: string;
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
  /** Returns why, if it leaves something there that is not ours. */
  revert(): Promise<string | void>;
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

export const DEFAULT_SETTINGS: Settings = { browsers: [...BROWSER_IDS], agents: ["claude"] };

export async function readSettings(): Promise<Settings | null> {
  try {
    const saved = JSON.parse(await readFile(CONFIG_FILE, "utf8")) as Partial<Settings>;
    const agents = saved.agents?.filter(isInstallAgent) ?? [];
    const removedAgents = saved.removedAgents?.filter(isInstallAgent) ?? [];
    return {
      browsers: (saved.browsers ?? DEFAULT_SETTINGS.browsers).filter(isBrowserId),
      agents: agents.length > 0 ? agents : DEFAULT_SETTINGS.agents,
      ...(removedAgents.length > 0 ? { removedAgents } : {}),
      ...(saved.chromeProfile ? { chromeProfile: saved.chromeProfile } : {}),
      ...(saved.cdpUrl ? { cdpUrl: saved.cdpUrl } : {}),
      ...(saved.dataDir ? { dataDir: saved.dataDir } : {}),
      ...(saved.shell === false ? { shell: false as const } : {}),
      ...(saved.claudeConfigDir ? { claudeConfigDir: saved.claudeConfigDir } : {}),
      ...(saved.codexHome ? { codexHome: saved.codexHome } : {}),
    };
  } catch {
    return null;
  }
}

/** The installed agents, as the page knows them; undefined for Claude Code only. */
export async function installedAgents(): Promise<Agent[] | undefined> {
  const agents = (await readSettings())?.agents ?? [];
  return agents.includes("codex") ? agents.map((a) => (a === "claude" ? "claude-code" : a)) : undefined;
}

async function readOr(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** For a file that is changed, not replaced: only a missing file reads as absent. An unreadable one would be emptied, or forgotten. */
const absent = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
};
const readExisting = (path: string): Promise<string | null> => readFile(path, "utf8").catch(absent);

/** Where a link leads; null if nothing is there, or something that is not a link. A folder that cannot be read is an error, not an absence. */
async function linkTarget(path: string): Promise<string | null> {
  return (await lstat(path).catch(absent))?.isSymbolicLink() ? (await readlink(path)).replace(/[\\/]+$/, "") : null;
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
  return [...browserSteps(ctx), ...ctx.agents.flatMap((agent) => AGENT_STEPS[agent](ctx)), oldLaunchersStep(PATHS.dataDir)];
}

const AGENT_STEPS: Record<InstallAgent, (ctx: Context) => InstallStep[]> = {
  claude: (ctx) => [...shellSteps(ctx), ...claudeSteps(ctx)],
  codex: codexSteps,
};
const AGENT_LABELS: Record<InstallAgent, string> = { claude: "Claude Code", codex: "Codex" };
/** What doctor and the setup page say of an agent left out of --agent and not removed yet. */
export const removalOf = (agent: InstallAgent) => `removal from ${AGENT_LABELS[agent]}: run markspot install`;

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
  const step = (name: string, files: () => Promise<string[]>, block: string[], powershell = false): InstallStep => ({
    name,
    satisfied: async () => {
      if (!wanted) return true;
      for (const file of await files()) if (!hasBlock((await readOr(file)) ?? "", block, { powershell })) return false;
      return true;
    },
    apply: async () => {
      if (!wanted) return;
      for (const file of await files()) {
        await mkdir(dirname(file), { recursive: true });
        // writeFile keeps a linked file (dotfiles): the link stays a link.
        await writeFile(file, upsertBlock((await readExisting(file)) ?? "", block, { powershell }));
      }
    },
    revert: async () => {
      for (const file of await files()) {
        const content = await readExisting(file);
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
        ...(ctx.claudeConfigDir && [...ctx.agents, ...(ctx.removedAgents ?? [])].includes("claude") ? { claudeConfigDir: ctx.claudeConfigDir } : {}),
        ...(ctx.agents.includes("codex") ? { agents: ctx.agents, ...(ctx.codexHome ? { codexHome: ctx.codexHome } : {}) } : {}),
        ...(ctx.removedAgents?.length ? { removedAgents: ctx.removedAgents } : {}),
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

/** Runs the CLI of an agent. env: a variable set to undefined is not passed. ok=false if it fails or is not installed; out is its output. */
async function runAgent(name: InstallAgent, env: NodeJS.ProcessEnv, args: string[]): Promise<{ ok: boolean; missing: boolean; out: string }> {
  try {
    // Inside the try: cmdQuote refuses a path that contains " % or ! (.cmd install).
    const command = claudeCommand(args, realProbe(), name);
    if (!command) return { ok: false, missing: true, out: "" };
    const { stdout } = await run(command.file, command.args, {
      timeout: 60_000,
      windowsHide: true,
      windowsVerbatimArguments: command.verbatim,
      env: { ...process.env, ...env },
    });
    return { ok: true, missing: false, out: stdout };
  } catch (error) {
    return { ok: false, missing: (error as NodeJS.ErrnoException).code === "ENOENT", out: "" };
  }
}

const claude = (ctx: Context, args: string[]) => runAgent("claude", { CLAUDE_CONFIG_DIR: ctx.claudeConfigDir }, args);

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
  const isLink = async () => (await linkTarget(skillLink)) !== null;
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
      revert: async () => {
        const result = await claude(ctx, ["mcp", "remove", "--scope", "user", "markspot"]);
        if (result.ok || !ctx.removedAgents?.includes("claude")) return;
        // It also fails when there is nothing to remove: the file tells.
        const file = join(ctx.claudeConfigDir ?? HOME, ".claude.json");
        const { mcpServers } = JSON.parse((await readExisting(file)) ?? "{}") as { mcpServers?: Record<string, unknown> };
        if (mcpServers?.markspot) throw new Error(`${result.missing ? "Claude Code CLI not found in PATH" : "claude mcp remove failed"}; remove markspot from mcpServers in ${file} by hand`);
      },
    },
    {
      name: `skill (${skillLink})`,
      satisfied: async () => {
        const target = await linkTarget(skillLink).catch(() => undefined); // undefined: cannot be read
        return (await plugin()) ? target === null : target === ctx.skillDir;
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

/** Codex stops a tool after 60 s; markspot_wait_for_annotations waits up to 600 s. */
const CODEX_TOOL_TIMEOUT_SEC = 660;
/** Variables that Codex does not pass on to its servers: without them, ours would look in other folders. */
const CODEX_ENV = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "LOCALAPPDATA", "CODEX_HOME"] as const;
type CodexEnv = Partial<Record<(typeof CODEX_ENV)[number], string | undefined>>;

const codexHomeOf = (home: string | undefined) => home ?? join(HOME, ".codex");

/**
 * Does `codex mcp get markspot --json` show this command, with a long enough timeout and the same folders? env: the
 * variables expected; two sets that lead to the same folders are the same. Pure.
 */
export function codexServerMatches(output: string, [command, ...args]: string[], env: CodexEnv, platform: Platform, home: string): boolean {
  try {
    const { transport, tool_timeout_sec: timeout, enabled } = JSON.parse(output) as {
      transport: { command?: string; args?: string[]; env?: CodexEnv | null };
      tool_timeout_sec: number | null;
      enabled?: boolean;
    };
    const key = (parts: unknown) => (platform === "win32" ? JSON.stringify(parts).toLowerCase() : JSON.stringify(parts));
    const folders = (e: CodexEnv) => [pathsFor(platform, e, home), e.CODEX_HOME || null];
    return (
      enabled !== false &&
      (timeout ?? 0) >= CODEX_TOOL_TIMEOUT_SEC &&
      key([transport.command, transport.args, folders(transport.env ?? {})]) === key([command, args, folders(env)])
    );
  } catch {
    return false;
  }
}

/** The table of our server, as config.toml gets it. Every JSON string is a TOML string. Pure. */
export function codexTable([command, ...args]: string[], env: CodexEnv): string {
  const variables = Object.entries(env).flatMap(([name, value]) => (value ? [`${name} = ${JSON.stringify(value)}\n`] : []));
  return (
    `[mcp_servers.markspot]\ntool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n` +
    (variables.length > 0 ? `\n[mcp_servers.markspot.env]\n${variables.join("")}` : "")
  );
}

/** toml without the block that install added to it, to the byte; null if it is not there as it was written. Pure. */
export function withoutBlock(toml: string, block: string): string | null {
  const [before, after, more] = toml.split(block);
  if (before === undefined || after === undefined || more !== undefined) return null;
  // A key added right after the block is in our table: without the block, it would fall into the table before.
  if (/^(?:[ \t]*(?:#.*)?\r?\n)*[ \t]*[^\s#[]/.test(after)) return null;
  // The first line break of the block can end the person's last line: keep it if they wrote something after.
  return before + (after && before && !before.endsWith("\n") ? "\n" : "") + after;
}

/**
 * What config.toml says of our server, whatever the order, the spaces and the empty lines: each line with its table.
 * A comment or a table under ours counts, because the person may have written it, and so do the comments just above
 * our table and on its line: Codex takes them away with it. A server written in any other way (dotted keys, inline
 * table) has no "[mcp_servers.markspot]" here. Pure.
 */
export function codexSettings(toml: string): string[] {
  const found: string[] = [];
  let table = "";
  let above: string[] = [];
  // A text on several lines can hold what looks like a table: it counts as one value. Quotes in a comment open nothing.
  const texts = /"""(?:\\[^]|[^\\])*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*/g;
  for (const line of toml.replace(texts, (text) => (/^(?:"""|''')/.test(text) ? '""' : text)).split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    const [, header, comment = ""] = /^\[\[?(.*?)\]\]?\s*(#.*)?$/.exec(text) ?? [];
    if (header !== undefined) table = header.replace(/[\s"']/g, "");
    if (table === "mcp_servers.markspot" || table.startsWith("mcp_servers.markspot.")) found.push(...(header === undefined ? [`${table} ${text.replace(/\s*=\s*/, "=")}`] : [...above, `[${table}]${comment}`]));
    above = text.startsWith("#") ? [...above, text] : [];
  }
  return found.sort();
}

/**
 * What install changed for the agents, so that only this is taken back, even after a change of CODEX_HOME or --agent,
 * or after an uninstall that could not finish. Next to the key: the notes folder can be shared, and whoever writes
 * this file chooses what uninstall removes. The file goes away once everything is taken back.
 */
interface AgentRecord {
  /** The block added to Codex's config.toml, the folder of that file, and whether install created it. */
  server?: { home: string; block: string; command: string[]; created: boolean };
  /** The exact target of the link to the skill of Codex, and the first folder created for it. */
  skill?: { target: string; created?: string };
  /** Claude Code could not be removed: its profile and the steps that failed, the only ones of the next try. */
  claude?: { configDir?: string; steps: string[] };
}
const AGENT_RECORD = agentRecordOf(KEY_FILE);

async function agentRecord(): Promise<AgentRecord> {
  const info = await lstat(AGENT_RECORD).catch(absent);
  if (!info) return {};
  try {
    // Ours only: a file that someone else can write is not believed.
    if (!info.isFile() || (PLATFORM !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0))) throw new Error("not ours");
    return JSON.parse(await readFile(AGENT_RECORD, "utf8")) as AgentRecord;
  } catch {
    throw new Error(`${AGENT_RECORD} cannot be read or trusted: it says what Markspot added to the agents. Check it, then remove it by hand`);
  }
}

async function recordAgents(change: { [K in keyof AgentRecord]: AgentRecord[K] | undefined }): Promise<void> {
  const record = { ...(await agentRecord()), ...change };
  if (!record.server && !record.skill && !record.claude) return rm(AGENT_RECORD, { force: true });
  await writePrivate(AGENT_RECORD, JSON.stringify(record, null, 2) + "\n");
}

/** The agents with something of ours left to take back, and the Claude Code profile of a removal that failed. */
export async function agentsLeft(): Promise<{ agents: InstallAgent[]; claudeConfigDir?: string }> {
  const { server, skill, claude } = await agentRecord();
  const agents = INSTALL_AGENTS.filter((agent) => (agent === "claude" ? claude : server || skill));
  return { agents, ...(claude?.configDir ? { claudeConfigDir: claude.configDir } : {}) };
}

const codex = (home: string, args: string[]) => runAgent("codex", { CODEX_HOME: home === codexHomeOf(undefined) ? undefined : home }, args);
const codexServer = (home: string) => codex(home, ["mcp", "get", "markspot", "--json"]);

/** Takes back the server that install added. Returns why, if it leaves a server there. */
async function removeCodexServer(): Promise<string | void> {
  const { server } = await agentRecord();
  if (!server) return;
  const file = join(server.home, "config.toml");
  const toml = await readExisting(file);
  // Without our block, a table of ours that is left holds settings of the person: it must not stay without its server.
  const cut = toml === null ? null : withoutBlock(toml, server.block);
  const clean = cut !== null && codexSettings(cut).length === 0 ? cut : null;
  let kept: string | undefined;
  if (clean === "" && server.created) await rm(file);
  else if (clean !== null) await writeFile(file, clean); // keeps a linked file (dotfiles)
  else if (toml !== null) {
    // Changed since: by the person, or by Codex when it wrote the file again. Codex says what is there now.
    const byHand = `remove [mcp_servers.markspot] from ${file} by hand`;
    const now = await codexServer(server.home);
    if (now.missing) throw new Error(`Codex CLI not found in PATH; ${byHand}`);
    if (now.ok) {
      // Only our table, line for line, may go: any other line is the person's, and any other way to write it is not read here.
      const [lines, written] = [codexSettings(toml), codexSettings(server.block)];
      const personal = !lines.includes("[mcp_servers.markspot]") || lines.some((line) => !written.includes(line));
      const { transport } = JSON.parse(now.out) as { transport: { command?: string; args?: string[] } };
      if (JSON.stringify([transport.command, ...(transport.args ?? [])]) !== JSON.stringify(server.command)) kept = `${file} now has another server named markspot`;
      else if (personal) throw new Error(`the table of markspot has settings or comments that Markspot did not write, or that it cannot check; keep them elsewhere, then ${byHand}`);
      else if (!(await codex(server.home, ["mcp", "remove", "markspot"])).ok) throw new Error(`codex mcp remove failed; ${byHand}`);
    } else if (/^\s*["']?markspot["']?\s*[.=]|^[^#\n]*mcp_servers.*markspot/m.test(toml)) throw new Error(`codex mcp get failed; ${byHand}`);
  }
  await recordAgents({ server: undefined });
  return kept;
}

function codexSteps(ctx: Context): InstallStep[] {
  const home = codexHomeOf(ctx.codexHome);
  const configFile = join(home, "config.toml");
  const skills = join(HOME, ".agents", "skills");
  const skillLink = join(skills, "markspot");
  const command = [ctx.nodePath, ctx.cliPath, "mcp", "--agent", "codex"];
  const env: CodexEnv = { ...Object.fromEntries(CODEX_ENV.map((name) => [name, process.env[name]])), CODEX_HOME: ctx.codexHome };
  const matches = (out: string) => codexServerMatches(out, command, env, PLATFORM, HOME);
  const linked = () => linkTarget(skillLink);
  return [
    {
      name: `MCP server in Codex (${configFile})`,
      satisfied: async () => {
        const { server } = await agentRecord();
        return (!server || server.home === home) && matches((await codexServer(home)).out);
      },
      apply: async () => {
        if ((await codexServer(home)).missing) throw new Error("Codex CLI not found in PATH; install Codex, then run markspot install again");
        await removeCodexServer(); // an earlier version of it, or the one in another CODEX_HOME
        const found = await codexServer(home);
        if (matches(found.out)) return; // the person's own: it is not recorded, so it stays
        if (found.ok) throw new Error(`${configFile} already has an MCP server named markspot that Markspot did not add; rename or remove it first`);
        const toml = await readExisting(configFile);
        const block = (!toml ? "" : toml.endsWith("\n") ? "\n" : "\n\n") + codexTable(command, env);
        await recordAgents({ server: { home, block, command, created: toml === null } });
        await mkdir(home, { recursive: true });
        await writeFile(configFile, (toml ?? "") + block, { mode: 0o600 });
        if (matches((await codexServer(home)).out)) return;
        await removeCodexServer();
        throw new Error(`Codex does not read the server that Markspot adds to ${configFile}; the file is back as it was. Check it with: codex mcp list`);
      },
      revert: async () => {
        const { server } = await agentRecord();
        const kept = await removeCodexServer();
        if (kept || server) return kept;
        if ((await codexServer(home)).ok) return `${configFile} has a server that Markspot did not add`;
      },
    },
    {
      name: `skill (${skillLink})`,
      satisfied: () => linked().then((target) => target === ctx.skillDir, () => false),
      apply: async () => {
        const { skill } = await agentRecord();
        if (skill && (await linked()) === skill.target) await unlink(skillLink);
        if (await lstat(skillLink).catch(absent)) throw new Error(`${skillLink} exists and Markspot did not make it; move it away first`);
        const created = (await mkdir(skills, { recursive: true })) ?? skill?.created;
        await recordAgents({ skill: { target: ctx.skillDir, ...(created ? { created } : {}) } });
        await symlink(ctx.skillDir, skillLink, "junction");
      },
      revert: async () => {
        const { skill } = await agentRecord();
        const ours = skill !== undefined && (await linked()) === skill.target;
        if (ours) await unlink(skillLink);
        // Only the folders that install created, and only empty.
        for (const dir of [skills, dirname(skills)]) if (skill?.created && dir.startsWith(skill.created)) await rmdir(dir).catch(() => undefined);
        await recordAgents({ skill: undefined });
        if (!ours && (await lstat(skillLink).catch(absent))) return "Markspot did not make it";
      },
    },
  ];
}

type Log = (line: string) => void;

/** open: show the store page for the step that needs a click, once everything else is in place. */
export async function install(ctx: Context, log: Log, open: boolean): Promise<void> {
  // The settings first, with the agents to remove: whatever fails after, the next install knows them.
  if (ctx.removedAgents?.length) await installSteps(ctx)[0]!.apply();
  const left = await removeAgents(ctx.removedAgents ?? [], ctx, log);
  await applySteps({ ...ctx, removedAgents: left }, log, open);
  if (left.length > 0) throw new Error(`not everything could be removed from ${left.map((a) => AGENT_LABELS[a]).join(" and ")} (see "skipped" above); then run markspot install again`);
}

async function applySteps(ctx: Context, log: Log, open: boolean): Promise<void> {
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

/** Returns the names of the steps that could not be undone. */
async function revertAll(steps: InstallStep[], log: Log): Promise<string[]> {
  const failed: string[] = [];
  for (const step of steps.reverse()) {
    try {
      const kept = await step.revert();
      log(kept ? `kept     ${step.name}: ${kept}` : `removed  ${step.name}`);
    } catch (error) {
      failed.push(step.name);
      log(`skipped  ${step.name}: ${(error as Error).message}`);
    }
  }
  return failed;
}

/** Takes the agents away. Returns those that keep something of ours; the record names them for the next try. */
async function removeAgents(agents: InstallAgent[], ctx: Context, log: Log): Promise<InstallAgent[]> {
  // Codex: its record already says, step by step, what is left. Claude Code: what was undone may be the person's since.
  const again = (await agentRecord()).claude?.steps;
  const left: InstallAgent[] = [];
  let claude: AgentRecord["claude"];
  for (const agent of agents) {
    const steps = AGENT_STEPS[agent](ctx).filter((step) => agent !== "claude" || !again || again.includes(step.name));
    const failed = await revertAll(steps, log);
    if (failed.length === 0) continue;
    left.push(agent);
    if (agent === "claude") claude = { ...(ctx.claudeConfigDir ? { configDir: ctx.claudeConfigDir } : {}), steps: failed };
  }
  await recordAgents({ claude });
  return left;
}

/** Returns false if something of ours stays in an agent or in the keychain: its record stays too, and the next uninstall tries only that again. */
export async function uninstall(ctx: Context, log: Log): Promise<boolean> {
  const left = await removeAgents([...(ctx.removedAgents ?? []), ...[...ctx.agents].reverse()], ctx, log);
  await revertAll([...browserSteps(ctx), oldLaunchersStep(PATHS.dataDir)], log);
  const forgotten = await removeLinearKey(ticketsDirOf(PATHS.keyFile), systemKeychain(), log);
  await removeLeftovers(PATHS, ctx.dataDir, log);
  return left.length === 0 && forgotten;
}

/** The key that `markspot linear login` put in the system's keychain. Without a login here, the keychain is left alone. */
export async function removeLinearKey(ticketsDir: string, keychain: Keychain, log: Log): Promise<boolean> {
  if (!(await linearKeyKept(ticketsDir))) return true;
  try {
    await forgetLinearKey(ticketsDir, keychain);
    log("removed  Linear key");
    return true;
  } catch (error) {
    log(`skipped  Linear key: ${(error as Error).message}. It may still be there: run markspot uninstall again, or remove "com.markspot.linear" from the keychain by hand`);
    return false;
  }
}

/**
 * After the steps: the notes, the consumed dispatches, the sites that follow their tickets and Markspot's folders.
 * A notes folder chosen with --data-dir may be used by another computer: it stays.
 * The configuration folder and the key's folder are only removed when empty, because on Linux
 * the configuration folder can hold other files (the extension's private key).
 */
export async function removeLeftovers(paths: Paths, customDataDir: string | undefined, log: Log): Promise<void> {
  const tickets = ticketsDirOf(paths.keyFile);
  // Not all of tickets/: it still says that a Linear key is in the keychain, if that key could not be removed.
  for (const dir of [paths.dataDir, consumedDirOf(paths.keyFile), ...["sites", "links", "tries"].map((name) => join(tickets, name))]) {
    if (!(await exists(dir))) continue;
    try {
      await rm(dir, { recursive: true, force: true });
      log(`removed  ${dir}`);
    } catch (error) {
      log(`skipped  ${dir}: ${(error as Error).message}`);
    }
  }
  for (const dir of [binDirOf(paths.keyFile), tickets, dirname(paths.keyFile), paths.configDir]) {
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
  for (const agent of ctx.removedAgents ?? []) {
    healthy = false;
    log(`failed   ${removalOf(agent)}`);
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
