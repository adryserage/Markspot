// Point d'entrée du binaire `markspot`.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EXTENSION_ID, EXTENSION_ORIGIN, VERSION } from "../core/build.ts";
import type { AnnotationId } from "../core/model.ts";
import type { WaitListener } from "../mcp/wait-listener.ts";
import { runHost } from "../host/host.ts";
import { loadConfig, openAgentStore, openHostStore } from "../store/store.ts";
import { BROWSER_IDS, isBrowserId } from "./browsers.ts";
import { CLI_LAUNCHER, DEFAULT_SETTINGS, HOST_STATUS_FILE, doctor, install, readSettings, uninstall, type Context } from "./install.ts";
import { stableNodePath } from "./launcher.ts";
import { installStatus } from "./status.ts";

/** Trace de la dernière connexion de l'extension, lue par doctor quand il n'a pas de port de débogage. */
async function writeHostStatus(): Promise<void> {
  try {
    await mkdir(dirname(HOST_STATUS_FILE), { recursive: true });
    await writeFile(HOST_STATUS_FILE, JSON.stringify({ at: new Date().toISOString(), version: VERSION }) + "\n");
  } catch {
    // simple trace : son absence ne doit pas empêcher l'hôte de démarrer
  }
}

const USAGE = `markspot ${VERSION}

  markspot install [--browser chrome,brave|all] [--chrome-profile <dir>] [--cdp <url>] [--data-dir <dir>]
  markspot install --key-file <file>   use the dispatch key of your other machine
  markspot install --no-shell  do not add the claude function to the shell startup files (--shell: add it again)
  markspot launch [args…]      what that claude function runs: asks whether the session listens
                               to Markspot, then starts claude with the same args
  markspot key                 print this machine's dispatch key (keep it secret)
  markspot doctor
  markspot uninstall
  markspot mcp                 MCP server on stdio, started by Claude Code
  markspot claude [args…]      start Claude Code with the Markspot channel: "Send to Claude"
                               wakes the session up (research preview, asks for confirmation)
  markspot listen [--name <projet>] [--url <prefix>] [--timeout <s>]
                               wait for notes sent with "Send to Claude" (exit 0), or time out (exit 2)
  markspot link [--port <n>] [--url <https address>]
                               take the notes of a browser on another computer: shows a link to
                               paste in the extension's Setup page (works once, for 10 minutes)
  markspot host <origin>       started by the browser, not by hand
`;

interface Flags {
  "chrome-profile"?: string | undefined;
  cdp?: string | undefined;
  browser?: string | undefined;
  "data-dir"?: string | undefined;
  "key-file"?: string | undefined;
  "no-shell"?: boolean | undefined;
  shell?: boolean | undefined;
}

/** installing : le terminal décide du profil Claude Code, même sans la variable. Sinon, celui de l'installation. */
async function context(flags: Flags, installing = false): Promise<Context> {
  const saved = (await readSettings()) ?? DEFAULT_SETTINGS;
  const cliPath = fileURLToPath(import.meta.url);
  const browsers = flags.browser
    ? flags.browser === "all"
      ? [...BROWSER_IDS]
      : flags.browser.split(",").map((b) => b.trim())
    : saved.browsers;
  const unknown = browsers.filter((b) => !isBrowserId(b));
  if (unknown.length > 0) throw new Error(`unknown browser ${unknown.join(", ")}; known: ${BROWSER_IDS.join(", ")}, all`);
  const chromeProfile = flags["chrome-profile"] ?? saved.chromeProfile;
  const cdpUrl = flags.cdp ?? saved.cdpUrl;
  // Chemin absolu exigé : l'hôte démarre avec le dossier courant du navigateur.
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
  // --shell annule un --no-shell gardé dans config.json.
  const shell = flags["no-shell"] ? false : flags.shell ? undefined : saved.shell;
  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || (installing ? undefined : saved.claudeConfigDir);
  return {
    ...(importKey ? { importKey } : {}),
    ...(shell === false ? { shell: false as const } : {}),
    browsers: browsers.filter(isBrowserId),
    ...(chromeProfile ? { chromeProfile: resolve(chromeProfile) } : {}),
    ...(cdpUrl ? { cdpUrl } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(claudeConfigDir ? { claudeConfigDir: resolve(claudeConfigDir) } : {}),
    extensionId: EXTENSION_ID,
    extensionDir: join(dirname(cliPath), "..", "extension"),
    cliPath,
    nodePath: stableNodePath(process.execPath, existsSync),
    skillDir: join(dirname(cliPath), "..", "skill"),
  };
}

/** Pour la page « Installation » : le profil gardé, pas celui du terminal d'où le navigateur a pu partir. */
function statusContext(): Promise<Context> {
  delete process.env.CLAUDE_CONFIG_DIR;
  return context({});
}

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
        status: installStatus(config.dataDir, statusContext),
      });
    }
    case "mcp": {
      // Import différé : l'hôte, lancé par le navigateur, ne charge pas le SDK MCP.
      const [{ StdioServerTransport }, { createServer }, { startChannel }, { startWaitListener }, { actsWithoutAsking, keepsChannel, parentCommand }] = await Promise.all([
        import("@modelcontextprotocol/server/stdio"),
        import("../mcp/server.ts"),
        import("../mcp/channel.ts"),
        import("../mcp/wait-listener.ts"),
        import("./claude-command.ts"),
      ]);
      const config = await loadConfig();
      const store = await openAgentStore(config);
      // Posé par `markspot claude`, qui lance Claude Code avec le drapeau des canaux.
      const asked = process.env.MARKSPOT_CHANNEL === "1";
      const channel = asked && keepsChannel(parentCommand());
      const bypass = actsWithoutAsking();
      if (asked && !channel) {
        process.stderr.write("markspot: channel off, Claude Code restarted without its channel option (use markspot listen)\n");
      }
      // L'accusé de réception du canal : lié après coup, le canal démarre après le serveur.
      let seen: ((id?: AnnotationId) => void) | undefined;
      let dispatches: WaitListener | undefined;
      const server = createServer(store, VERSION, {
        listenCommand: CLI_LAUNCHER,
        channel,
        onActivity: (id) => seen?.(id),
        // Lié après coup, comme seen : l'écoute est créée une fois le serveur prêt.
        get dispatches() {
          return dispatches;
        },
        desktopSend: await store.desktopSend(),
      });
      // connect() et non serveStdio() : Claude Code n'accepte les canaux qu'avec l'ancienne
      // ouverture du protocole, que serveStdio ne propose pas.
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
      // Sans canal, l'outil d'attente fait l'écoute (une seule par processus).
      const waiter =
        !handle && config.dispatchKey && config.consumedDir
          ? startWaitListener({
              dataDir: config.dataDir,
              store,
              name: basename(process.cwd()),
              bypass,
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
        // Sortie explicite : stdin et les minuteries ne doivent pas garder le processus en vie.
        const close = () => void stopChannel().finally(() => process.exit(0));
        transport.onclose = close; // Claude Code ferme stdin à la fin de la session
        process.stdin.once("end", close);
        process.once("SIGINT", close);
        process.once("SIGTERM", close);
      });
    }
    case "claude": {
      // Lance Claude Code avec le canal Markspot : la session se réveille à « Envoyer à Claude ».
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
      // Sans shell : un chemin avec un espace reste un seul argument (voir claude-command.ts).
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
      const timeout = Number(values.timeout ?? 3600);
      if (!Number.isFinite(timeout) || timeout < 5) throw new Error("--timeout must be a number of seconds, 5 or more");
      // Nom du projet montré dans la page : par défaut le dossier de la session.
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
            // Déjà contrôlée par le serveur, à chaque requête.
            expectedOrigin: EXTENSION_ORIGIN,
            origin: EXTENSION_ORIGIN,
            version: VERSION,
            input,
            output,
            openStore: () => openHostStore(config),
            status: installStatus(config.dataDir, statusContext),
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
      // Lancé par la fonction `claude` qu'install ajoute au shell : rest passe tel quel à claude.
      const { launch } = await import("./launch.ts");
      return launch(rest);
    }
    case "key": {
      // La clé d'envoi de ce poste, à recopier une fois sur l'autre (install --key-file).
      const [{ readDispatchKey }, { KEY_FILE }] = await Promise.all([import("../store/dispatch.ts"), import("./install.ts")]);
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
          "data-dir": { type: "string" },
          "key-file": { type: "string" },
          "no-shell": { type: "boolean" },
          shell: { type: "boolean" },
        },
      });
      const ctx = await context(values, command === "install");
      // Windows cherche reg, pwsh et powershell d'abord dans le dossier courant : jamais ici.
      if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";
      if (command === "install" && /[\\/]_npx[\\/]/.test(ctx.cliPath)) {
        // npx garde le paquet dans un cache qu'il vide : les lanceurs pointeraient sur un fichier disparu.
        throw new Error("npx keeps this package in a temporary folder. Run: npm install -g markspot, then: markspot install");
      }
      if (command === "install") await install(ctx, log);
      if (command === "uninstall") await uninstall(ctx, log);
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
