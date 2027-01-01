// Test of the built `markspot listen`: a dispatch dropped while it waits makes it exit
// with the note; without a dispatch, it exits at the timeout with code 2.
// Run: npm run build && node tests/smoke-listen.ts

import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { consumedDirOf, currentPlatform, pathsFor } from "../src/core/paths.ts";
import { LOCAL_SCOPE } from "../src/core/model.ts";
import { beat, claimNext, completeClaim, removeBeat, projectOf, type Listener } from "../src/store/dispatch.ts";
import { openHostStore } from "../src/store/store.ts";
import { PNG, sampleNote } from "./fixtures/note.ts";

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args], { env });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

const home = await mkdtemp(join(tmpdir(), "markspot-listen-"));
try {
  const dataDir = join(home, "data");
  // LOCALAPPDATA is used on Windows, XDG elsewhere: nothing touches the real notes.
  const { CODEX_THREAD_ID: _mine, T3CODE_THREAD_ID: _t3, ...inherited } = process.env; // the tests themselves can run in Codex or T3 Code
  const env = { ...inherited, HOME: home, LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), MARKSPOT_BYPASS: "0", XDG_DATA_HOME: join(home, "share") };
  const paths = pathsFor(currentPlatform(), env, home);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(join(paths.configDir, "config.json"), JSON.stringify({ dataDir }));
  // The fake computer's dispatch key: the started process reads it, and so does the test's store.
  const dispatchKey = randomBytes(32);
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));

  const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE, dispatchKey });
  const note = sampleNote("01JD8000000000000000000009");
  await store.create(note, { zone: PNG, context: PNG });

  // Two projects listen: the dispatch aimed at "b" wakes only "b".
  const a = run(["listen", "--name", "a", "--timeout", "8"], env);
  const listening = run(["listen", "--name", "b", "--url", "http://localhost:3000", "--timeout", "30"], env);
  // Wait for both announcements, not a fixed delay: on a busy computer, Node takes more than 1.5 s to start.
  const began = Date.now();
  while ((await store.listeners("http://localhost:3000/prix")).length < 2 && Date.now() - began < 6000) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const unchosen = await store.send([note.id], "http://localhost:3000/prix");
  assert.equal(unchosen.kind, "choose", "two projects listen: the page must choose");
  const sent = await store.send([note.id], "http://localhost:3000/prix", "b");
  assert.deepEqual(sent, { kind: "sent", to: "b", host: hostname(), dir: projectOf("b", process.cwd()).dir, listening: 1 });
  const got = await listening;
  assert.equal((await a).code, 2, "project a never receives a dispatch aimed at b");
  assert.equal(got.code, 0, got.out);
  assert.match(got.out, /01JD8000000000000000000009/);
  assert.match(got.out, /Le bouton déborde/);
  assert.doesNotMatch(got.out, /#acheter|\/prix/, "no page data in the summary");

  // The same command run by a Codex session: the page can tell it from Claude Code.
  const byCodex = run(["listen", "--name", "c", "--timeout", "8"], { ...env, CODEX_THREAD_ID: "x" });
  let seen: string | undefined;
  for (let i = 0; i < 60 && !seen; i++) {
    seen = (await store.listeners("http://localhost:3000/prix")).find((l) => l.name === "c")?.agent;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(seen, "codex");
  assert.equal((await byCodex).code, 2);

  // The notes folder goes away for a moment, as a share does: the session goes on listening, and gets the next note.
  const patient = run(["listen", "--name", "patient", "--timeout", "40"], env);
  const isListed = async () => (await store.listeners("http://localhost:3000/prix")).some((l) => l.name === "patient");
  for (let i = 0; i < 100 && !(await isListed()); i++) await new Promise((r) => setTimeout(r, 100));
  await rename(dataDir, `${dataDir}-away`);
  await writeFile(dataDir, "");
  await new Promise((r) => setTimeout(r, 5000));
  await rm(dataDir);
  await rename(`${dataDir}-away`, dataDir);
  assert.equal((await store.send([note.id], "http://localhost:3000/prix", "patient")).kind, "sent");
  const afterCut = await patient;
  assert.equal(afterCut.code, 0, `the folder was away for a moment: ${afterCut.out}`);
  assert.match(afterCut.out, /01JD8000000000000000000009/);
  assert.equal(afterCut.err.split("the notes folder cannot be read").length, 2, "the cut is said once");

  // In these processes one second counts as an hour. The option is read while they listen.
  const fast = "data:text/javascript,const now=Date.now,start=now();Date.now=()=>start+(now()-start)*3600";
  const hours = (...args: string[]) => {
    const child = spawn(process.execPath, ["--import", fast, "dist/cli.js", "listen", ...args], { env, stdio: "ignore" });
    return { child, exit: new Promise<number | null>((done) => child.on("exit", done)) };
  };
  assert.equal(await hours().exit, 2, "an hour without a note, option off");
  assert.equal(await store.setAlwaysListen(true), true);
  const limited = hours("--timeout", "3600");
  const forever = hours();
  assert.equal(await limited.exit, 2, "--timeout wins over the option");
  await new Promise((r) => setTimeout(r, 6000));
  assert.equal(forever.child.exitCode, null, "still listening after hours without a note");
  await store.setAlwaysListen(false);
  assert.equal(await forever.exit, 2, "turned off: the session stops listening");

  // Like Claude Code: a session, its shell, then listen. The session is killed and its shell survives.
  if (process.platform !== "win32") {
    const session = spawn("sh", ["-c", `sh -c '"${process.execPath}" dist/cli.js listen --name orphan --timeout 60; echo "code $?"' & wait`], { env, stdio: ["ignore", "pipe", "ignore"] });
    let said = "";
    session.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
    const listeners = async () => (await store.listeners("http://localhost:3000/prix")).filter((l) => l.name === "orphan").length;
    while ((await listeners()) === 0) await new Promise((r) => setTimeout(r, 200));
    session.kill("SIGKILL");
    for (let i = 0; i < 80 && !said.includes("code"); i++) await new Promise((r) => setTimeout(r, 200));
    assert.match(said, /code 3/, "a killed session no longer listens");
    assert.equal(await listeners(), 0);
  }

  const quiet = await run(["listen", "--timeout", "5"], env);
  assert.equal(quiet.code, 2);

  // T3 Code: its relay announces each conversation and delivers its notes. The relay is faked here.
  const url = "http://localhost:3000/prix";
  const t3 = { ...env, T3CODE_THREAD_ID: "a_b.c/1" };
  const relay: Listener = { id: "t3-a-b-c-1", name: "relay", urlPrefix: "", startedAt: new Date().toISOString(), pid: process.pid, host: hostname() };
  const auth = { key: dispatchKey, consumedDir: consumedDirOf(paths.keyFile) };
  const listed = async () => (await store.listeners(url)).map((l) => l.name).sort();
  const until = async (name: string) => {
    for (let i = 0; i < 100 && !(await listed()).includes(name); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok((await listed()).includes(name), `${name} is listed`);
  };
  /** A manual listener that stays: it receives the note sent to it. */
  const receives = async (name: string, runEnv: NodeJS.ProcessEnv) => {
    const waiting = run(["listen", "--name", name, "--timeout", "30"], runEnv);
    await until(name);
    assert.equal((await store.send([note.id], url, name)).kind, "sent");
    const result = await waiting;
    assert.equal(result.code, 0, `${name}: ${result.out}`);
    assert.match(result.out, /01JD8000000000000000000009/);
  };

  await beat(dataDir, relay);
  assert.equal((await store.send([note.id], url, "relay")).kind, "sent");
  // Same name as the relay: it could take the note if it listened.
  const doubled = await run(["listen", "--name", "relay", "--timeout", "8"], t3);
  assert.equal(doubled.code, 4, doubled.out);
  assert.match(doubled.out, /T3 Code already delivers the notes to this session/);
  assert.deepEqual(await listed(), ["relay"], "no second listener");
  const left = await claimNext(dataDir, relay, auth);
  assert.ok(left, "the note is still for the relay");
  await completeClaim(dataDir, left, relay, auth);

  // Outside T3 Code, the relay of a conversation changes nothing.
  await receives("outside", env);
  await removeBeat(dataDir, relay.id);

  // In T3 Code without a live relay for this conversation: none, another conversation's, a stopped one.
  await receives("no-relay", t3);
  await beat(dataDir, { ...relay, id: "t3-other" });
  await receives("other-thread", t3);
  await removeBeat(dataDir, "t3-other");
  await beat(dataDir, relay);
  const old = new Date(Date.now() - 60_000);
  await utimes(join(dataDir, ".listeners", `${relay.id}.json`), old, old);
  await receives("stale-relay", t3);
  await removeBeat(dataDir, relay.id);

  // The relay comes back while the command waits.
  const late = run(["listen", "--name", "late", "--timeout", "40"], t3);
  await until("late");
  await beat(dataDir, relay);
  assert.equal((await late).code, 4);
  assert.deepEqual(await listed(), ["relay"], "the manual listener left the list");
  await removeBeat(dataDir, relay.id);
  console.error("listen smoke test passed");
} finally {
  await rm(home, { recursive: true, force: true });
}
