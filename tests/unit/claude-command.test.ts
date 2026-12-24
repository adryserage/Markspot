import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { actsWithoutAsking, bypassesPermissions, claudeCommand, cmdQuote, findClaude, keepsChannel, parentCommand, withPermissionMode, type Probe } from "../../src/cli/claude-command.ts";

const win = (files: string[], env: Probe["env"]): Probe => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return { platform: "win32", env, isFile: (p) => set.has(p.toLowerCase()) };
};

test("findClaude walks PATH in order, prefers .exe over .cmd in a folder, never the current folder", () => {
  const probe = win(["C:\\a\\claude.cmd", "C:\\a\\claude.exe", "C:\\b\\claude.exe", "claude.cmd"], {
    PATH: '.;relative\\bin;"C:\\a";C:\\b',
  });
  assert.equal(findClaude(probe), "C:\\a\\claude.exe");
  assert.equal(findClaude(win(["C:\\b\\claude.exe"], { PATH: "C:\\a;C:\\b" })), "C:\\b\\claude.exe");
  assert.equal(findClaude(win(["C:\\a\\claude.cmd"], { PATH: "C:\\a", PATHEXT: ".com;.cmd" })), "C:\\a\\claude.cmd");
});

test("findClaude falls back to the native install, then gives null", () => {
  const native = "C:\\Users\\Jean Dupont\\.local\\bin\\claude.exe";
  assert.equal(findClaude(win([native], { PATH: "C:\\Windows", USERPROFILE: "C:\\Users\\Jean Dupont" })), native);
  assert.equal(findClaude(win([], { PATH: "C:\\Windows", USERPROFILE: "C:\\Users\\x" })), null);
});

test("an .exe keeps its argv untouched, even with spaces", () => {
  const exe = "C:\\Users\\Jean Dupont\\.local\\bin\\claude.exe";
  const args = ["mcp", "add", "--", "C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Jean Dupont\\Markspot\\dist\\cli.js", "mcp"];
  assert.deepEqual(claudeCommand(args, win([exe], { USERPROFILE: "C:\\Users\\Jean Dupont" })), { file: exe, args, verbatim: false });
});

test("a .cmd goes through cmd.exe with every argument quoted", () => {
  const shim = "C:\\Users\\Jean Dupont\\AppData\\Roaming\\npm\\claude.cmd";
  const command = claudeCommand(["mcp", "add", "--", "C:\\Program Files\\nodejs\\node.exe", "C:\\a b\\cli.js", "mcp"], win([shim], { PATH: "C:\\Users\\Jean Dupont\\AppData\\Roaming\\npm", ComSpec: "C:\\Windows\\system32\\cmd.exe" }));
  assert.deepEqual(command, {
    file: "C:\\Windows\\system32\\cmd.exe",
    args: ["/d", "/s", "/v:off", "/c", `""${shim}" "mcp" "add" "--" "C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\cli.js" "mcp""`],
    verbatim: true,
  });
});

test("cmdQuote doubles a trailing backslash, keeps & and parentheses, refuses what cmd rewrites", () => {
  assert.equal(cmdQuote("C:\\dir\\"), '"C:\\dir\\\\"');
  assert.equal(cmdQuote("a & (b)"), '"a & (b)"');
  for (const bad of ['say "hi"', "100%", "wow!", "a\nb"]) assert.throws(() => cmdQuote(bad));
});

test("other systems run claude from PATH as before", () => {
  assert.deepEqual(claudeCommand(["--version"], { platform: "linux", env: {}, isFile: () => false }), {
    file: "claude",
    args: ["--version"],
    verbatim: false,
  });
});

test("markspot claude asks for permission by default, unless the person chose a mode", () => {
  assert.deepEqual(withPermissionMode(["--model", "haiku"]), ["--permission-mode", "default", "--model", "haiku"]);
  for (const own of [["--permission-mode", "plan"], ["--permission-mode=acceptEdits"], ["--dangerously-skip-permissions"]]) {
    assert.deepEqual(withPermissionMode(own), own);
  }
});

test("the channel is off when Claude Code restarted itself without the channel option", () => {
  assert.equal(keepsChannel("claude --dangerously-load-development-channels server:markspot --permission-mode default"), true);
  assert.equal(keepsChannel("/home/me/.local/bin/claude --allow-dangerously-skip-permissions --permission-mode bypassPermissions"), false);
  assert.equal(keepsChannel(null), true, "unknown command line: trust the variable");
  assert.equal(keepsChannel("node /home/me/claude-projects/markspot/tests/smoke-mcp.ts"), true, "not started by claude");
  assert.equal(keepsChannel("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --permission-mode plan"), false, "npm install");
});

test("parentCommand reads the real command line, and gives null on Windows", { skip: process.platform === "win32" }, () => {
  assert.match(parentCommand(undefined, process.pid) ?? "", /node/);
  assert.equal(parentCommand("win32"), null);
});

test("only the options that skip every permission question count as acting without asking", () => {
  for (const args of [["--dangerously-skip-permissions"], ["-c", "--permission-mode", "bypassPermissions"], ["--permission-mode=bypassPermissions"]]) {
    assert.equal(bypassesPermissions(args), true, args.join(" "));
  }
  for (const args of [[], ["--allow-dangerously-skip-permissions"], ["--permission-mode", "acceptEdits"], ["bypassPermissions"]]) {
    assert.equal(bypassesPermissions(args), false, args.join(" "));
  }
});

test("a program started by a shell of the session sees that the session acts without asking", { skip: process.platform === "win32" }, () => {
  assert.equal(actsWithoutAsking({ MARKSPOT_BYPASS: "1" }), true);
  assert.equal(actsWithoutAsking({ MARKSPOT_BYPASS: "0" }), false);
  const dir = mkdtempSync(join(tmpdir(), "markspot-claude-"));
  try {
    // Un faux « claude » (Node sous ce nom) lance un shell, qui lance le programme, comme pour markspot listen.
    const claude = join(dir, "claude");
    symlinkSync(process.execPath, claude);
    const program = `import(${JSON.stringify(resolve("src/cli/claude-command.ts"))}).then((m) => console.log(m.actsWithoutAsking({})))`;
    const shell = `require("node:child_process").spawnSync("sh", ["-c", '"$0" -e "$1"; exit 0', process.execPath, process.env.PROGRAM], { stdio: "inherit" })`;
    const run = (...options: string[]) =>
      spawnSync(claude, ["-e", shell, "--", ...options], { encoding: "utf8", env: { ...process.env, PROGRAM: program } }).stdout.trim();
    assert.equal(run("--dangerously-skip-permissions"), "true");
    // La session qui lance ces essais peut elle-même agir sans demander.
    assert.equal(run("--permission-mode", "default"), String(actsWithoutAsking({})));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
