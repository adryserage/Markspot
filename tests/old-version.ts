// Test with a real older version, markspot 0.5.0 from npm, on the same notes folder: it reads, resolves and
// reopens a note that has a thread, and the thread is intact for this version.
// Apart from npm run smoke: it needs the network.
// Run: npm run smoke:old

import { strict as assert } from "node:assert";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Accessibility } from "../src/core/accessibility.ts";
import { LOCAL_SCOPE, isWhollyTrusted, type Thread } from "../src/core/model.ts";
import { currentPlatform, pathsFor } from "../src/core/paths.ts";
import { FrameDecoder } from "../src/host/host.ts";
import { openAgentStore, openHostStore } from "../src/store/store.ts";
import { EXTENSION_ID } from "./e2e/extension-id.ts";
import { PNG, sampleNote } from "./fixtures/note.ts";

const OLD = "0.5.0";
const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const run = promisify(execFile);
const agent = { kind: "agent", id: "claude-code", name: "Claude" } as const;

const home = await mkdtemp(join(tmpdir(), "markspot-old-"));
try {
  // The published package holds its dependencies in dist/cli.js: unpacking it is enough, nothing is installed.
  const packed = join(home, "package-download");
  await mkdir(packed);
  await run("npm", ["pack", `markspot@${OLD}`, "--silent"], { cwd: packed, shell: process.platform === "win32" });
  await run("tar", ["-xzf", (await readdir(packed)).find((name) => name.endsWith(".tgz"))!], { cwd: packed });
  const oldCli = join(packed, "package", "dist", "cli.js");
  assert.equal(JSON.parse(await readFile(join(packed, "package", "package.json"), "utf8")).version, OLD);

  const dataDir = join(home, "data");
  const env = { ...getDefaultEnvironment(), HOME: home, LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), MARKSPOT_BYPASS: "0", XDG_DATA_HOME: join(home, "share") };
  const paths = pathsFor(currentPlatform(), env, home);
  const dispatchKey = randomBytes(32);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(join(paths.configDir, "config.json"), JSON.stringify({ dataDir }));
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));

  /** The requests sent to the old local program, as the browser sends them, and its answers. */
  async function oldHost(...requests: object[]): Promise<Array<{ type: string; thread?: Thread; reason?: string }>> {
    const child = spawn(process.execPath, [oldCli, "host", ORIGIN], { env, stdio: ["pipe", "pipe", "inherit"] });
    const decoder = new FrameDecoder();
    const answers: Array<{ type: string; requestId?: number }> = [];
    const ended = new Promise((resolve) => child.on("close", resolve));
    child.stdout.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) if (frame.ok) answers.push(frame.value as (typeof answers)[number]);
      if (answers.filter((a) => a.requestId !== undefined).length >= requests.length) child.stdin.end();
    });
    for (const [requestId, request] of requests.entries()) {
      const body = Buffer.from(JSON.stringify({ ...request, requestId }));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([header, body]));
    }
    await ended;
    return answers;
  }

  const config = { dataDir, scope: LOCAL_SCOPE, dispatchKey };
  const host = await openHostStore(config);
  const claude = await openAgentStore(config);
  const note = sampleNote("01JD8000000000000000000001");
  await host.create(note, { zone: PNG, context: PNG });
  await claude.resolve(note.id, "Contraste corrigé.", agent);
  const meta = { rect: note.captures.zone!.rect, width: 1, height: 1 };
  await host.reply(note.id, {
    turnId: "01JD8000000000000000000002",
    resolvedAt: (await host.get(note.id))!.resolution!.resolvedAt,
    text: "Garde le bleu.",
    captures: { zone: meta, context: meta },
    pngs: { zone: PNG, context: PNG },
  });
  const turnsDir = join(dataDir, "local", note.id, "turns");
  const files = async () => Object.fromEntries(await Promise.all((await readdir(turnsDir)).sort().map(async (name) => [name, (await readFile(join(turnsDir, name))).toString("base64")] as const)));
  const before = await files();
  assert.equal(Object.keys(before).length, 4, "two messages and two screenshots");

  // The old MCP server reads the note, without its thread, then resolves it.
  const client = new Client({ name: "markspot-smoke", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [oldCli, "mcp"], env }));
  assert.equal(client.getServerVersion()?.version, OLD);
  const read = JSON.stringify((await client.callTool({ name: "markspot_get_annotation", arguments: { id: note.id } })).content);
  assert.match(read, /Le bouton déborde/);
  assert.doesNotMatch(read, /Garde le bleu/, "it does not know threads");
  assert.match(JSON.stringify((await client.callTool({ name: "markspot_resolve_annotation", arguments: { id: note.id, reply: "Fond bleu." } })).content), /Resolved note 1/);
  await client.close();
  assert.deepEqual(await files(), before, "the old version leaves the thread alone");
  const resolved = (await host.get(note.id))!;
  assert.deepEqual([...resolved.turns!.map((t) => t.text), resolved.resolution!.reply], ["Contraste corrigé.", "Garde le bleu.", "Fond bleu."]);

  // The old local program lists it, reopens it, and changes its comment.
  const [listed] = await oldHost({ type: "sync" });
  assert.equal(listed?.thread?.resolution?.reply, "Fond bleu.");
  const reopened = await oldHost({ type: "reopen", id: note.id, resolvedAt: resolved.resolution!.resolvedAt });
  assert.ok(reopened.some((a) => a.type === "reopened" && a.thread?.resolution === null), JSON.stringify(reopened));
  assert.deepEqual(await files(), before, "reopening leaves the thread alone");
  const open = (await host.get(note.id))!;
  assert.equal(open.resolution, null);
  assert.deepEqual(open.turns!.map((t) => [t.text, t.verified]), [["Contraste corrigé.", true], ["Garde le bleu.", true]]);
  assert.ok(isWhollyTrusted(open));
  const [edited] = (await oldHost({ type: "edit", id: note.id, comment: "Le bouton déborde encore" })).filter((a) => a.type === "edited");
  assert.ok(edited);
  assert.deepEqual(await files(), before, "editing leaves the thread alone");

  // An answer of this version survives the old version's reopening: it is already in the thread.
  await claude.resolve(note.id, "Fond remis au bleu.", agent);
  const last = (await host.get(note.id))!.resolution!.resolvedAt;
  assert.ok((await oldHost({ type: "reopen", id: note.id, resolvedAt: last })).some((a) => a.type === "reopened"));
  const again = (await host.get(note.id))!;
  assert.deepEqual([again.annotation.comment, ...again.turns!.map((t) => t.text)], ["Le bouton déborde encore", "Contraste corrigé.", "Garde le bleu.", "Fond remis au bleu."]);

  // It takes a note with a field it does not know, and both versions read it.
  const { mark, ...rest } = sampleNote("01JD8000000000000000000005");
  const accessibility: Accessibility = { role: "button", implicit: true, name: null, nameFrom: null, states: [], contrast: { reason: "image" }, ancestors: [], children: [] };
  const png = PNG.toString("base64");
  const created = await oldHost({ type: "create", annotation: { ...rest, mark: { ...mark, anchor: { ...mark.anchor, accessibility } } }, pngs: { zone: png, context: png } });
  assert.ok(created.some((a) => a.type === "created"), JSON.stringify(created));
  assert.equal((await host.get(rest.id))?.annotation.comment, rest.comment);
  // A note of this version on disk keeps its field, and the old version reads it.
  const own = sampleNote("01JD8000000000000000000006");
  await host.create({ ...own, mark: { ...own.mark, anchor: { ...own.mark.anchor, accessibility } } }, { zone: PNG, context: PNG });
  assert.ok((await oldHost({ type: "sync" })).some((a) => a.thread?.annotation.id === own.id), "listed by the old version");
  assert.deepEqual((await host.get(own.id))?.annotation.mark.anchor.accessibility, accessibility);

  // A note with a priority: the old version lists it, reads it and leaves its file alone. Its edits lose the priority, not the note.
  const urgent = { ...sampleNote("01JD8000000000000000000007"), priority: "blocker" as const };
  await host.create(urgent, { zone: PNG, context: PNG });
  const urgentFile = join(dataDir, "local", urgent.id, "annotation.json");
  const written = await readFile(urgentFile, "utf8");
  assert.ok((await oldHost({ type: "sync" })).some((a) => a.thread?.annotation.id === urgent.id));
  const reader = new Client({ name: "markspot-smoke", version: "1.0.0" });
  await reader.connect(new StdioClientTransport({ command: process.execPath, args: [oldCli, "mcp"], env }));
  assert.match(JSON.stringify((await reader.callTool({ name: "markspot_list_annotations", arguments: {} })).content), new RegExp(urgent.id));
  assert.match(JSON.stringify((await reader.callTool({ name: "markspot_get_annotation", arguments: { id: urgent.id } })).content), /Le bouton déborde/);
  await reader.close();
  assert.equal(await readFile(urgentFile, "utf8"), written);
  const kept = (await host.get(urgent.id))!;
  assert.deepEqual([kept.annotation.priority, kept.verified], ["blocker", true]);
  const [ignored] = (await oldHost({ type: "edit", id: urgent.id, comment: "Autre", priority: "polish" })).filter((a) => a.type === "edited");
  assert.equal(ignored?.thread?.annotation.priority, undefined, "it returns the note without a priority: the page then says to update it");
  assert.equal((await host.get(urgent.id))!.annotation.comment, "Autre");

  // It takes a note with recorded steps, which it does not know: it drops them, and says nothing of them.
  const { schemaVersion: _version, ...recorded } = { ...sampleNote("01JD8000000000000000000008"), schemaVersion: 1, comment: "Avec des étapes", steps: [{ kind: "open", url: "http://localhost:3000/prix" }, { kind: "click", name: "Acheter" }] };
  const pngs = { zone: PNG.toString("base64"), context: PNG.toString("base64") };
  assert.ok((await oldHost({ type: "create", annotation: recorded, pngs })).some((a) => a.type === "created" && a.thread?.annotation.comment === "Avec des étapes"));
  assert.equal((await host.get(recorded.id))!.annotation.steps, undefined);
  // The same note, written by this version: it reads it.
  const ours = sampleNote("01JD8000000000000000000009");
  await host.create({ ...ours, steps: [{ kind: "open", url: "http://localhost:3000/prix" }] }, { zone: PNG, context: PNG });
  const listedAgain = await oldHost({ type: "sync" });
  assert.ok(JSON.stringify(listedAgain).includes(ours.id), "the note with steps is read");
  assert.equal((await host.get(ours.id))!.annotation.steps?.length, 1, "and keeps its steps");

  // It refuses a reply it does not know, and the note is unchanged: the page then says to update it.
  const refused = await oldHost({ type: "reply", id: note.id, turnId: "01JD8000000000000000000004", resolvedAt: last, text: "Encore" });
  assert.ok(refused.some((a) => a.type === "rejected" && a.reason === "invalid message"), JSON.stringify(refused));
  assert.deepEqual(await host.get(note.id), again);
  // It takes a dispatch of this version, which also carries the state of the thread.
  const listening = spawn(process.execPath, [oldCli, "listen", "--name", "ancien", "--timeout", "30"], { env, stdio: ["ignore", "pipe", "inherit"] });
  let heard = "";
  listening.stdout.on("data", (chunk: Buffer) => (heard += chunk.toString()));
  const exit = new Promise<number | null>((resolve) => listening.on("close", resolve));
  const url = "http://localhost:3000/prix";
  for (let i = 0; i < 100 && !(await host.listeners(url)).some((l) => l.name === "ancien"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await host.send([note.id], url, "ancien")).kind, "sent");
  assert.equal(await exit, 0, heard);
  assert.match(heard, /Le bouton déborde encore/);
  console.error(`old version smoke test passed (${OLD})`);
} finally {
  await rm(home, { recursive: true, force: true });
}
