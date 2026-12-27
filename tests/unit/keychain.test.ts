import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { linearLogin, linearLogout, readSecret } from "../../src/cli/linear.ts";
import { isLinearKey, systemKeychain } from "../../src/host/keychain.ts";
import { findProgram, runProgram, type Computer, type RunProgram } from "../../src/host/program.ts";
import { LINEAR_KEY, fakeKeychain } from "../fixtures/tickets.ts";

const computer = (platform: Computer["platform"], over: Partial<Computer> = {}): Computer => ({ platform, env: { PATH: "/usr/bin", SystemRoot: "C:\\Windows" }, home: "/home/ada", isFile: () => true, ...over });

/** A keychain program that keeps what it reads on its standard input. */
function fakeSystem() {
  const calls: { file: string; args: string[]; input: string }[] = [];
  let kept = "";
  const run: RunProgram = async (file, args, { input }) => {
    calls.push({ file, args, input });
    const line = args.join(" ");
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false });
    const none = { code: 1, stdout: "", stderr: "not found", timedOut: false };
    if (/lookup|find-generic|RetrievePassword/.test(line)) return kept ? ok(`${kept}\n`) : none;
    if (/clear|delete-generic|\.Remove/.test(line)) return (kept = ""), ok();
    kept = input.match(/[\w-]{20,}(?=\n?$)/)?.[0] ?? "";
    return ok();
  };
  return { calls, run };
}

test("the key goes to the keychain of each system by the standard input, never in an argument", async () => {
  for (const [platform, file] of [["darwin", "/usr/bin/security"], ["linux", "/usr/bin/secret-tool"], ["win32", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]] as const) {
    const { calls, run } = fakeSystem();
    const keychain = systemKeychain(computer(platform), run);
    assert.equal(await keychain.get(), null, platform);
    await keychain.set(LINEAR_KEY);
    assert.equal(await keychain.get(), LINEAR_KEY, platform);
    await keychain.remove();
    assert.equal(await keychain.get(), null, platform);
    assert.ok(calls.some(({ input }) => input.includes(LINEAR_KEY)));
    for (const call of calls) {
      assert.equal(call.file, file);
      assert.ok(!call.args.join(" ").includes(LINEAR_KEY), platform);
    }
  }
});

test("without a keychain there is no key, and none is kept elsewhere", async () => {
  for (const [found, run] of [
    [false, fakeSystem().run],
    [true, () => Promise.reject(new Error("ENOENT"))],
    [true, async () => ({ code: 1, stdout: LINEAR_KEY, stderr: LINEAR_KEY, timedOut: false })],
  ] as [boolean, RunProgram][]) {
    const keychain = systemKeychain(computer("linux", { isFile: () => found }), run);
    assert.equal(await keychain.get(), null);
    await assert.rejects(keychain.set(LINEAR_KEY), (error: Error) => /did not keep the key/.test(error.message) && !error.message.includes(LINEAR_KEY));
  }
});

test("a text that a keychain program could read as a command is not a key", async () => {
  assert.ok(isLinearKey(LINEAR_KEY));
  const { calls, run } = fakeSystem();
  for (const text of ["", "court", `${LINEAR_KEY}\ndelete-keychain`, `${LINEAR_KEY} -A`, `"${LINEAR_KEY}"`, `${LINEAR_KEY};x`, "é".repeat(30)]) {
    assert.ok(!isLinearKey(text), text);
    await assert.rejects(systemKeychain(computer("darwin"), run).set(text));
  }
  assert.equal(calls.length, 0);
});

test("a program is found on the PATH, then in the usual folders, never in the current one", () => {
  const at = (platform: Computer["platform"], PATH: string, ...files: string[]) =>
    findProgram("gh", computer(platform, { env: { PATH, ProgramFiles: "C:\\Program Files" }, isFile: (path) => files.includes(path) }));
  assert.equal(at("linux", ".:bin::/opt/x", "gh", "bin/gh", "/opt/x/gh", "/usr/local/bin/gh"), "/opt/x/gh");
  assert.equal(at("linux", ".:bin:", "gh", "bin/gh", "./gh"), null);
  assert.equal(at("darwin", "/usr/bin", "/opt/homebrew/bin/gh"), "/opt/homebrew/bin/gh");
  assert.equal(at("linux", "", "/home/ada/.local/bin/gh"), "/home/ada/.local/bin/gh");
  assert.equal(at("win32", '.;"C:\\Outils";', "gh.exe", ".\\gh.exe", "C:\\Outils\\gh.exe"), "C:\\Outils\\gh.exe");
  assert.equal(at("win32", "", "C:\\Program Files\\GitHub CLI\\gh.exe"), "C:\\Program Files\\GitHub CLI\\gh.exe");
});

test("a program gets its input and its environment, and is stopped when it lasts", async () => {
  const node = (script: string, timeoutMs = 30_000) => runProgram(process.execPath, ["-e", script], { input: "é", env: { A: "b" }, timeoutMs });
  assert.deepEqual(await node(`process.stdin.on("data", (d) => (process.stdout.write(d + process.env.A), process.stderr.write("e"), (process.exitCode = 4)))`), { code: 4, stdout: "éb", stderr: "e", timedOut: false });
  assert.equal((await node("setInterval(() => {}, 1000)", 300)).timedOut, true);
  assert.equal((await node("process.exit(0)")).code, 0, "a program that does not read its input");
  await assert.rejects(runProgram("/nowhere/gh", [], { input: "", env: {}, timeoutMs: 1000 }));
});

test("login hides what is typed, keeps the key in the keychain only, and logout removes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-login-"));
  try {
    const settingsFile = join(root, "key", "ticket-sites.json");
    const keychain = fakeKeychain(null);
    const input = Object.assign(new PassThrough(), { isTTY: true, raw: [] as boolean[], setRawMode(on: boolean) { this.raw.push(on); } });
    const output = new PassThrough();
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    input.write(`\u001b[200~${LINEAR_KEY}x\u007f\u001b[201~\r`);
    await linearLogin({ settingsFile, keychain, log, input, output });
    assert.equal(keychain.key, LINEAR_KEY);
    assert.deepEqual(input.raw, [true, false]);
    const shown = `${String(output.read())}${lines.join()}${await readFile(settingsFile, "utf8")}`;
    assert.ok(!shown.includes(LINEAR_KEY.slice(0, 12)), shown);
    assert.equal(JSON.parse(await readFile(settingsFile, "utf8")).linear, true);
    await linearLogout({ settingsFile, keychain, log });
    assert.equal(keychain.key, null);
    assert.equal("linear" in JSON.parse(await readFile(settingsFile, "utf8")), false);

    const piped = new PassThrough();
    piped.end(`${LINEAR_KEY}\n`);
    assert.equal(await readSecret(piped, output, "?"), LINEAR_KEY);
    const cancelled = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    cancelled.write("abc\u0003");
    await assert.rejects(readSecret(cancelled, output, "?"), /cancelled/);
    const bad = new PassThrough();
    bad.end("pas une clé\n");
    await assert.rejects(linearLogin({ settingsFile, keychain, log, input: bad, output }), (error: Error) => !error.message.includes("pas une clé"));
    assert.equal(keychain.key, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
