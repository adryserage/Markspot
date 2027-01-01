import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CHANNEL_OPTION, actsWithoutAsking, bypassesPermissions, claudeCommand, cmdQuote, codexActsFreely, findClaude, keepsChannel, parentCommand, withPermissionMode, type Probe } from "../../src/cli/claude-command.ts";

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

test("codex is found the same way, but never in the native folder of claude", () => {
  const shim = "C:\\npm\\codex.cmd";
  const probe = win([shim, "C:\\npm\\claude.exe"], { PATH: "C:\\npm", USERPROFILE: "C:\\Users\\x" });
  assert.equal(findClaude(probe, "codex"), shim);
  assert.match(claudeCommand(["mcp", "list"], probe, "codex")!.args.at(-1)!, /codex\.cmd" "mcp" "list"/);
  assert.equal(findClaude(win(["C:\\Users\\x\\.local\\bin\\claude.exe"], { USERPROFILE: "C:\\Users\\x" }), "codex"), null);
  assert.equal(claudeCommand(["mcp"], { platform: "linux", env: {}, isFile: () => false }, "codex")?.file, "codex");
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

test("the channel option cannot take the words that follow it", () => {
  // The option of Claude Code takes every word up to the next option: a prompt after it was refused as a channel.
  assert.match(CHANNEL_OPTION, /^--dangerously-load-development-channels=server:markspot$/);
  assert.equal(keepsChannel(`claude ${CHANNEL_OPTION} fix the button`), true);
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
    // A fake "claude" (Node under that name) starts a shell, which starts the program, as for markspot listen.
    const claude = join(dir, "claude");
    symlinkSync(process.execPath, claude);
    const program = `import(${JSON.stringify(resolve("src/cli/claude-command.ts"))}).then((m) => console.log(m.actsWithoutAsking({})))`;
    const shell = `require("node:child_process").spawnSync("sh", ["-c", '"$0" -e "$1"; exit 0', process.execPath, process.env.PROGRAM], { stdio: "inherit" })`;
    const run = (...options: string[]) =>
      spawnSync(claude, ["-e", shell, "--", ...options], { encoding: "utf8", env: { ...process.env, PROGRAM: program } }).stdout.trim();
    assert.equal(run("--dangerously-skip-permissions"), "true");
    // The session that runs these tests may itself act without asking.
    assert.equal(run("--permission-mode", "default"), String(actsWithoutAsking({})));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex: every option and setting that removes the questions counts, the others do not", () => {
  for (const options of [
    "--dangerously-bypass-approvals-and-sandbox", "--yolo", "--approve-for-me",
    "-s danger-full-access", "--sandbox danger-full-access", "--sandbox=danger-full-access",
    "-a never", "--ask-for-approval never", "--ask-for-approval=never",
    '-c sandbox_mode="danger-full-access"', "-c approval_policy=never", "-capproval_policy=never", "-csandbox_mode=danger-full-access", "--config approval_policy='never'", '-c default_permissions=":danger-full-access"',
    '-c approval_policy="""never"""', '-c approval_policy="n\\u0065ver"', "-c approval_policy.granular.rules=false", "-c default_permissions=mine", // read as is, or not understood
    "exec fix it", "e fix it", "-m gpt exec", "app-server", // no one to ask, or options that the command line does not show
  ]) assert.equal(codexActsFreely(`/usr/bin/codex ${options}`, []), true, options);
  for (const options of ["", "-a on-request", "-s workspace-write", "--sandbox read-only", "-m gpt-5", "-c model=never", '-c approval_policy="on-request"', "-c sandbox_mode=read-only", "resume --last", "--dangerously-bypass-hook-trust"]) {
    assert.equal(codexActsFreely(`/usr/bin/codex ${options}`, []), false, options);
  }
  for (const toml of ['approval_policy = "never"', 'model = "x"\r\n"sandbox_mode" = \'danger-full-access\'\r\n', 'notify = [\n  "a"\n]\napproval_policy="never"', 'developer_instructions = """\n[Rules]\n"""\napproval_policy = "never"']) {
    assert.equal(codexActsFreely("codex", ["", toml]), true, toml);
  }
  // Every way to write a text in TOML, and what the check does not understand.
  for (const toml of [
    'approval_policy = """never"""', 'approval_policy = """\nnever"""', "approval_policy = '''never'''", 'sandbox_mode = """\r\ndanger-full-access"""',
    'approval_policy = "n\\u0065ver"', '"approval\\u005fpolicy" = "never"', "'approval_policy' = 'never'", 'approval_policy = "never" # "on-request"', '\uFEFFapproval_policy = "never"',
    'approval_policy = { granular = { rules = false } }', "approval_policy.granular.rules = false", "[approval_policy.granular]\nrules = false", 'x = [\n "]", # ]\n]\napproval_policy = "never"',
    'default_permissions = "mine"', 'approvals_reviewer = "auto_review"', "?",
  ]) assert.equal(codexActsFreely("codex", [toml]), true, toml);
  for (const toml of ['approval_policy = """on-request"""', "sandbox_mode = '''\nworkspace-write'''", 'approvals_reviewer = "user" # never', 'model = "x"\n\n[mcp_servers.a]\nargs = [\n  "[approval_policy.granular]",\n]\n', '"a b" = 1\ntui.theme = "x"\n']) {
    assert.equal(codexActsFreely("codex", [toml]), false, toml);
  }
  for (const toml of ['# approval_policy = "never"', 'approval_policy = "on-request"', '[profiles.x]\napproval_policy = "never"', 'developer_instructions = """\napproval_policy = "never"\n"""']) {
    assert.equal(codexActsFreely("codex", [toml]), false, toml);
  }
});

test("a server started by Codex reads its options and its config.toml; without a readable command line, it acts without asking", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "markspot-codex-"));
  try {
    const codex = join(dir, "codex");
    symlinkSync(process.execPath, codex);
    const home = join(dir, "home");
    mkdirSync(home);
    const program = `import(${JSON.stringify(resolve("src/cli/claude-command.ts"))}).then((m) => console.log(m.actsWithoutAsking({ CODEX_HOME: ${JSON.stringify(home)} }, process.ppid, process.env.AGENT)))`;
    const start = `require("node:child_process").spawnSync(process.env.NODE, ["-e", process.env.PROGRAM], { stdio: "inherit" })`;
    const run = (agent: string, ...options: string[]) =>
      spawnSync(codex, ["-e", start, "--", ...options], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE: process.execPath, PROGRAM: program, AGENT: agent } }).stdout.trim();
    // The session that runs these tests may itself act without asking.
    const outside = String(actsWithoutAsking({}));
    assert.equal(run("codex", "-a", "never"), "true");
    assert.equal(run("codex", "-a", "on-request"), outside);
    assert.equal(run("claude-code", "-a", "never"), outside, "the options of Codex change nothing for Claude Code");
    writeFileSync(join(home, "config.toml"), 'approval_policy = "never"\n');
    assert.equal(run("codex"), "true");
    assert.equal(actsWithoutAsking({}, 1, "codex"), true, "no parent to read, as on Windows");
    assert.equal(actsWithoutAsking({}, 1), false);
    assert.equal(actsWithoutAsking({ MARKSPOT_BYPASS: "0" }, 1, "codex"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
