// Run: npm run build && node --test tests/smoke-install.ts
// install, then the check of the program started by the browser, with a fake claude command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
