// Run: npm run build && node --test tests/smoke-install.ts
// install, then the check of the program started by the browser, with a fake claude command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// Keeps the registration in the profile it receives, like Claude Code. The plugins are in plugins.json.
const FAKE_CLAUDE = `#!/bin/sh
f="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/mcp"
case "$2" in
  list) [ -f "$HOME/plugins.json" ] && cat "$HOME/plugins.json" ;;
  get) [ -f "$f" ] && cat "$f" ;;
  add) mkdir -p "$(dirname "$f")"; printf '  Command: %s\\n  Args: %s %s\\n' "$7" "$8" "$9" > "$f" ;;
  remove) rm -f "$f" ;;
esac
`;

async function program(home: string, name: string, script: string): Promise<void> {
  await mkdir(join(home, "bin"), { recursive: true });
  await writeFile(join(home, "bin", name), script);
  await chmod(join(home, "bin", name), 0o755);
}

test("install follows CLAUDE_CONFIG_DIR and the checks remember it", { skip: process.platform === "win32" }, async () => {
  const home = await mkdtemp(join(tmpdir(), "markspot-profile-"));
  try {
    const profile = join(home, "profile-2");
    await program(home, "claude", FAKE_CLAUDE);
    const { CLAUDE_CONFIG_DIR: _mine, ...inherited } = process.env;
    const env = { ...inherited, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "share"), PATH: `${join(home, "bin")}:/usr/bin:/bin` };
    const markspot = (command: string, extra: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [resolve("dist/cli.js"), command, ...(command === "install" ? ["--browser", "chrome", "--no-shell", "--no-open"] : [])], { env: { ...env, ...extra }, encoding: "utf8" }).stdout;

    const installed = markspot("install", { CLAUDE_CONFIG_DIR: profile });
    assert.match(installed, /applied {2}skill \(.*profile-2/, installed);
    assert.ok((await lstat(join(profile, "skills", "markspot"))).isSymbolicLink());
    assert.match(await readFile(join(profile, "mcp"), "utf8"), /cli\.js mcp/);
    await assert.rejects(lstat(join(home, ".claude")), "the default profile is left alone");

    // Without the variable, like the program started by the browser.
    assert.match(markspot("doctor"), /ok {7}MCP server[^\n]*\n(.*\n)*ok {7}skill \(.*profile-2/);

    // Two profiles: each uninstall undoes its own, the last one installed then the terminal's.
    const other = { CLAUDE_CONFIG_DIR: join(home, "profile-3") };
    markspot("install", other);
    markspot("uninstall");
    await assert.rejects(lstat(join(home, "profile-3", "skills", "markspot")));
    await assert.rejects(lstat(join(home, "profile-3", "mcp")));
    assert.ok(await lstat(join(profile, "mcp")), "the other profile waits for its own uninstall");
    markspot("uninstall", { CLAUDE_CONFIG_DIR: profile });
    await assert.rejects(lstat(join(profile, "skills", "markspot")));
    await assert.rejects(lstat(join(profile, "mcp")));

    // An install from a terminal without the variable targets the default profile.
    assert.match(markspot("install"), /applied {2}skill \(.*\.claude\/skills/);
    assert.match(markspot("doctor"), /ok {7}skill \(.*\.claude\/skills/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

const STORE = "https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie";
const TO_DO = `to do    extension in the browser: add Markspot from the Chrome Web Store: ${STORE} `;
/** Notes the address. The extension then connects, like after a click on "Add to Chrome". */
const OPENS = '#!/bin/sh\necho "$1" >> "$HOME/opened"\n';
const CONNECTS = `${OPENS}(sleep 0.3; mkdir -p "$XDG_DATA_HOME/markspot"; echo '{"at":"now"}' > "$XDG_DATA_HOME/markspot/host-status.json") &\n`;

type Markspot = (...args: string[]) => { code: number | null; out: string; ms: number };

/** A computer with a screen, where only the programs given here exist. */
async function computer(use: (home: string, install: Markspot, doctor: Markspot) => Promise<void>, xdgOpen?: string, extra: NodeJS.ProcessEnv = {}): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "markspot-open-"));
  try {
    await program(home, "claude", FAKE_CLAUDE);
    for (const tool of ["cat", "mkdir", "dirname", "rm", "sleep"]) await symlink(`/bin/${tool}`, join(home, "bin", tool));
    if (xdgOpen) await program(home, "xdg-open", xdgOpen);
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "share"), PATH: join(home, "bin"), DISPLAY: ":99", ...extra };
    const markspot = (...command: string[]): Markspot => (...args) => {
      const start = Date.now();
      const { status, stdout, stderr } = spawnSync(process.execPath, [resolve("dist/cli.js"), ...command, ...args], { env, encoding: "utf8" });
      return { code: status, out: stdout + stderr, ms: Date.now() - start };
    };
    await use(home, markspot("install", "--browser", "chrome", "--no-shell"), markspot("doctor"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
const opened = (home: string) => readFile(join(home, "opened"), "utf8").catch(() => "");
const linuxOnly = { skip: process.platform !== "linux" };

test("install opens the store page once everything else is in place, then sees the extension connect", linuxOnly, () =>
  computer(async (home, install) => {
    const first = install();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /applied {2}MCP server[^]*applied {2}skill[^]*opened {3}[^\n]*"Add to Chrome"[^]*\nok {7}Extension connected\n$/);
    assert.ok(first.out.includes(STORE), "the address, if another browser opened");
    assert.doesNotMatch(first.out, /to do/);
    assert.equal(await opened(home), `${STORE}\n`);

    const again = install();
    assert.match(again.out, /ok {7}extension in the browser\n/);
    assert.equal(await opened(home), `${STORE}\n`, "already connected: nothing opens");
    assert.doesNotMatch(await readFile(join(home, ".config", "markspot", "config.json"), "utf8"), /open/, "the choice is not kept");
  }, CONNECTS));

test("--no-open, CI and a computer without a screen open nothing, wait for nothing and keep the to do line in its place", linuxOnly, async () => {
  for (const [args, extra] of [[["--no-open"], {}], [[], { CI: "true" }], [[], { CI: "" }], [[], { DISPLAY: "" }]] as const) {
    // The full wait: install must not reach it.
    await computer(async (home, install) => {
      const { code, out, ms } = install(...args);
      assert.equal(code, 0, out);
      assert.ok(out.includes(`${TO_DO}(for a beta from npm: in chrome://extensions, turn on developer mode, click "Load unpacked" and choose `), out);
      assert.ok(out.indexOf("to do") < out.indexOf("MCP server"), out);
      assert.doesNotMatch(out, /opened|waiting|connected/);
      assert.equal(await opened(home), "");
      assert.ok(ms < 30_000, `${ms} ms`);
    }, OPENS, extra);
  }
});

test("a page that does not open, or a click that never comes, ends with the to do line and code 0", linuxOnly, async () => {
  const wait = { MARKSPOT_INSTALL_WAIT_MS: "200" };
  for (const [name, xdgOpen, page] of [["absent", undefined, false], ["failing", "#!/bin/sh\nexit 3\n", false], ["no click", OPENS, true]] as const) {
    await computer(async (_home, install) => {
      const { code, out } = install();
      assert.equal(code, 0, `${name}: ${out}`);
      assert.equal(out.trimEnd().split("\n").at(-1)!.startsWith(TO_DO), true, `${name}: ${out}`);
      assert.equal(/^opened/m.test(out), page, `${name}: ${out}`);
      assert.doesNotMatch(out, /Extension connected/, name);
    }, xdgOpen, wait);
  }
});

/** The browser is started for the first time: it creates its profile folder. */
const FIRST_START = `${OPENS}mkdir -p "$XDG_CONFIG_HOME/google-chrome"\n`;
const chrome = (home: string) => join(home, ".config", "google-chrome");
const manifest = (home: string) => readFile(join(chrome(home), "NativeMessagingHosts", "com.markspot.host.json"), "utf8");
const lateLines = (out: string) => out.match(/^applied {2}host manifest/gm)?.length ?? 0;

test("a browser started for the first time while install waits gets the host manifest", linuxOnly, async () => {
  const connectsLater = `${FIRST_START}(sleep 2; mkdir -p "$XDG_DATA_HOME/markspot"; echo '{"at":"now"}' > "$XDG_DATA_HOME/markspot/host-status.json") &\n`;
  await computer(async (home, install) => {
    const { code, out } = install();
    assert.equal(code, 0, out);
    assert.match(await manifest(home), /"allowed_origins"/);
    assert.equal(lateLines(out), 1, out);
    assert.match(out, /waiting[^]*applied {2}host manifest[^]*ok {7}Extension connected\n$/);
  }, connectsLater);

  // No click, or the page did not open: the manifest is still written before install ends.
  for (const xdgOpen of [FIRST_START, `${FIRST_START}exit 3\n`]) {
    await computer(async (home, install) => {
      const { code, out } = install();
      assert.equal(code, 0, out);
      assert.match(await manifest(home), /"allowed_origins"/);
      assert.equal(lateLines(out), 1, out);
    }, xdgOpen, { MARKSPOT_INSTALL_WAIT_MS: "0" });
  }

  await computer(async (home, install) => {
    const { out } = install();
    assert.equal(lateLines(out), 0, out);
    await assert.rejects(lstat(chrome(home)), "a browser that is not there gets no folder");
  }, CONNECTS);
});

test("install run again gives the store address, for an extension that was removed, and opens nothing", linuxOnly, () =>
  computer(async (home, install) => {
    const status = join(home, "share", "markspot", "host-status.json");
    install("--no-open");
    await mkdir(join(home, "share", "markspot"), { recursive: true });
    for (const [content, date] of [['{"at":"2026-12-24T10:00:00.000Z"}', /last connection: 2026-12-24T10:00:00\.000Z/], ['{"at":', null]] as const) {
      await writeFile(status, content);
      const { code, out } = install();
      assert.equal(code, 0, out);
      assert.match(out, /ok {7}extension in the browser\n {9}[^\n]*removed[^\n]*\n/);
      assert.ok(out.includes(STORE), out);
      if (date) assert.match(out, date);
      else assert.doesNotMatch(out, /last connection/);
      assert.equal(await opened(home), "");
    }
  }, OPENS));

test("doctor goes to the end with a damaged host-status.json", linuxOnly, () =>
  computer(async (home, install, doctor) => {
    install("--no-open");
    await mkdir(join(home, "share", "markspot"), { recursive: true });
    for (const content of ['{"at":"2026-', "", "null", "{}", '{"at":3}']) {
      await writeFile(join(home, "share", "markspot", "host-status.json"), content);
      const { code, out } = doctor();
      assert.equal(code, 0, `${content}: ${out}`);
      assert.match(out, /ok {7}notes folder/, content);
      assert.doesNotMatch(out, /last connection/, content);
    }
  }));

test("with the Claude Code plugin, install leaves no second server or skill, and puts them back without it", linuxOnly, () =>
  computer(async (home, install) => {
    const mcp = () => readFile(join(home, ".claude", "mcp"), "utf8");
    const skill = join(home, ".claude", "skills", "markspot");
    install("--no-open");
    assert.match(await mcp(), /cli\.js mcp/);
    assert.ok((await lstat(skill)).isSymbolicLink());

    await writeFile(join(home, "plugins.json"), JSON.stringify([{ id: "markspot@markspot", scope: "user", enabled: true }]));
    assert.match(install("--no-open").out, /applied {2}MCP server[^]*applied {2}skill/);
    assert.match(await mcp(), /Command: markspot\n {2}Args: mcp/);
    await assert.rejects(lstat(skill));
    assert.match(install("--no-open").out, /ok {7}MCP server[^]*ok {7}skill/, "nothing left to do");

    // A folder that is not our link stays.
    await mkdir(skill, { recursive: true });
    assert.match(install("--no-open").out, /ok {7}skill/);
    assert.ok((await lstat(skill)).isDirectory());
    await rm(skill, { recursive: true });

    await rm(join(home, "plugins.json"));
    install("--no-open");
    assert.match(await mcp(), /cli\.js mcp/);
    assert.ok((await lstat(skill)).isSymbolicLink());
  }));

/** Like codex-cli 0.180.0: get reads the server, remove takes its tables away and writes the file with \n only. */
const FAKE_CODEX = `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const home = process.env.CODEX_HOME || process.env.HOME + "/.codex";
const args = process.argv.slice(2);
appendFileSync(process.env.HOME + "/codex.log", args.join(" ") + "\\n");
let toml = "";
try { toml = readFileSync(home + "/config.toml", "utf8"); } catch {}
// Like the real one: dotted keys are the same server, and the comments above and on the line of a table go with it.
const table = /^markspot\\.command/m.test(toml) ? /(?:^markspot\\..*\\n)+/m : /\\n?(?:#.*\\n)*\\[mcp_servers\\.markspot\\].*\\n(?:(?!\\[).*\\n?)*(?:\\[mcp_servers\\.markspot\\.env\\]\\n(?:(?!\\[).*\\n?)*)?/;
const found = table.exec(toml.replace(/"""[^]*?"""/g, ""))?.[0];
if (!found || toml.includes("broken")) process.exit(1);
if (args[1] === "get") {
  const [server, variables = ""] = found.replace(/^markspot\\./gm, "").split("[mcp_servers.markspot.env]");
  const value = (name) => JSON.parse(new RegExp("^" + name + " = (.*)$", "m").exec(server)?.[1] ?? "null");
  const env = Object.fromEntries([...variables.matchAll(/^(\\w+) = (.*)$/gm)].map((m) => [m[1], JSON.parse(m[2])]));
  console.log(JSON.stringify({ name: "markspot", enabled: true, transport: { type: "stdio", command: value("command"), args: value("args"), env }, tool_timeout_sec: value("tool_timeout_sec") }));
} else if (args[1] === "remove") writeFileSync(home + "/config.toml", toml.replace(table, "").replaceAll("\\r\\n", "\\n"));
`;
const CODEX_TOML = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "foo" # keep\n';
const RECORD = [".config", "markspot", "agents.json"];
/** Codex wrote our table again, in another order: only its command can take it away. */
/** The same server and settings under [mcp_servers], in dotted keys. */
const dotted = (toml: string) => {
  const [before, table, env = ""] = toml.split(/^\[mcp_servers\.markspot(?:\.env)?\]\n/m);
  const keys = (lines: string, name: string) => lines.replace(/^(?=\w)/gm, name);
  return `${before}[mcp_servers]\n${keys(table!.trimEnd(), "markspot.")}\n${keys(env, "markspot.env.")}`;
};
const rewritten = (toml: string) => toml.replace(/(tool_timeout_sec = 660\n)(command = .*\n)/, "$2$1");

/** A computer with both agents. run gives all the output of a markspot command. */
const withCodex = (use: (home: string, run: (command: string, ...args: string[]) => string, env: NodeJS.ProcessEnv) => Promise<void>) =>
  computer(async (home) => {
    await program(home, "codex", FAKE_CODEX);
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(join(home, ".codex", "config.toml"), CODEX_TOML);
    const env = { HOME: home, SHELL: "/bin/bash", XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "share"), PATH: join(home, "bin") } as NodeJS.ProcessEnv;
    await use(home, (command, ...args) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [resolve("dist/cli.js"), command, ...(command === "install" ? ["--browser", "chrome", "--no-open"] : []), ...args], { env, encoding: "utf8" });
      return `${stdout}${stderr}exit ${status}\n`;
    }, env);
  });
const read = (...path: string[]) => readFile(join(...path), "utf8").catch(() => null);
const settings = (home: string) => read(home, ".config", "markspot", "config.json");
const codexToml = (home: string) => read(home, ".codex", "config.toml");
const isLink = async (...path: string[]) => (await lstat(join(...path)).catch(() => null))?.isSymbolicLink() ?? false;
const SKILL = [".agents", "skills", "markspot"];

test("without --agent, nothing changes: same config.json, Codex never run, no ~/.agents", linuxOnly, () =>
  withCodex(async (home, run) => {
    const out = run("install") + run("doctor");
    assert.equal(await settings(home), '{\n  "browsers": [\n    "chrome"\n  ]\n}\n');
    run("uninstall");
    assert.doesNotMatch(out, /codex/i);
    assert.equal(await read(home, "codex.log"), null);
    assert.equal(await codexToml(home), CODEX_TOML);
    await assert.rejects(lstat(join(home, ".agents")));
  }));

test("--agent claude,codex installs both, a second install changes nothing, uninstall gives Codex its files back", linuxOnly, () =>
  withCodex(async (home, run) => {
    await mkdir(join(home, ".agents", "skills", "mine"), { recursive: true });
    assert.match(run("install", "--agent", "claude,codex"), /applied {2}MCP server in Claude Code[^]*applied {2}MCP server in Codex[^]*applied {2}skill \(.*\.agents/);
    const toml = (await codexToml(home))!;
    assert.ok(toml.startsWith(CODEX_TOML));
    assert.match(toml, /\[mcp_servers\.markspot\]\ntool_timeout_sec = 660\ncommand = .*\nargs = \[.*cli\.js","mcp","--agent","codex"\]/);
    assert.match(toml, /XDG_CONFIG_HOME = .*\nXDG_DATA_HOME = /, "Codex does not pass them on");
    assert.match((await read(home, ...SKILL, "SKILL.md"))!, /### In Codex/, "the same skill as Claude Code");
    assert.deepEqual(JSON.parse((await settings(home))!).agents, ["claude", "codex"]);
    assert.match(run("doctor"), /ok {7}MCP server in Claude Code[^]*ok {7}MCP server in Codex[^]*ok {7}skill \(.*\.agents/);

    assert.doesNotMatch(run("install"), /applied|removed/, "the agents are kept");
    assert.equal(await codexToml(home), toml);
    await writeFile(join(home, ".codex", "config.toml"), toml.replace("tool_timeout_sec = 660\n", ""));
    assert.match(run("doctor"), /missing {2}MCP server in Codex/);
    assert.match(run("install"), /applied {2}MCP server in Codex/);
    assert.equal(await codexToml(home), toml, "the timeout is back");

    assert.match(run("uninstall"), /removed {2}skill[^]*removed {2}MCP server in Codex/);
    assert.equal(await codexToml(home), CODEX_TOML);
    assert.equal(await isLink(home, ...SKILL), false);
    assert.ok((await lstat(join(home, ".agents", "skills", "mine"))).isDirectory(), "the person's skills stay");
  }));

test("an agent left out of --agent is removed, and an agent that was never installed is not touched", linuxOnly, () =>
  withCodex(async (home, run) => {
    // Another program's server and skill under the same name, before any install.
    await mkdir(join(home, ".claude", "skills", "markspot"), { recursive: true });
    await writeFile(join(home, ".claude", "mcp"), "mine");
    assert.doesNotMatch(run("install", "--agent", "codex").replaceAll(resolve("."), ""), /Claude|claude/);
    assert.equal(await read(home, ".claude", "mcp"), "mine");
    assert.ok((await lstat(join(home, ".claude", "skills", "markspot"))).isDirectory());
    assert.equal(await read(home, ".bashrc"), null, "no claude function in the shell");
    await rm(join(home, ".claude"), { recursive: true });

    run("install", "--agent", "claude,codex");
    assert.match((await read(home, ".bashrc")) ?? "", /markspot/);
    assert.match(run("install", "--agent", "claude"), /removed {2}skill \(.*\.agents[^]*removed {2}MCP server in Codex/);
    assert.equal(await codexToml(home), CODEX_TOML);
    assert.equal(await isLink(home, ...SKILL), false);
    assert.equal(await settings(home), '{\n  "browsers": [\n    "chrome"\n  ]\n}\n');

    assert.match(run("install", "--agent", "codex"), /removed {2}MCP server in Claude Code[^]*removed {2}shell[^]*applied {2}MCP server in Codex/);
    assert.equal(await read(home, ".claude", "mcp"), null);
    assert.doesNotMatch((await read(home, ".bashrc")) ?? "", /markspot/);
  }));

test("a failed change of agent forgets nothing: each install tries again and says so, until it is done", linuxOnly, () =>
  withCodex(async (home, run) => {
    run("install");
    await rm(join(home, "bin", "codex"));
    assert.match(run("install", "--agent", "claude,codex"), /Codex CLI not found in PATH; install Codex[^]*exit 1/);
    await program(home, "codex", FAKE_CODEX);
    assert.match(run("install"), /applied {2}MCP server in Codex/, "the choice is kept");

    // Codex wrote the file again, then went away: its command is needed to know what is there.
    const toml = (await codexToml(home))!;
    await writeFile(join(home, ".codex", "config.toml"), rewritten(toml));
    assert.notEqual(rewritten(toml), toml);
    await rm(join(home, "bin", "codex"));
    for (const again of [["--agent", "claude"], []]) {
      assert.match(run("install", ...again), /skipped {2}MCP server in Codex[^\n]*by hand[^]*ok {7}MCP server in Claude Code[^]*not everything could be removed from Codex[^]*exit 1/);
      assert.deepEqual(JSON.parse((await settings(home))!).removedAgents, ["codex"]);
      assert.match(run("doctor"), /failed {3}removal from Codex[^]*exit 1/);
    }
    assert.match(run("uninstall"), /skipped {2}MCP server in Codex[^]*exit 1/);
    await program(home, "codex", FAKE_CODEX);
    assert.match(run("uninstall"), /removed {2}MCP server in Codex[^]*exit 0/, "even without config.json");
    assert.equal(await codexToml(home), CODEX_TOML);
    await assert.rejects(lstat(join(home, ".config", "markspot")), "nothing is left to remember");
  }));

test("Claude Code left out while its command fails: remembered too", linuxOnly, () =>
  withCodex(async (home, run) => {
    run("install");
    await rm(join(home, "bin", "claude"));
    await writeFile(join(home, ".claude.json"), '{"mcpServers":{"markspot":{}}}');
    for (const args of [["--agent", "codex"], []]) assert.match(run("install", ...args), /skipped {2}MCP server in Claude Code[^\n]*by hand[^]*not everything could be removed from Claude Code[^]*exit 1/);
    await writeFile(join(home, ".claude.json"), "{}");
    assert.match(run("install"), /removed {2}MCP server in Claude Code[^]*exit 0/);
    assert.equal(JSON.parse((await settings(home))!).removedAgents, undefined);
  }));

test("config.toml comes back to the byte: line endings, no last line break, a text that looks like our table, no file", linuxOnly, async () => {
  for (const mine of ['model = "x"', 'model = "x"\r\n# end\r\n', 'developer_instructions = """\n[mcp_servers.markspot]\n"""\nmodel = "x"\n', null]) {
    await withCodex(async (home, run) => {
      const file = join(home, ".codex", "config.toml");
      if (mine === null) await rm(join(home, ".codex"), { recursive: true });
      else await writeFile(file, mine);
      assert.match(run("install", "--agent", "codex"), /applied {2}MCP server in Codex/);
      assert.ok((await codexToml(home))!.startsWith(mine ?? ""), "only an addition at the end");
      assert.match(run("doctor"), /ok {7}MCP server in Codex/);
      run("uninstall");
      assert.equal(await codexToml(home), mine);
      await assert.rejects(lstat(join(home, ".agents")), "the folders that install created");
    });
  }
  await withCodex(async (home, run) => {
    await writeFile(join(home, ".codex", "config.toml"), "broken");
    assert.match(run("install", "--agent", "codex"), /Codex does not read the server[^]*exit 1/);
    assert.equal(await codexToml(home), "broken");
  });
});

test("a server that the person set up under our name is never replaced nor removed", linuxOnly, () =>
  withCodex(async (home, run) => {
    const file = join(home, ".codex", "config.toml");
    const theirs = `${CODEX_TOML}\n[mcp_servers.markspot]\ncommand = "mine"\nargs = ["mcp"]\n`;
    await writeFile(file, theirs);
    assert.match(run("install", "--agent", "codex"), /already has an MCP server named markspot that Markspot did not add[^]*exit 1/);
    assert.match(run("uninstall"), /kept {5}MCP server in Codex/);
    assert.equal(await codexToml(home), theirs);

    // The very server that install would add, but written by the person.
    await writeFile(file, CODEX_TOML);
    run("install", "--agent", "codex");
    const same = (await codexToml(home))!;
    run("uninstall");
    await writeFile(file, same);
    assert.match(run("install", "--agent", "codex"), /ok {7}MCP server in Codex/);
    assert.match(run("install", "--agent", "claude"), /kept {5}MCP server in Codex/);
    assert.equal(await codexToml(home), same);

    // Ours, then replaced by theirs.
    await writeFile(file, CODEX_TOML);
    run("install", "--agent", "codex");
    await writeFile(file, theirs);
    assert.match(run("uninstall"), /kept {5}MCP server in Codex[^]*exit 0/);
    assert.equal(await codexToml(home), theirs);
  }));

test("a link of the person stays, even to another folder markspot/skill, and ours is known by its exact target", linuxOnly, () =>
  withCodex(async (home, run) => {
    const link = join(home, ...SKILL);
    for (const target of [join(home, "src/markspot/skill"), "../../src/markspot/skill", null]) {
      if (target) {
        await mkdir(join(home, ".agents", "skills"), { recursive: true });
        await symlink(target, link);
      } else await mkdir(link, { recursive: true });
      assert.match(run("install", "--agent", "codex"), /exists and Markspot did not make it[^]*exit 1/);
      assert.match(run("uninstall"), /kept {5}skill/);
      if (target) assert.equal(await readlink(link), target);
      else assert.ok((await lstat(link)).isDirectory());
      await rm(link, { recursive: true });
    }
    run("install", "--agent", "codex");
    await rm(link);
    await symlink("../../src/markspot/skill", link);
    run("uninstall");
    assert.equal(await readlink(link), "../../src/markspot/skill", "replaced by the person after the install");
  }));

test("CODEX_HOME: remembered by every command, and a new one moves the server", linuxOnly, () =>
  withCodex(async (home, run, env) => {
    for (const wrong of ["gemini", "claude,", ""]) assert.match(run("install", "--agent", wrong), /unknown agent .*known: claude, codex/);
    assert.match(run("doctor", "--agent", "codex"), /--agent goes with markspot install/);
    assert.equal(await settings(home), null);

    const [a, b] = [join(home, "a"), join(home, "b")];
    const theirs = '[mcp_servers.markspot]\ncommand = "theirs"\nargs = []\n';
    await mkdir(b);
    await writeFile(join(b, "config.toml"), theirs);
    env.CODEX_HOME = a;
    run("install", "--agent", "codex");
    assert.match((await read(a, "config.toml"))!, /CODEX_HOME = .*\/a"/);
    delete env.CODEX_HOME;
    assert.match(run("doctor"), /ok {7}MCP server in Codex/, "without the variable, like the program started by the browser");
    assert.doesNotMatch(run("install"), /applied|removed/, "still in a");
    assert.equal(await codexToml(home), CODEX_TOML);
    env.CODEX_HOME = b;
    assert.match(run("doctor"), /ok {7}MCP server in Codex \(.*\/a\/config/, "doctor looks where it is installed");

    // A move, stopped by the server of the person in b, then to c, then back to the default folder.
    assert.match(run("install"), /did not add[^]*exit 1/);
    assert.equal(await read(b, "config.toml"), theirs);
    env.CODEX_HOME = join(home, "c");
    assert.match(run("install"), /applied {2}MCP server in Codex/);
    assert.equal(await read(a, "config.toml"), null);
    env.CODEX_HOME = join(home, ".codex");
    assert.match(run("install"), /applied {2}MCP server in Codex/);
    assert.equal(await read(home, "c", "config.toml"), null);
    env.CODEX_HOME = b;
    run("uninstall");
    assert.equal(await codexToml(home), CODEX_TOML);
    assert.equal(await read(b, "config.toml"), theirs);
  }));

test("a new notes folder reaches the server of Codex", linuxOnly, () =>
  withCodex(async (home, run, env) => {
    run("install", "--agent", "codex");
    env.XDG_DATA_HOME = join(home, "new");
    assert.match(run("doctor"), /missing {2}MCP server in Codex/);
    assert.match(run("install"), /applied {2}MCP server in Codex/);
    assert.match((await codexToml(home))!, /XDG_DATA_HOME = ".*\/new"/);
    assert.match(run("doctor"), /ok {7}MCP server in Codex/);
    run("uninstall");
    assert.equal(await codexToml(home), CODEX_TOML);
  }));

test("an uninstall of Codex that fails says so, and the next one tries only that: Claude Code was never installed", linuxOnly, () =>
  withCodex(async (home, run) => {
    const file = join(home, ".codex", "config.toml");
    run("install", "--agent", "codex");
    // Another program's server and skill under our name in Claude Code.
    await mkdir(join(home, ".claude", "skills", "markspot"), { recursive: true });
    await writeFile(join(home, ".claude", "mcp"), "mine");
    await writeFile(join(home, ".bashrc"), "# mine\n");
    await writeFile(file, rewritten((await codexToml(home))!));
    const left = await codexToml(home);
    await rm(join(home, "bin", "codex"));
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = run("uninstall");
      assert.match(out, /skipped {2}MCP server in Codex[^\n]*by hand[^]*exit 1/, `attempt ${attempt}`);
      assert.doesNotMatch(out, /Claude|claude/, `attempt ${attempt}`);
      assert.match(run("doctor"), /failed {3}removal from Codex[^]*exit 1/);
      assert.equal(await settings(home), null);
      assert.equal(await codexToml(home), left);
      assert.ok(await read(home, ...RECORD), "what is left is remembered");
    }
    await program(home, "codex", FAKE_CODEX);
    const done = run("uninstall");
    assert.match(done, /removed {2}MCP server in Codex[^]*exit 0/);
    assert.doesNotMatch(done, /Claude|claude/);
    assert.equal(await codexToml(home), CODEX_TOML);
    assert.equal(await read(home, ".claude", "mcp"), "mine");
    assert.ok((await lstat(join(home, ".claude", "skills", "markspot"))).isDirectory());
    assert.equal(await read(home, ".bashrc"), "# mine\n");
    await assert.rejects(lstat(join(home, ".config", "markspot")), "nothing is left to remember");
  }));

test("Claude Code left out and not removed: uninstall fails until it is, and keeps its profile", linuxOnly, () =>
  withCodex(async (home, run, env) => {
    const profile = join(home, "profile-2");
    env.CLAUDE_CONFIG_DIR = profile;
    run("install");
    delete env.CLAUDE_CONFIG_DIR;
    await rm(join(home, "bin", "claude"));
    await writeFile(join(profile, ".claude.json"), '{"mcpServers":{"markspot":{}}}');
    assert.match(run("install", "--agent", "codex"), /removed {2}skill \([^\n]*profile-2[^]*not everything could be removed from Claude Code[^]*exit 1/);
    // Between two tries, the person puts a skill and a shell function of their own under our names: only the failed step is tried again.
    const mine = join(profile, "skills", "markspot");
    await symlink(join(home, "my-skill"), mine);
    const untouched = async (out: string) => {
      assert.doesNotMatch(out, /skill \([^\n]*profile-2|shell/, out);
      assert.equal(await readlink(mine), join(home, "my-skill"));
    };
    await untouched(run("install"));
    const skipped = /skipped {2}MCP server in Claude Code[^\n]*profile-2[^\n]*by hand[^]*exit 1/;
    assert.match(run("uninstall"), /skipped {2}MCP server in Claude Code[^\n]*profile-2[^]*removed {2}MCP server in Codex[^]*exit 1/);
    assert.equal(await codexToml(home), CODEX_TOML, "Codex is done");
    assert.equal(await settings(home), null);
    const again = run("uninstall");
    assert.match(again, skipped, "without config.json, the profile is still known");
    assert.doesNotMatch(again, /Codex/);
    await untouched(again);
    assert.match(run("doctor"), /failed {3}removal from Claude Code[^]*exit 1/);
    // A new install tries again too, and forgets it once done.
    assert.match(run("install", "--agent", "codex"), skipped);
    await writeFile(join(profile, ".claude.json"), "{}");
    const done = run("uninstall");
    assert.match(done, /removed {2}MCP server in Claude Code[^]*exit 0/);
    await untouched(done);
    await assert.rejects(lstat(join(home, ".config", "markspot")));
  }));

test("a config.toml that cannot be read is neither emptied nor forgotten", linuxOnly, () =>
  withCodex(async (home, run) => {
    const file = join(home, ".codex", "config.toml");
    await chmod(file, 0o200);
    assert.match(run("install", "--agent", "codex"), /EACCES[^]*exit 1/);
    await chmod(file, 0o644);
    assert.equal(await codexToml(home), CODEX_TOML);
    assert.equal(await read(home, ...RECORD), null, "nothing was added");

    run("install", "--agent", "codex");
    const installed = await codexToml(home);
    await chmod(file, 0o200);
    assert.match(run("uninstall"), /skipped {2}MCP server in Codex[^\n]*EACCES[^]*exit 1/);
    await chmod(file, 0o644);
    assert.equal(await codexToml(home), installed);
    assert.match(run("uninstall"), /removed {2}MCP server in Codex[^]*exit 0/);
    assert.equal(await codexToml(home), CODEX_TOML);
  }));

test("a setting that the person added to our table is never lost: uninstall refuses, with or without Codex, until it is gone", linuxOnly, async () => {
  const changes: ((toml: string) => string)[] = [(toml) => `${toml}EXTRA = "1"\n`, (toml) => toml.replace("tool_timeout_sec = 660", 'default_tools_approval_mode = "approve"\ntool_timeout_sec = 660'), (toml) => `${toml}# mine\n\n[mcp_servers.markspot.tools.x]\napproval_mode = "approve"\n`,
    (toml) => `${dotted(toml)}markspot.env.EXTRA = "1"\n`,
    (toml) => toml.replace("[mcp_servers.markspot]", "[mcp_servers.markspot] # mine"),
    (toml) => rewritten(toml).replace("[mcp_servers.markspot]", "# mine\n[mcp_servers.markspot]"),
  ];
  for (const change of changes) {
    await withCodex(async (home, run) => {
      const file = join(home, ".codex", "config.toml");
      run("install", "--agent", "codex");
      const installed = (await codexToml(home))!;
      const added = change(installed);
      assert.notEqual(added, installed);
      await writeFile(file, added);
      for (const codex of [true, false, true]) {
        if (codex) await program(home, "codex", FAKE_CODEX);
        else await rm(join(home, "bin", "codex"));
        assert.match(run("uninstall"), codex ? /skipped {2}MCP server in Codex[^\n]*did not write[^\n]*by hand[^]*exit 1/ : /skipped {2}MCP server in Codex[^\n]*by hand[^]*exit 1/);
        assert.equal(await codexToml(home), added, "nothing is cut");
        assert.match((await read(home, ...RECORD)) ?? "", /"server"/, "and nothing is forgotten");
      }
      // The same settings, only laid out another way: Codex takes its table away.
      await writeFile(file, rewritten(installed));
      assert.match(run("uninstall"), /removed {2}MCP server in Codex[^]*exit 0/);
      assert.equal(await codexToml(home), CODEX_TOML);
    });
  }
});

test("a skills folder that cannot be read: the link is not forgotten, and leaves once the rights are back", linuxOnly, () =>
  withCodex(async (home, run) => {
    const skills = join(home, ".agents", "skills");
    await mkdir(join(skills, "mine"), { recursive: true });
    run("install", "--agent", "codex");
    for (const command of ["uninstall", "uninstall", "install"]) {
      await chmod(skills, 0o000);
      const out = run(command, ...(command === "install" ? ["--agent", "claude"] : []));
      await chmod(skills, 0o755);
      assert.match(out, /skipped {2}skill \([^\n]*\.agents[^\n]*EACCES[^]*exit 1/, command);
      assert.ok(await isLink(home, ...SKILL), "still there");
      assert.match((await read(home, ...RECORD)) ?? "", /"skill"/, "and still known");
    }
    assert.match(run("uninstall"), /removed {2}skill \([^\n]*\.agents[^]*exit 0/);
    assert.equal(await isLink(home, ...SKILL), false);
    assert.ok((await lstat(join(skills, "mine"))).isDirectory(), "the person's skills stay");
    assert.equal(await codexToml(home), CODEX_TOML);
  }));

test("a record that someone else can write is not believed: nothing is removed on its word", linuxOnly, () =>
  withCodex(async (home, run) => {
    run("install", "--agent", "codex");
    const installed = await codexToml(home);
    const record = join(home, ...RECORD);
    assert.equal((await lstat(record)).mode & 0o077, 0, "private");
    await chmod(record, 0o666);
    assert.match(run("uninstall"), /agents\.json cannot be read or trusted[^]*exit 1/);
    assert.equal(await codexToml(home), installed);
    assert.ok(await isLink(home, ...SKILL));
    await chmod(record, 0o600);
    assert.match(run("uninstall"), /exit 0/);
    assert.equal(await codexToml(home), CODEX_TOML);
  }));
