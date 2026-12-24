// Test of the built `markspot listen`: a dispatch dropped while it waits makes it exit
// with the note; without a dispatch, it exits at the timeout with code 2.
// Run: npm run build && node tests/smoke-listen.ts

import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { currentPlatform, pathsFor } from "../src/core/paths.ts";
import { LOCAL_SCOPE, STYLE_PROPS, type NewAnnotation } from "../src/core/model.ts";
import { NewAnnotationSchema } from "../src/core/schema.ts";
import { projectOf } from "../src/store/dispatch.ts";
import { openHostStore } from "../src/store/store.ts";

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args], { env });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("exit", (code) => resolve({ code, out }));
  });
}

const home = await mkdtemp(join(tmpdir(), "markspot-listen-"));
try {
  const dataDir = join(home, "data");
  // LOCALAPPDATA is used on Windows, XDG elsewhere: nothing touches the real notes.
  const env = { ...process.env, HOME: home, LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), MARKSPOT_BYPASS: "0", XDG_DATA_HOME: join(home, "share") };
  const paths = pathsFor(currentPlatform(), env, home);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(join(paths.configDir, "config.json"), JSON.stringify({ dataDir }));
  // The fake computer's dispatch key: the started process reads it, and so does the test's store.
  const dispatchKey = randomBytes(32);
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));

  const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE, dispatchKey });
  const rect = { x: 1, y: 2, width: 3, height: 4 };
  const note = NewAnnotationSchema.parse({
    id: "01JD8000000000000000000009",
    scope: "local",
    createdAt: "2026-11-12T08:15:00.000Z",
    author: { kind: "user", id: "local", name: "local" },
    source: { kind: "extension", trust: "owner" },
    page: { url: "http://localhost:3000/prix", title: "Prix" },
    mark: {
      kind: "element",
      anchor: { selector: "#acheter", tag: "button", role: null, text: "Acheter", attributes: {}, styles: Object.fromEntries(STYLE_PROPS.map((p) => [p, ""])) },
      rect,
      rectInAnchor: rect,
    },
    viewport: { width: 1000, height: 800, devicePixelRatio: 1, scrollX: 0, scrollY: 0 },
    comment: "Le bouton déborde",
    captures: { zone: { rect, width: 3, height: 4 }, context: { rect, width: 10, height: 8 } },
  }) as unknown as NewAnnotation;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await store.create(note, { zone: png, context: png });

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
  console.error("listen smoke test passed");
} finally {
  await rm(home, { recursive: true, force: true });
}
