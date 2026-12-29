// Test of the built MCP server: starts it on stdio with a temporary notes folder,
// calls its tools like Claude Code, and exits with an error at the slightest difference.
// Run: npm run build && node tests/smoke-mcp.ts

import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { binDirOf, currentPlatform, pathsFor } from "../src/core/paths.ts";
import { LOCAL_SCOPE } from "../src/core/model.ts";
import { openHostStore } from "../src/store/store.ts";
import { PNG, sampleNote } from "./fixtures/note.ts";

const home = await mkdtemp(join(tmpdir(), "markspot-smoke-"));
try {
  // A fake home folder: the server finds config.json and the notes folder in it.
  const dataDir = join(home, "data");
  // LOCALAPPDATA is used on Windows, XDG elsewhere: nothing touches the real notes.
  const env = { ...getDefaultEnvironment(), HOME: home, LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), MARKSPOT_BYPASS: "0", XDG_DATA_HOME: join(home, "share") };
  const paths = pathsFor(currentPlatform(), env, home);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(join(paths.configDir, "config.json"), JSON.stringify({ dataDir }));
  // The fake computer's dispatch key: the started process reads it, and so does the test's store.
  const dispatchKey = randomBytes(32);
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));

  const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE, dispatchKey });
  const note = sampleNote("01JD8000000000000000000001");
  await store.create(note, { zone: PNG, context: PNG });

  const client = new Client({ name: "markspot-smoke", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/cli.js", "mcp"],
      env,
    }),
  );

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "markspot_clear_annotations",
    "markspot_get_annotation",
    "markspot_list_annotations",
    "markspot_resolve_annotation",
    "markspot_wait_for_annotations",
  ]);
  assert.equal(tools.find((t) => t.name === "markspot_clear_annotations")?.annotations?.destructiveHint, true);

  const list = await client.callTool({ name: "markspot_list_annotations", arguments: {} });
  assert.ok(!list.isError, JSON.stringify(list.content));
  assert.equal((list.structuredContent as { total: number }).total, 1);
  const listed = JSON.stringify(list.content) + JSON.stringify(list.structuredContent);
  for (const pageData of ["/prix", "#acheter", "Acheter"]) {
    assert.ok(!listed.includes(pageData), `the list must not carry page data (${pageData})`);
  }

  const get = await client.callTool({ name: "markspot_get_annotation", arguments: { id: note.id } });
  const content = get.content as Array<{ type: string }>;
  assert.deepEqual(content.map((c) => c.type), ["text", "image", "image"]);

  const diff = "--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-{\n+{ ";
  const resolveWith = (path: string) =>
    client.callTool({ name: "markspot_resolve_annotation", arguments: { id: note.id, reply: "Corrigé.", changes: [{ path, diff }] } });
  const absolute = await resolveWith(join(process.cwd(), "package.json"));
  assert.equal(absolute.isError, true, "an absolute path is refused");
  assert.equal((await store.get(note.id))?.resolution, null, "and the note stays open");
  const first = await resolveWith("package.json");
  assert.match(JSON.stringify(first.content), /Resolved note 1/);
  const again = await client.callTool({ name: "markspot_resolve_annotation", arguments: { id: note.id, reply: "Corrigé." } });
  assert.match(JSON.stringify(again.content), /Resolved note 1/);

  const kept = (await store.get(note.id))?.resolution;
  assert.deepEqual(kept?.changes?.map(({ path, diff }) => ({ path, diff })), [{ path: "package.json", diff: "@@ -1 +1 @@\n-{\n+{ " }]);
  assert.match(kept?.changes?.[0]?.after ?? "", /^[0-9a-f]{64}$/, "the session's folder is the server's");
  assert.equal(kept?.project?.name, basename(process.cwd()));

  // The person answers: the note is open again, and the next answer joins the thread instead of taking the place of the first.
  const seen = (await store.get(note.id))!.resolution!.resolvedAt;
  const newer = { rect: note.captures.zone!.rect, width: 1, height: 1 };
  const NEWER_PNG = Buffer.concat([PNG, Buffer.from([0])]); // told apart from the first screenshots
  const replied = await store.reply(note.id, { turnId: "01JD8000000000000000000003", resolvedAt: seen, text: "? pourquoi 37 px", captures: { zone: newer, context: newer }, pngs: { zone: NEWER_PNG, context: NEWER_PNG } });
  assert.equal(replied.kind, "replied");
  const readThread = async () => {
    const { content: parts } = (await client.callTool({ name: "markspot_get_annotation", arguments: { id: note.id } })) as { content: Array<{ type: string; text?: string; data?: string }> };
    return { text: parts[0]!.text!, images: parts.slice(1).map((p) => p.data) };
  };
  const inOrder = (text: string, parts: string[]) => {
    const at = parts.map((part) => text.indexOf(part));
    assert.ok(at.every((place, i) => place > (at[i - 1] ?? 0)), `${parts.join(" > ")}: ${at}`);
  };
  const asked = await readThread();
  inOrder(asked.text, ["Le bouton déborde", "Corrigé.", "? pourquoi 37 px"]);
  assert.match(asked.text, /change no file/, "the last message is a question");
  assert.deepEqual(asked.images, [NEWER_PNG, NEWER_PNG].map((png) => png.toString("base64")), "the images are those of the reply");
  const answered = await client.callTool({ name: "markspot_resolve_annotation", arguments: { id: note.id, reply: "Elle vient de layout.css." } });
  assert.match(JSON.stringify(answered.content), /Resolved note 1/);
  inOrder((await readThread()).text, ["Le bouton déborde", "Corrigé.", "? pourquoi 37 px", "Elle vient de layout.css."]);

  // Listening mode: a note created during the wait wakes the call.
  const second = { ...note, id: "01JD8000000000000000000002" } as typeof note;
  const waiting = client.callTool({ name: "markspot_wait_for_annotations", arguments: { after_seq: 1, timeout_seconds: 20 } });
  setTimeout(() => void store.create(second, { zone: PNG, context: PNG }), 1000);
  const woke = await waiting;
  const wokeData = woke.structuredContent as { last_seq: number; annotations: Array<{ id: string }> };
  assert.deepEqual(wokeData.annotations.map((a) => a.id), [second.id]);
  const quiet = await client.callTool({
    name: "markspot_wait_for_annotations",
    arguments: { after_seq: wokeData.last_seq, timeout_seconds: 5 },
  });
  assert.deepEqual((quiet.structuredContent as { annotations: unknown[] }).annotations, []);

  // Without a channel, the wait tool announces the session and receives a "Send to Claude" dispatch aimed at it.
  const waitProject = basename(process.cwd());
  assert.ok((await store.listeners("http://localhost:3000/prix")).some((l) => l.name === waitProject), "the waiting session is listed in the page");
  const waitingSend = client.callTool({ name: "markspot_wait_for_annotations", arguments: { after_seq: 999, timeout_seconds: 20 } });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await store.send([second.id], "http://localhost:3000/prix", waitProject)).kind, "sent");
  const delivered = (await waitingSend).structuredContent as { dispatch_id?: string; last_seq: number; annotations: Array<{ id: string }> };
  assert.ok(delivered.dispatch_id, "the send wakes the wait call");
  assert.deepEqual(delivered.annotations.map((a) => a.id), [second.id]);
  assert.equal(delivered.last_seq, 999, "last_seq does not move on a send");

  const noState = await client.callTool({ name: "markspot_clear_annotations", arguments: {} });
  assert.equal(noState.isError, true, "clear without state must be refused");
  const badId = await client.callTool({ name: "markspot_get_annotation", arguments: { id: "../etc" } });
  assert.equal(badId.isError, true);

  const cleared = await client.callTool({ name: "markspot_clear_annotations", arguments: { state: "resolved" } });
  assert.match(JSON.stringify(cleared.content), /Deleted 1 note/); // the resolved note; the second one stays open

  const instructions = client.getInstructions() ?? "";
  // Without --agent: the instructions of Claude Code, to the letter.
  const listenCommand = join(binDirOf(paths.keyFile), currentPlatform() === "win32" ? "markspot.bat" : "markspot");
  assert.equal(instructions, `To listen for notes the user sends with the "Send to Claude" button (« Envoyer à Claude » in the French UI), run \`"${listenCommand}" listen --name <this project's folder name>\` as a background command (keep the quotes); it stays silent, then exits when notes arrive (exit 0, prints them), or after an hour (exit 2) unless the user turned on "Permanent listening". Relaunch it before handling the notes. Exit 4 means that T3 Code already delivers the notes to this session: do not run it again.`);
  assert.deepEqual((await store.listeners("http://localhost:3000/prix")).map((l) => l.agent), [undefined]);
  await client.close();

  // Codex: its own instructions, no channel even if asked, its name on the page and on its reply.
  const codex = new Client({ name: "codex-mcp-client", version: "1.0.0" });
  await codex.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/cli.js", "mcp", "--agent", "codex"], env: { ...env, MARKSPOT_CHANNEL: "1" } }));
  assert.match(codex.getInstructions() ?? "", /markspot_wait_for_annotations with timeout_seconds 600[^]*Do not run `markspot listen`/);
  assert.equal(codex.getServerCapabilities()?.experimental, undefined);
  const third = { ...note, id: "01JD8000000000000000000003" } as typeof note;
  await store.create(third, { zone: PNG, context: PNG });
  // Two Codex sessions, with open notes of the user: nothing is given before the click, then only to the chosen one.
  const otherProject = join(home, "autre-projet");
  await mkdir(otherProject);
  const otherCodex = new Client({ name: "codex-mcp-client", version: "1.0.0" });
  await otherCodex.connect(new StdioClientTransport({ command: process.execPath, args: [join(process.cwd(), "dist/cli.js"), "mcp", "--agent", "codex"], cwd: otherProject, env }));
  const wait = (session: Client, timeout_seconds: number) => session.callTool({ name: "markspot_wait_for_annotations", arguments: { after_seq: 0, timeout_seconds } });
  const nothing = { last_seq: 0, more: false, annotations: [] };
  assert.ok((await store.list({ state: "open" })).length >= 2);
  for (const early of await Promise.all([wait(codex, 5), wait(otherCodex, 5)])) assert.deepEqual(early.structuredContent, nothing, "open notes that were not sent stay out");
  const [codexWait, otherWait] = [wait(codex, 20), wait(otherCodex, 8)];
  const findCodex = async () => (await store.listeners("http://localhost:3000/prix")).find((l) => l.agent === "codex" && l.name === waitProject);
  let codexListener = await findCodex();
  for (let i = 0; i < 50 && !codexListener; i++) {
    await new Promise((r) => setTimeout(r, 100));
    codexListener = await findCodex();
  }
  assert.equal(codexListener?.name, waitProject);
  assert.deepEqual(await store.send([third.id], "http://localhost:3000/prix", waitProject, codexListener!.host, codexListener!.dir, "codex"), { kind: "sent", to: waitProject, host: codexListener!.host, dir: codexListener!.dir, agent: "codex", listening: 1 });
  const got = (await codexWait).structuredContent as { dispatch_id?: string; annotations: Array<{ id: string }> };
  assert.ok(got.dispatch_id);
  assert.deepEqual(got.annotations.map((a) => a.id), [third.id]);
  assert.deepEqual((await otherWait).structuredContent, nothing, "the other session gets nothing");
  await otherCodex.close();
  await codex.callTool({ name: "markspot_resolve_annotation", arguments: { id: third.id, reply: "Corrigé." } });
  assert.deepEqual((await store.get(third.id))?.resolution?.author, { kind: "agent", id: "codex", name: "Codex" });
  await codex.close();

  // Channel: started as by `markspot claude`, the server announces itself, takes the dispatch aimed at it and
  // pushes it into the session, without data from the page; on closing, its heartbeat disappears.
  const project = join(home, "projet-canal");
  await mkdir(project);
  const pushed: Array<{ content: string; meta: Record<string, string> }> = [];
  const channelClient = new Client({ name: "markspot-smoke", version: "1.0.0" });
  channelClient.fallbackNotificationHandler = async (n) => {
    if (n.method === "notifications/claude/channel") pushed.push(n.params as (typeof pushed)[number]);
  };
  await channelClient.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.cwd(), "dist/cli.js"), "mcp"],
      cwd: project,
      env: { ...env, MARKSPOT_CHANNEL: "1" },
    }),
  );
  assert.ok(channelClient.getServerCapabilities()?.experimental?.["claude/channel"], "the channel capability is declared");
  let listeners = await store.listeners("http://localhost:3000/prix");
  for (let i = 0; i < 30 && listeners.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 200));
    listeners = await store.listeners("http://localhost:3000/prix");
  }
  assert.deepEqual(listeners.map((l) => l.name), ["projet-canal"], "the MCP server announces its session");
  const sent = await store.send([second.id], "http://localhost:3000/prix", "projet-canal");
  assert.equal(sent.kind, "sent");
  for (let i = 0; i < 50 && pushed.length === 0; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(pushed.length, 1, "the send reaches the session as a channel message");
  assert.match(pushed[0]!.content, new RegExp(second.id));
  assert.match(pushed[0]!.content, /Le bouton déborde/);
  assert.doesNotMatch(pushed[0]!.content, /#acheter|\/prix/, "no page data in the channel message");
  assert.equal(pushed[0]!.meta.notes, "1");
  await channelClient.close();
  for (let i = 0; i < 25 && (await store.listeners("http://localhost:3000/prix")).length > 0; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.deepEqual(await store.listeners("http://localhost:3000/prix"), [], "the heartbeat goes away with the session");
  console.error("MCP smoke test passed");
} finally {
  await rm(home, { recursive: true, force: true });
}
