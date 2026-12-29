// Entry point of the `markspot` binary.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EXTENSION_ID, EXTENSION_ORIGIN, VERSION } from "../core/build.ts";
import type { AnnotationId } from "../core/model.ts";
import { currentPlatform, ticketsDirOf } from "../core/paths.ts";
import type { WaitListener } from "../mcp/wait-listener.ts";
import { runHost } from "../host/host.ts";
import { systemKeychain } from "../host/keychain.ts";
import { runProgram, thisComputer } from "../host/program.ts";
import { createTickets } from "../host/tickets.ts";
import { loadConfig, openAgentStore, openHostStore, openTicketFiles, type HostStore, type StoreConfig } from "../store/store.ts";
import { BROWSER_IDS, isBrowserId } from "./browsers.ts";
import { CLI_LAUNCHER, DEFAULT_SETTINGS, HOST_STATUS_FILE, INSTALL_AGENTS, KEY_FILE, agentsLeft, doctor, install, installedAgents, isInstallAgent, readSettings, uninstall, type Context } from "./install.ts";
import { stableNodePath } from "./launcher.ts";
import { canOpen } from "./open-page.ts";
import { installStatus } from "./status.ts";

/** Records the extension's last connection, for doctor. */
async function writeHostStatus(): Promise<void> {
  try {
    await mkdir(dirname(HOST_STATUS_FILE), { recursive: true });
    await writeFile(HOST_STATUS_FILE, JSON.stringify({ at: new Date().toISOString(), version: VERSION }) + "\n");
  } catch {
    // just a trace: its absence must not keep the host from starting
  }
}

const USAGE = `markspot ${VERSION}

  markspot install [--browser chrome,brave|all] [--chrome-profile <dir>] [--cdp <url>] [--data-dir <dir>]
  markspot install --agent claude,codex   the agents that get your notes, all of them at each change:
                               one that is left out is removed (claude, unless you choose)
  markspot install --key-file <file>   use the dispatch key of your other machine
  markspot install --no-shell  do not add the claude function to the shell startup files (--shell: add it again)
  markspot install --no-open   do not open the store page of the extension (always so in CI or without a screen)
  markspot launch [args…]      what that claude function runs: asks whether the session listens
                               to Markspot, then starts claude with the same args
  markspot key                 print this machine's dispatch key (keep it secret)
  markspot doctor
  markspot uninstall
  markspot mcp [--agent codex] MCP server on stdio, started by Claude Code or Codex
  markspot claude [args…]      start Claude Code with the Markspot channel: "Send to Claude"
                               wakes the session up (research preview, asks for confirmation)
  markspot listen [--name <project>] [--url <prefix>] [--timeout <s>]
                               wait for notes sent with "Send to Claude" (exit 0), or time out (exit 2)
                               after an hour; never with the "Permanent listening" option
                               (exit 4: T3 Code already delivers them to this session)
  markspot link [--port <n>] [--url <https address>]
                               take the notes of a browser on another computer: shows a link to
                               paste in the extension's Setup page (works once, for 10 minutes)
  markspot linear login        keep a Linear API key in this system's keychain, to sync notes with Linear issues
  markspot linear logout       remove it
  markspot host <origin>       started by the browser, not by hand
`;

interface Flags {
  "chrome-profile"?: string | undefined;
  cdp?: string | undefined;
  browser?: string | undefined;
  agent?: string | undefined;
  "data-dir"?: string | undefined;
  "key-file"?: string | undefined;
  "no-shell"?: boolean | undefined;
  shell?: boolean | undefined;
}

/**
 * installing: the terminal decides the Claude Code profile, even without its variable. Otherwise, it is the one of the
 * installation. The Codex folder is always the one of the installation, unless install gets another CODEX_HOME: it moves there.
 */
async function context(flags: Flags, installing = false): Promise<Context> {
  const previous = await readSettings();
  const left = await agentsLeft();
  // Without settings, after an uninstall that could not finish: only what is left is tried again, no agent by default.
  const saved = previous ?? { ...DEFAULT_SETTINGS, ...(!installing && left.agents.length > 0 ? { agents: [] } : {}) };
  const cliPath = fileURLToPath(import.meta.url);
  const browsers = flags.browser
    ? flags.browser === "all"
      ? [...BROWSER_IDS]
      : flags.browser.split(",").map((b) => b.trim())
    : saved.browsers;
  const unknown = browsers.filter((b) => !isBrowserId(b));
  if (unknown.length > 0) throw new Error(`unknown browser ${unknown.join(", ")}; known: ${BROWSER_IDS.join(", ")}, all`);
  const agents = flags.agent === undefined ? saved.agents : [...new Set(flags.agent.split(",").map((a) => a.trim()))];
  const unknownAgents = agents.filter((a) => !isInstallAgent(a));
  if (unknownAgents.length > 0) throw new Error(`unknown agent ${unknownAgents.join(", ")}; known: ${INSTALL_AGENTS.join(", ")}`);
  // Left out now, or by an earlier install that could not remove everything.
  const toRemove = [...(installing && previous ? previous.agents : []), ...(saved.removedAgents ?? []), ...left.agents];
  const removedAgents = INSTALL_AGENTS.filter((a) => toRemove.includes(a) && !agents.includes(a));
  const chromeProfile = flags["chrome-profile"] ?? saved.chromeProfile;
  const cdpUrl = flags.cdp ?? saved.cdpUrl;
  // Absolute path required: the host starts with the browser's current folder.
  const dataDir = flags["data-dir"] ?? saved.dataDir;
  if (dataDir && !(process.platform === "win32" ? win32.isAbsolute(dataDir) : isAbsolute(dataDir))) {
    throw new Error(`--data-dir must be an absolute path (got ${dataDir})`);
  }
  let importKey: string | undefined;
  if (flags["key-file"]) {
    const { readDispatchKey } = await import("../store/dispatch.ts");
    const key = await readDispatchKey(resolve(flags["key-file"]));
    if (!key) throw new Error(`${flags["key-file"]} does not hold a Markspot dispatch key (markspot key prints it on the other machine)`);
    importKey = key.toString("base64");
  }
  // --shell cancels a --no-shell kept in config.json.
  const shell = flags["no-shell"] ? false : flags.shell ? undefined : saved.shell;
  // An agent that goes away is removed from where it was installed.
  const claudeConfigDir = removedAgents.includes("claude") ? (left.agents.includes("claude") ? left.claudeConfigDir : saved.claudeConfigDir) : process.env.CLAUDE_CONFIG_DIR || (installing ? undefined : saved.claudeConfigDir);
  const codexHome = (!installing && previous?.agents.includes("codex") ? undefined : process.env.CODEX_HOME) || saved.codexHome;
  return {
    ...(importKey ? { importKey } : {}),
    ...(shell === false ? { shell: false as const } : {}),
    browsers: browsers.filter(isBrowserId),
    agents: INSTALL_AGENTS.filter((a) => agents.includes(a)),
    removedAgents,
    ...(chromeProfile ? { chromeProfile: resolve(chromeProfile) } : {}),
    ...(cdpUrl ? { cdpUrl } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(claudeConfigDir ? { claudeConfigDir: resolve(claudeConfigDir) } : {}),
    ...(codexHome ? { codexHome: resolve(codexHome) } : {}),
    extensionId: EXTENSION_ID,
    extensionDir: join(dirname(cliPath), "..", "extension"),
    cliPath,
    nodePath: stableNodePath(process.execPath, existsSync),
    skillDir: join(dirname(cliPath), "..", "skill"),
  };
}

/** For the "Setup" page: the saved profiles, not those of the terminal the browser may have been started from. */
function statusContext(): Promise<Context> {
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  return context({});
}

const ticketsOf = (config: StoreConfig) => (store: HostStore) =>
  createTickets({ store, files: openTicketFiles(config, ticketsDirOf(KEY_FILE)), ticketsDir: ticketsDirOf(KEY_FILE), computer: thisComputer(), run: runProgram, request: fetch, keychain: systemKeychain() });

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const log = (line: string) => console.log(line);

  switch (command) {
    case "host": {
      if (rest[0] === EXTENSION_ORIGIN) await writeHostStatus();
      const config = await loadConfig();
      return runHost({
        expectedOrigin: EXTENSION_ORIGIN,
        origin: rest[0],
        version: VERSION,
        input: process.stdin,
        output: process.stdout,
        openStore: () => openHostStore(config),
        status: installStatus(config.dataDir, statusContext, installedAgents),
        agents: installedAgents,
        tickets: ticketsOf(config),
      });
    }
    case "mcp": {
      const { values } = parseArgs({ args: rest, strict: false, options: { agent: { type: "string" } } });
      if (values.agent !== undefined && !isInstallAgent(values.agent)) throw new Error(`--agent must be one of: ${INSTALL_AGENTS.join(", ")}`);
      const agent: { agent?: "codex" } = values.agent === "codex" ? { agent: "codex" } : {};
      // Deferred import: the host, started by the browser, does not load the MCP SDK.
      const [{ StdioServerTransport }, { createServer }, { startChannel }, { startWaitListener }, { actsWithoutAsking, keepsChannel, parentCommand }] = await Promise.all([
        import("@modelcontextprotocol/server/stdio"),
        import("../mcp/server.ts"),
        import("../mcp/channel.ts"),
        import("../mcp/wait-listener.ts"),
        import("./claude-command.ts"),
      ]);
      const config = await loadConfig();
      const store = await openAgentStore(config);
      // Set by `markspot claude` and `markspot launch`, which start Claude Code with the channels flag.
      const asked = process.env.MARKSPOT_CHANNEL === "1" && !agent.agent;
      const channel = asked && keepsChannel(parentCommand());
      const bypass = actsWithoutAsking(process.env, process.ppid, agent.agent);
      if (asked && !channel) {
        process.stderr.write("markspot: channel off, Claude Code restarted without its channel option (use markspot listen)\n");
      }
      // The channel's receipt: bound later, the channel starts after the server.
      let seen: ((id?: AnnotationId) => void) | undefined;
      let dispatches: WaitListener | undefined;
      const server = createServer(store, VERSION, {
        ...agent,
        listenCommand: CLI_LAUNCHER,
        channel,
        onActivity: (id) => seen?.(id),
        // Bound later, like seen: the listener is created once the server is ready.
        get dispatches() {
          return dispatches;
        },
        desktopSend: await store.desktopSend(),
      });
      // connect() and not serveStdio(): Claude Code only accepts channels with the old
      // protocol handshake, which serveStdio does not offer.
      const transport = new StdioServerTransport();
      await server.connect(transport);
      if (channel && !config.dispatchKey) {
        process.stderr.write("markspot: channel off, no dispatch key on this machine (run markspot install)\n");
      }
      const handle = channel && config.dispatchKey && config.consumedDir
        ? startChannel({
            auth: { key: config.dispatchKey, consumedDir: config.consumedDir },
            dataDir: config.dataDir,
            store,
            name: basename(process.cwd()),
            bypass,
            push: (content, meta) =>
              server.server.notification({ method: "notifications/claude/channel", params: { content, meta } }),
          })
        : null;
      seen = handle ? (id) => handle.seen(id) : undefined;
      // Without a channel, the wait tool does the listening (only one per process).
      const waiter =
        !handle && config.dispatchKey && config.consumedDir
          ? startWaitListener({
              dataDir: config.dataDir,
              store,
              name: basename(process.cwd()),
              bypass,
              ...agent,
              auth: { key: config.dispatchKey, consumedDir: config.consumedDir },
            })
          : null;
      dispatches = waiter ?? undefined;
      const stopChannel = async () => {
        await handle?.stop();
        await waiter?.stop();
      };
      process.stderr.write(`markspot ${VERSION} MCP server on stdio${channel ? ", channel on" : ""}\n`);
      return new Promise<number>(() => {
        // Explicit exit: stdin and the timers must not keep the process alive.
        const close = () => void stopChannel().finally(() => process.exit(0));
        transport.onclose = close; // Claude Code closes stdin at the end of the session
        process.stdin.once("end", close);
        process.once("SIGINT", close);
        process.once("SIGTERM", close);
      });
    }
    case "claude": {
      // Starts Claude Code with the Markspot channel: the session wakes up on "Send to Claude".
      const [{ spawn }, { bypassesPermissions, claudeCommand, realProbe, withPermissionMode }] = await Promise.all([
        import("node:child_process"),
        import("./claude-command.ts"),
      ]);
      const args = ["--dangerously-load-development-channels", "server:markspot", ...withPermissionMode(rest)];
      const command = claudeCommand(args, realProbe());
      if (!command) {
        process.stderr.write("markspot: Claude Code not found. Install it, then run markspot claude again.\n");
        return 1;
      }
      // Without a shell: a path with a space stays a single argument (see claude-command.ts).
      const child = spawn(command.file, command.args, {
        stdio: "inherit",
        windowsVerbatimArguments: command.verbatim,
        env: { ...process.env, MARKSPOT_CHANNEL: "1", MARKSPOT_BYPASS: bypassesPermissions(rest) ? "1" : "" },
      });
      return new Promise<number>((done) => {
        child.on("error", (error) => {
          process.stderr.write(`markspot: could not start claude (${error.message}). Is Claude Code installed and on PATH?\n`);
          done(1);
        });
        child.on("exit", (code) => done(code ?? 1));
      });
    }
    case "listen": {
      const { values } = parseArgs({
        args: rest,
        options: { url: { type: "string" }, timeout: { type: "string" }, name: { type: "string" } },
      });
      const { listen } = await import("./listen.ts");
      const timeout = values.timeout === undefined ? null : Number(values.timeout);
      if (timeout !== null && (!Number.isFinite(timeout) || timeout < 5)) throw new Error("--timeout must be a number of seconds, 5 or more");
      // Project name shown in the page: by default the folder of the session.
      const name = values.name ?? basename(process.cwd());
      return listen({ urlPrefix: values.url ?? "", timeoutSeconds: timeout, name });
    }
    case "link": {
      const { values } = parseArgs({ args: rest, options: { port: { type: "string" }, url: { type: "string" } } });
      const [{ startLinkServer }, { remoteOrigin }] = await Promise.all([import("../host/link-server.ts"), import("../core/remote-link.ts")]);
      const port = Number(values.port ?? 8737);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be a port number");
      const url = values.url === undefined ? null : remoteOrigin(values.url);
      if (values.url !== undefined && !url) throw new Error("--url must be an https address without a path, for example https://notes.example.com");
      const config = await loadConfig();
      const server = await startLinkServer({
        expectedOrigin: EXTENSION_ORIGIN,
        port,
        log: (line) => process.stderr.write(`markspot link: ${line}\n`),
        run: (input, output) =>
          runHost({
            // Already checked by the server, on every request.
            expectedOrigin: EXTENSION_ORIGIN,
            origin: EXTENSION_ORIGIN,
            version: VERSION,
            input,
            output,
            openStore: () => openHostStore(config),
            status: installStatus(config.dataDir, statusContext, installedAgents),
            agents: installedAgents,
            tickets: ticketsOf(config),
          }),
      }).catch((error: NodeJS.ErrnoException) => {
        throw error.code === "EADDRINUSE" ? new Error(`port ${port} is taken: stop the other markspot link, or add --port <n>`) : error;
      });
      log("Paste this link in the Setup page of the Markspot extension. It works once, for 10 minutes:\n");
      log(`  ${url ?? `http://127.0.0.1:${server.port}`}/#${server.token}\n`);
      if (!url) {
        log("Browser on another computer? Keep this running there first:\n");
        log(`  ssh -N -L ${server.port}:127.0.0.1:${server.port} <user>@<this computer>\n`);
      }
      process.once("SIGINT", server.close);
      process.once("SIGTERM", server.close);
      const code = await server.closed;
      if (code === 2) process.stderr.write("markspot link: the link was not used in 10 minutes, stopped\n");
      return code;
    }
    case "launch": {
      // Run by the `claude` function that install adds to the shell: rest goes to claude as is.
      const { launch } = await import("./launch.ts");
      return launch(rest);
    }
    case "linear": {
      if (rest.length !== 1 || (rest[0] !== "login" && rest[0] !== "logout")) throw new Error("use markspot linear login, or markspot linear logout");
      const { linearLogin, linearLogout } = await import("./linear.ts");
      const computer = { ticketsDir: ticketsDirOf(KEY_FILE), keychain: systemKeychain(), log };
      await (rest[0] === "login" ? linearLogin({ ...computer, input: process.stdin, output: process.stderr }) : linearLogout(computer));
      return 0;
    }
    case "key": {
      // The dispatch key of this computer, to copy once to the other one (install --key-file).
      const { readDispatchKey } = await import("../store/dispatch.ts");
      const key = await readDispatchKey(KEY_FILE);
      if (!key) {
        process.stderr.write(`markspot: no dispatch key in ${KEY_FILE}; run markspot install first\n`);
        return 1;
      }
      process.stdout.write(`${key.toString("base64")}\n`);
      return 0;
    }
    case "install":
    case "uninstall":
    case "doctor": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "chrome-profile": { type: "string" },
          cdp: { type: "string" },
          browser: { type: "string" },
          agent: { type: "string" },
          "data-dir": { type: "string" },
          "key-file": { type: "string" },
          "no-shell": { type: "boolean" },
          shell: { type: "boolean" },
          "no-open": { type: "boolean" },
        },
      });
      if (command !== "install" && values.agent !== undefined) throw new Error("--agent goes with markspot install");
      const ctx = await context(values, command === "install");
      // Windows looks for reg, pwsh and powershell in the current folder first: never here.
      if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";
      if (command === "install" && /[\\/]_npx[\\/]/.test(ctx.cliPath)) {
        // npx keeps the package in a cache that it empties: the launchers would point to a missing file.
        throw new Error("npx keeps this package in a temporary folder. Run: npm install -g markspot, then: markspot install");
      }
      if (command === "install") await install(ctx, log, !values["no-open"] && canOpen(currentPlatform(), process.env));
      if (command === "uninstall") return (await uninstall(ctx, log)) ? 0 : 1;
      if (command === "doctor") return (await doctor(ctx, log)) ? 0 : 1;
      return 0;
    }
    default:
      process.stderr.write(USAGE);
      return command === undefined || command === "--help" ? 0 : 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: Error) => {
    process.stderr.write(`markspot: ${error.message}\n`);
    process.exitCode = 1;
  },
);
