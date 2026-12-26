import assert from "node:assert/strict";
import { test } from "node:test";
import type { InstallStatus } from "../../src/core/protocol.ts";
import { BROWSER_STEP, hostIsRecent, installCommand, setupSteps, type SetupState, type SetupStep } from "../../src/core/setup.ts";

const status: InstallStatus = { notesWritable: true, sessions: 1, steps: null };
const ready: SetupState = { extensionVersion: "0.6.0", host: { version: "0.6.0", status }, hostError: null, remote: null, shortcut: "Alt+C" };
const allDone = [{ name: "skill (/x)", ok: true }];
const states = (steps: SetupStep[]) => Object.fromEntries(steps.map((s) => [s.id, s.state]));
const step = (steps: SetupStep[], id: SetupStep["id"]) => steps.find((s) => s.id === id)!;

test("everything in place", () => {
  assert.deepEqual(states(setupSteps(ready, allDone, false, true)), {
    extension: "ok", host: "ok", version: "ok", notes: "ok", claude: "ok", session: "ok", shortcut: "ok",
  });
});

test("without the local program, only its step asks for something and the next ones wait", () => {
  const steps = setupSteps({ ...ready, host: null, hostError: "Specified native messaging host not found." }, null, false, false);
  assert.deepEqual(states(steps), {
    extension: "ok", host: "missing", version: "wait", notes: "wait", claude: "wait", session: "wait", shortcut: "unknown",
  });
  assert.equal(step(steps, "host").command, "npm install -g markspot && markspot install");
  assert.match(step(steps, "host").detail, /Node 20/);
});

test("with another computer, the host step names it and never asks to install here", () => {
  const remote = "http://localhost:8737";
  assert.match(step(setupSteps({ ...ready, remote }, allDone, false, true), "host").title, /localhost:8737/);
  const lost = step(setupSteps({ ...ready, remote, host: null, hostError: "HTTP 401" }, null, false, false), "host");
  assert.deepEqual([lost.state, lost.command], ["missing", "markspot link"]);
  assert.match(lost.title, /localhost:8737/);
  const old = setupSteps({ ...ready, remote, host: { version: "0.5.0", status } }, allDone, true, true);
  assert.match(step(old, "version").command!, / && /, "the other computer is not this Windows");
});

test("a computer reached through a link needs no browser of its own", () => {
  const steps = [...allDone, { name: BROWSER_STEP, ok: false }];
  assert.equal(step(setupSteps({ ...ready, remote: "http://localhost:8737" }, steps, false, true), "claude").state, "ok");
  assert.match(step(setupSteps(ready, steps, false, true), "claude").detail, /extension in the browser/, "on this computer, it is missing");
  const other = setupSteps({ ...ready, remote: "http://localhost:8737" }, [...steps, { name: "MCP server", ok: false }], false, true);
  assert.match(step(other, "claude").title, /1/, "only the real one counts");
  assert.doesNotMatch(step(other, "claude").detail, /extension in the browser/);
});

test("each failure of the local program has its own cause", () => {
  const detail = (hostError: string) => step(setupSteps({ ...ready, host: null, hostError }, null, false, false), "host").detail;
  assert.match(detail("Native host has exited."), /Node was moved/);
  assert.match(detail("Access to the specified native messaging host is forbidden."), /another copy/);
  assert.match(detail("odd"), /\(odd\)/);
});

test("an old local program is to be updated, a recent one that does not answer in time is not", () => {
  const old = step(setupSteps({ ...ready, host: { version: "0.5.2", status } }, allDone, true, false), "version");
  assert.equal(old.state, "missing");
  assert.equal(old.command, "npm install -g markspot@latest; markspot install");
  assert.deepEqual(states(setupSteps({ ...ready, host: { version: "0.5.2", status: null } }, null, false, false)).notes, "wait");
  const silent = states(setupSteps({ ...ready, host: { version: "0.6.0", status: null } }, null, false, false));
  assert.deepEqual([silent.version, silent.notes, silent.claude], ["ok", "missing", "wait"]);
});

test("a failed install step is named, and a missing shortcut opens the browser's page", () => {
  const steps = setupSteps({ ...ready, shortcut: "", host: { version: "0.6.0", status: { ...status, notesWritable: false, sessions: 0 } } }, [...allDone, { name: "MCP server", ok: false }], false, false);
  assert.match(step(steps, "claude").detail, /MCP server/);
  assert.equal(step(steps, "notes").state, "missing");
  assert.equal(step(steps, "session").state, "missing");
  assert.equal(step(steps, "shortcut").openShortcuts, true);
});

test("version and command rules", () => {
  assert.ok(hostIsRecent("0.6.3", "0.6.0"));
  assert.ok(hostIsRecent("0.7.0-beta.1", "0.6.0"));
  assert.ok(hostIsRecent("1.0.0", "0.9.0"));
  assert.ok(!hostIsRecent("0.5.9", "0.6.0"));
  assert.ok(!installCommand(true).includes("&&"), "Windows PowerShell 5.1 has no &&");
});

test("the steps name the installed agents: Claude Code alone reads as before", () => {
  const texts = (agents?: InstallStatus["agents"], sessions = 0) => {
    const steps = setupSteps({ ...ready, host: { version: "0.6.0", status: { ...status, sessions, ...(agents ? { agents } : {}) } } }, [{ name: "x", ok: false }], false, true);
    const done = setupSteps({ ...ready, host: { version: "0.6.0", status: { ...status, ...(agents ? { agents } : {}) } } }, allDone, false, true);
    return [step(done, "claude").title, step(steps, "claude").detail, step(done, "session").title, step(steps, "session").title, step(steps, "session").detail];
  };
  assert.deepEqual(texts(), [
    "Claude Code connected",
    "Missing: x. Most often Claude Code was installed after Markspot.",
    "A Claude Code session is listening",
    "No Claude Code session is listening",
    "In Claude Code, in your project folder, say:",
  ]);
  assert.deepEqual(texts(["claude-code", "codex"]), [
    "Connected: Claude Code, Codex",
    "Missing: x. Most often Claude Code or Codex was installed after Markspot.",
    "A Claude Code or Codex session is listening",
    "No Claude Code or Codex session is listening",
    "In Claude Code or Codex, in your project folder, say:",
  ]);
  assert.equal(texts(["codex"])[4], "In Codex, in your project folder, say:");
});
