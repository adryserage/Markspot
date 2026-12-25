import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { canUndo, cleanDiff, diffStats, isProjectPath, lastUndo, MAX_DIFF_CHARS, shownDiff } from "../../src/core/changes.ts";
import { LOCAL_SCOPE, LOCAL_USER, type AnnotationId, type IsoTime } from "../../src/core/model.ts";
import { MASK } from "../../src/core/secrets.ts";
import { createServer } from "../../src/mcp/server.ts";
import { openAgentStore, openHostStore } from "../../src/store/store.ts";
import { PNG, sampleNote } from "../fixtures/note.ts";

const cleanups: Array<() => Promise<unknown>> = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

test("a path outside the project, or that carries a user name, is refused", () => {
  for (const path of ["src/a.ts", "pages/[id].vue", "a b/é.css", "..a/b", ".env.example"]) assert.ok(isProjectPath(path), path);
  for (const path of ["/home/x/a", "C:\\a", "C:/a", "c:a", "~/a", "~x/a", "../a", "a/../../b", "a/..", "a\\b", "\\\\srv\\a", "file:///home/x/a", "", "a\nb", "a\u202eb", "a\u2028b", "a".repeat(1001)]) {
    assert.equal(isProjectPath(path), false, JSON.stringify(path));
  }
});

test("the headers of a diff go, with their absolute paths", () => {
  const raw = "diff --git a/home/ada/a.ts b/home/ada/a.ts\n--- /home/ada/a.ts\t2026\n+++ /home/ada/a.ts\n@@ -1,2 +1,2 @@ f()\n-a\n+b\n\n c\n\\ No newline at end of file\n";
  assert.equal(cleanDiff(raw), "@@ -1,2 +1,2 @@ f()\n-a\n+b\n\n c\n\\ No newline at end of file");
});

test("what is not the diff of one file is refused", () => {
  const second = "@@ -1 +1 @@\n-a\n+b\n--- /home/ada/b.ts\n+++ /home/ada/b.ts\n@@ -1 +1 @@\n-a\n+b";
  for (const raw of ["", "-a\n+b", "@@ -1 +1 @@\n-a\noops", second, "@@@ -1 -1 +1 @@@\n a", "@@ -1 +1 @@\n-a\ndiff --git a/b b/b"]) {
    assert.equal(cleanDiff(raw), null, JSON.stringify(raw));
  }
});

test("removed and added lines that look like headers are counted", () => {
  const diff = cleanDiff("--- a.sql\n+++ a.sql\n@@ -1,2 +1,2 @@\n--- old comment\n+++ counter\n x")!;
  assert.deepEqual(diffStats(diff), { added: 1, removed: 1 });
});

test("a secret in a diff is masked", () => {
  const diff = cleanDiff(`@@ -1 +1 @@\n-a\n+key = "ghp_${"a1".repeat(20)}"`)!;
  assert.equal(diff, `@@ -1 +1 @@\n-a\n+key = "${MASK}"`);
});

test("a diff shows 200 lines, then says how many are hidden", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `+${i}`).join("\n");
  assert.deepEqual([shownDiff(lines(200)).lines.length, shownDiff(lines(200)).hidden], [200, 0]);
  assert.deepEqual([shownDiff(lines(201)).lines.length, shownDiff(lines(201)).hidden], [200, 1]);
});

const FILE = "src/carte.css";
const FIXED = "a { color: #fff; }\n";
const DIFF = "@@ -1 +1 @@\n-a { color: #9ab; }\n+a { color: #fff; }";
const ORIGIN = "01JD8000000000000000000001" as AnnotationId;
const UNDO = "01JD8000000000000000000002" as AnnotationId;

/** A session in a temporary project, where Claude has just fixed note 1. */
async function session(changes: Array<{ path: string; diff: string }> | undefined, files: Record<string, string> = { [FILE]: FIXED }) {
  const root = await mkdtemp(join(tmpdir(), "markspot-changes-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "boutique");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  }
  const config = { dataDir: join(root, "notes"), scope: LOCAL_SCOPE, dispatchKey: Buffer.alloc(32, 7) };
  const host = await openHostStore(config);
  const agent = await openAgentStore(config);
  const connect = async (folder: string) => {
    const server = createServer(agent, "0.6.1", { cwd: folder });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "changes-test", version: "1.0.0" });
    await client.connect(clientSide);
    cleanups.unshift(async () => {
      await client.close();
      await server.close();
    });
    return async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
      return { error: result.isError === true, text: result.content[0]?.text ?? "" };
    };
  };
  const call = await connect(cwd);
  await host.create(sampleNote(ORIGIN), { zone: PNG, context: PNG });
  const resolved = await call("markspot_resolve_annotation", { id: ORIGIN, reply: "Corrigé.", ...(changes ? { changes } : {}) });
  const askUndo = async (createdAt = new Date(Date.now() + 1000).toISOString()) => {
    await host.create({ ...sampleNote(UNDO), createdAt: createdAt as IsoTime, author: LOCAL_USER, captures: {}, comment: "Annule", undoes: ORIGIN }, {});
    return (await call("markspot_get_annotation", { id: UNDO })).text;
  };
  const snapshot = async () => {
    const names = (await readdir(cwd, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort();
    return Promise.all(names.map(async (name) => [name, await readFile(name, "utf8")]));
  };
  return { root, cwd, host, call, connect, resolved, askUndo, snapshot };
}

const refused = (text: string) => /Refused by Markspot/.test(text) && /Do not change any file/.test(text) && !/BEGIN-DIFFS/.test(text);

test("files unchanged since the fix: the undo gives the diffs, and the server writes nothing", async () => {
  const s = await session([{ path: FILE, diff: `--- /home/ada/x\n+++ /home/ada/x\n${DIFF}` }]);
  const origin = (await s.host.get(ORIGIN))!;
  assert.ok(canUndo(origin));
  assert.doesNotMatch(JSON.stringify(origin.resolution), /ada|markspot-changes/, "no path of this computer");
  const before = await s.snapshot();
  const text = await s.askUndo();
  assert.equal(refused(text), false);
  assert.match(text, /none has changed since/);
  assert.ok(text.includes(`file: ${FILE}\n${DIFF}`));
  assert.deepEqual(await s.snapshot(), before);
});

test("a file modified or deleted since the fix: the undo is refused, and names it", async () => {
  const s = await session([{ path: FILE, diff: DIFF }, { path: "b.css", diff: DIFF }], { [FILE]: FIXED, "b.css": FIXED });
  await writeFile(join(s.cwd, FILE), `${FIXED}/* moi */`);
  const text = await s.askUndo();
  assert.ok(refused(text), text);
  assert.match(text, /"src\/carte\.css" was modified since the fix/);
  assert.doesNotMatch(text, /b\.css/);
  await rm(join(s.cwd, FILE));
  assert.match((await s.call("markspot_get_annotation", { id: UNDO })).text, /"src\/carte\.css" was deleted since the fix/);
});

test("a file the fix deleted: undone if still missing, refused if it is back", async () => {
  const s = await session([{ path: "vieux.css", diff: "@@ -1 +0,0 @@\n-a {}" }]);
  assert.equal((await s.host.get(ORIGIN))!.resolution!.changes![0]!.after, null);
  assert.equal(refused(await s.askUndo()), false);
  await writeFile(join(s.cwd, "vieux.css"), "a {}");
  assert.ok(refused((await s.call("markspot_get_annotation", { id: UNDO })).text));
});

test("a file not found keeps the reply and the diff, without undo", async () => {
  const s = await session([{ path: "ailleurs/x.css", diff: DIFF }]);
  assert.equal(s.resolved.error, false);
  const origin = (await s.host.get(ORIGIN))!;
  assert.deepEqual(origin.resolution!.changes, [{ path: "ailleurs/x.css", diff: DIFF }]);
  assert.equal(canUndo(origin), false);
  assert.ok(refused(await s.askUndo()));
});

test("the undo is refused from another folder, for a masked secret, a fix done again or a deleted note", async () => {
  const masked = await session([{ path: FILE, diff: `${DIFF}\n+/* ghp_${"a1".repeat(20)} */` }]);
  assert.match(await masked.askUndo(), /masked secret/);

  const s = await session([{ path: FILE, diff: DIFF }]);
  await s.askUndo();
  const copy = join(s.root, "copie");
  await mkdir(join(copy, "src"), { recursive: true });
  await writeFile(join(copy, FILE), FIXED);
  const elsewhere = await s.connect(copy);
  assert.match((await elsewhere("markspot_get_annotation", { id: UNDO })).text, /another folder/);
  await s.host.clearNotes([ORIGIN], { includeOpen: true });
  assert.ok(refused((await s.call("markspot_get_annotation", { id: UNDO })).text));

  const again = await session([{ path: FILE, diff: DIFF }]);
  assert.match(await again.askUndo("2026-01-01T00:00:00.000Z"), /fixed again/);
});

test("a wrong path, a wrong diff or too much text is refused; no changes is fine", async () => {
  const s = await session(undefined);
  assert.equal(s.resolved.error, false);
  assert.equal((await s.host.get(ORIGIN))!.resolution!.changes, undefined);
  await s.host.reopen(ORIGIN, (await s.host.get(ORIGIN))!.resolution!.resolvedAt);
  const big = `@@ -1 +1 @@\n+${"x".repeat(MAX_DIFF_CHARS)}`;
  for (const change of [{ path: join(s.cwd, FILE), diff: DIFF }, { path: "../x", diff: DIFF }, { path: FILE, diff: "+a" }, { path: FILE, diff: big }]) {
    assert.ok((await s.call("markspot_resolve_annotation", { id: ORIGIN, reply: "x", changes: [change] })).error, change.path);
  }
  assert.equal((await s.host.get(ORIGIN))!.resolution, null, "nothing is written");
  assert.equal((await s.call("markspot_resolve_annotation", { id: ORIGIN, reply: "x", changes: [] })).error, false);
});

test("an undo counts for the current fix only, and only if the person asked", () => {
  const note = (seq: number, createdAt: string, over: object = {}) => ({ annotation: { id: `n${seq}`, seq, createdAt, author: LOCAL_USER, ...over }, resolution: null }) as never;
  const origin = { annotation: { id: "n1" }, resolution: { resolvedAt: "2026-02-01T00:00:00.000Z" } } as never;
  const old = note(2, "2026-01-01T00:00:00.000Z", { undoes: "n1" });
  const good = note(3, "2026-02-02T00:00:00.000Z", { undoes: "n1" });
  const forged = note(4, "2026-02-02T00:00:00.000Z", { undoes: "n1", author: { kind: "agent", id: "unsigned", name: "?" } });
  assert.equal(lastUndo([old, forged, note(5, "2026-02-02T00:00:00.000Z")], origin), undefined);
  assert.equal(lastUndo([old, good, forged], origin), good);
});
