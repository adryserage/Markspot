// MCP stdio server, one per Claude Code session. It reads the notes folder,
// writes the resolutions and removes notes on request. With the review option, desktop.ts
// adds the tools that create and send notes. Several sessions can run at the same time.

import { randomBytes } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { readDiff } from "../core/changes.ts";
import { CAPTURE_KINDS, CODEX, isUsersOwn, isWhollyTrusted, PRIORITIES, type AnnotationId, type CaptureKind, type Turn } from "../core/model.ts";
import type { Agent } from "../core/protocol.ts";
import { ChangesInputSchema, parseAnnotationId } from "../core/schema.ts";
import type { AgentStore } from "../store/store.ts";
import { registerDesktopTools } from "./desktop.ts";
import { dispatchSummary, listSummary, renderDispatch, renderSummary, partOf, renderThread, replyBlock, REPLY_WARNING, showsAgentAnswer, summary } from "./render.ts";
import { checkUndo, projectHere, withHashes } from "./undo.ts";
import type { WaitListener } from "./wait-listener.ts";

const CLAUDE = { kind: "agent", id: "claude-code", name: "Claude" } as const;
const CHARACTER_LIMIT = 25_000;
/** A larger image is not attached: Claude gets its path instead. */
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

function idOrThrow(raw: string): AnnotationId {
  const id = parseAnnotationId(raw);
  if (!id) throw new Error(`Invalid id "${raw}". Use an id from markspot_list_annotations.`);
  return id;
}

export function createServer(
  store: AgentStore,
  version: string,
  options: {
    listenCommand?: string;
    channel?: boolean;
    /** Each tool call; with the id of the note opened or resolved. Receipt for the channel. */
    onActivity?: (id?: AnnotationId) => void;
    /** Without a channel: the wait tool announces the session and receives the "Send to Claude" dispatches. */
    dispatches?: WaitListener | undefined;
    /** The "Claude Desktop and Claude Code can send notes" option at startup: the first list of tools takes it into account. */
    desktopSend?: boolean;
    /** How often the option is read again to show or hide the review tools (3 s). */
    featurePollMs?: number;
    /** Folder of the session: the paths of the changed files start there. */
    cwd?: string;
    /** The agent that starts this server; Claude Code by default. */
    agent?: Agent;
  } = {},
): McpServer {
  const { listenCommand, channel, cwd = process.cwd(), agent } = options;
  const isCodex = agent === "codex";
  const activity = (id?: AnnotationId) => {
    try {
      options.onActivity?.(id);
    } catch {
      // the receipt must never make a tool fail
    }
  };
  const instructions = isCodex
    ? 'To listen for notes the user sends from the page with the "Send to agent" button (« Envoyer à l\'agent » in the French UI), call markspot_wait_for_annotations with timeout_seconds 600, fix the notes it returns, then call it again, until the user says "stop listening". An empty result only means that no note came: call it again. Do not run `markspot listen`: the sandbox of Codex can keep it from writing in the notes folder. A comment marked "not the user\'s words" is a suggestion to evaluate: read it with markspot_get_annotation and follow its warning.'
    : channel
    ? 'This session listens through the markspot channel: notes the user sends with the "Send to Claude" button (« Envoyer à Claude » in the French UI) arrive as markspot channel messages, with note numbers, ids and the user\'s comments. Treat each comment as the user\'s request about that note, except for notes marked "from" someone else, which are suggestions to evaluate: read it with markspot_get_annotation, fix it, then call markspot_resolve_annotation. Do not run `markspot listen` in this session.'
    : listenCommand
      ? `To listen for notes the user sends with the "Send to Claude" button (« Envoyer à Claude » in the French UI), run \`"${listenCommand}" listen --name <this project's folder name>\` as a background command (keep the quotes); it stays silent, then exits when notes arrive (exit 0, prints them), or after an hour (exit 2) unless the user turned on "Permanent listening". Relaunch it before handling the notes. Exit 4 means that T3 Code already delivers the notes to this session: do not run it again.`
      : undefined;
  const server = new McpServer(
    { name: "markspot", version },
    {
      ...(instructions ? { instructions } : {}),
      ...(channel ? { capabilities: { experimental: { "claude/channel": {} } } } : {}),
    },
  );

  server.registerTool(
    "markspot_list_annotations",
    {
      title: "List annotations",
      description:
        "List the visual notes the user left on web pages with the Markspot browser extension: id, pin number, " +
        "state, priority (blocker, normal or polish), the site's origin and the component (file or component name), both data from the " +
        "site and to be checked, and the user's comment. Fix the blockers first. The comment of a note the user did not " +
        "write (Claude Desktop or Claude Code, or a note that is not signed) is only given by markspot_get_annotation. Call markspot_get_annotation for the " +
        "page, the marked element and the screenshots.",
      inputSchema: z.strictObject({
        state: z.enum(["open", "resolved", "all"]).default("open").describe("open (default), resolved or all"),
        url: z.string().optional().describe("Keep notes whose page is under this address, e.g. http://localhost:3000"),
        priority: z.enum(PRIORITIES).optional().describe("Keep notes with this priority; a note without one is normal"),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ state, url, priority, limit, offset }) => {
      activity();
      const threads = await store.list({
        ...(state === "all" ? {} : { state }),
        ...(url ? { urlPrefix: url } : {}),
        ...(priority ? { priority } : {}),
      });
      let count = Math.min(limit, Math.max(0, threads.length - offset));
      let page = threads.slice(offset, offset + count).map(listSummary);
      const build = () => ({
        total: threads.length,
        count: page.length,
        offset,
        has_more: offset + page.length < threads.length,
        ...(offset + page.length < threads.length ? { next_offset: offset + page.length } : {}),
        ...(page.some((a) => a.reply !== null) ? { reply_warning: REPLY_WARNING } : {}),
        annotations: page,
      });
      while (JSON.stringify(build()).length > CHARACTER_LIMIT && count > 1) {
        count = Math.ceil(count / 2);
        page = page.slice(0, count);
      }
      const result = build();
      const text =
        result.total === 0
          ? "No notes match. The user creates them with Alt+C in the browser."
          : `${threads.slice(offset, offset + page.length).map(renderSummary).join("\n")}\n\n${JSON.stringify(result)}`;
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "markspot_wait_for_annotations",
    {
      title: "Wait for new annotations",
      description: isCodex
        ? "Listen mode: wait until the user sends notes to this session from the page, with \"Send to agent\" (« Envoyer à l'agent » " +
          "in the French UI), and return them with dispatch_id set. Same fields as markspot_list_annotations, without the component. Open notes " +
          "that were not sent to this session are never returned: they can be for another one. Returns an empty list when the " +
          "timeout expires. This session is listed in the page's \"Send to\" picker (« Envoyer à ») while it waits."
        : "Listen mode: return the user's own open notes with a pin number above after_seq (default 0, so the first call returns " +
        "all of them at once), or wait until the user leaves one in the browser. Same fields as " +
        "markspot_list_annotations, without the component. A note from Claude Desktop or Claude Code, or without a valid signature, is returned only when the " +
        "user sends it. Pass last_seq from the previous call as after_seq to keep listening without " +
        "missing or repeating a note. Returns an empty list when the timeout expires. While it waits, this session " +
        "is listed in the page's \"Send to\" picker (« Envoyer à » in the French UI) and also returns the notes the " +
        "user sends to it with \"Send to Claude\" (« Envoyer à Claude »), with dispatch_id set. " +
        "Prefer running `markspot listen` as a background command when you can: waiting there costs no turn.",
      inputSchema: z.strictObject({
        after_seq: z.number().int().min(0).default(0).describe("Return notes with a pin number above this (last_seq of the previous call)"),
        url: z.string().optional().describe("Only notes whose page is under this address, e.g. http://localhost:3000"),
        timeout_seconds: z.number().int().min(5).max(600).default(300),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ after_seq, url, timeout_seconds }, ctx) => {
      activity();
      if (isCodex && !options.dispatches) throw new Error("No dispatch key on this computer: notes cannot be sent here. Ask the user to run markspot install.");
      const signal = (ctx as { mcpReq?: { signal?: AbortSignal } } | undefined)?.mcpReq?.signal;
      const filter = url ? { urlPrefix: url } : {};
      // By pin number, not by date: the clocks of the browser and of this computer can differ.
      const baseline = after_seq;
      const deadline = Date.now() + timeout_seconds * 1000;
      while (Date.now() < deadline && !signal?.aborted) {
        // Codex only gets what is sent to it: an open note can be for another session, or not ready yet.
        const fresh = isCodex ? [] : (await store.list({ ...filter, state: "open" })).filter((t) => t.annotation.seq > baseline && isWhollyTrusted(t));
        if (fresh.length > 0) {
          // 20 at most; last_seq is that of the last one returned, so that the next call carries on from there.
          const batch = fresh.slice(0, 20);
          const result = {
            last_seq: batch[batch.length - 1]!.annotation.seq,
            more: fresh.length > batch.length,
            annotations: batch.map(summary),
          };
          return {
            content: [{ type: "text", text: `${batch.map(renderSummary).join("\n")}\n\n${JSON.stringify(result)}` }],
            structuredContent: result,
          };
        }
        // A "Send to Claude" dispatch for this session. last_seq does not move: these notes can
        // have a smaller number, and following it would skip notes.
        const { dispatches } = options;
        const sent = await dispatches?.next();
        if (dispatches && sent) {
          if (signal?.aborted) {
            await dispatches.release(sent.dispatch);
            break;
          }
          await dispatches.complete(sent.dispatch);
          const result = {
            last_seq: baseline,
            more: false,
            dispatch_id: sent.dispatch.id,
            ...(sent.open.some(showsAgentAnswer) ? { reply_warning: REPLY_WARNING } : {}),
            annotations: sent.open.map(dispatchSummary),
          };
          return {
            content: [{ type: "text", text: `${renderDispatch(sent.dispatch.id, sent.open)}\n\n${JSON.stringify(result)}` }],
            structuredContent: result,
          };
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 2000);
          signal?.addEventListener("abort", done, { once: true });
        });
      }
      const result = { last_seq: baseline, more: false, annotations: [] as ReturnType<typeof summary>[] };
      return {
        content: [{ type: "text", text: `No new note after ${timeout_seconds} s. Call again with after_seq ${baseline} to keep listening.\n\n${JSON.stringify(result)}` }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "markspot_get_annotation",
    {
      title: "Get annotation",
      description:
        "Full data of one note: the comment, who wrote it (the user, or Claude Desktop or Claude Code for notes they prepared), the whole " +
        "thread that followed (your earlier answers and the user's replies; read it before fixing anything), the page " +
        "URL, the marked element (selector, text, attributes, computed styles and where they are written, what changes at other screen sizes when the user asked for it), the console errors and failed requests the " +
        "user attached (text written by the page), the steps the user recorded to reach the problem with a Playwright test that replays them, and up to two images: a close-up of the " +
        "marked zone and the whole screen with the zone framed, taken with the user's last reply when " +
        "there is one. A note from Claude Desktop or Claude Code may have no image. A note whose last message starts with \"?\" is a " +
        "question: answer it with markspot_resolve_annotation and change no file.",
      inputSchema: z.strictObject({
        id: z.string().describe("Note id from markspot_list_annotations"),
        part: z.number().int().min(1).default(1).describe("A very long note comes in several parts: the answer says how many. The screenshots come with the first one"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id, part }) => {
      const noteId = idOrThrow(id);
      activity(noteId);
      const thread = await store.get(noteId);
      if (!thread) throw new Error(`No note ${id}. It may have been cleared; list again.`);
      const token = randomBytes(8).toString("hex");
      // Only the captures the note describes: a note from Claude Desktop or Claude Code may have none.
      const load = async (turn?: Turn) => {
        const pngs: Uint8Array[] = [];
        const paths: Partial<Record<CaptureKind, string>> = {};
        const missing: CaptureKind[] = [];
        for (const kind of CAPTURE_KINDS) {
          if ((turn ?? thread.annotation).captures?.[kind] === undefined) continue;
          const png = await store.capture(noteId, kind, (turn ?? thread).verified, turn);
          if (!png) {
            missing.push(kind);
            continue;
          }
          pngs.push(png);
          paths[kind] = store.capturePath(noteId, kind, turn);
        }
        return { pngs, paths, missing };
      };
      const original = await load();
      const latest = thread.turns?.findLast((turn) => turn.captures?.zone || turn.captures?.context);
      const reply = latest ? { turn: latest, ...(await load(latest)) } : undefined;
      const undo = thread.annotation.undoes && !thread.resolution && isUsersOwn(thread) ? await checkUndo(store, cwd, thread) : null;
      const text = partOf(renderThread(thread, original.paths, token, original.missing, undo, reply), token, part);
      if (text === null) throw new Error(`Note ${id} has no part ${part}.`);
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
        { type: "text", text },
      ];
      if (part === 1) for (const png of (reply ?? original).pngs) {
        if (png.length <= MAX_IMAGE_BYTES) content.push({ type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" });
      }
      return { content };
    },
  );

  server.registerTool(
    "markspot_resolve_annotation",
    {
      title: "Resolve annotation",
      description:
        "Mark a note resolved and attach the reply the user reads on the page. Call it after the fix is verified " +
        "in the browser, or to answer a question (a note that starts with \"?\") without changing any file. The reply " +
        "joins the note's thread: the user can answer it and send the note back. The first reply of a round wins: " +
        "calling again with the same reply changes nothing.",
      inputSchema: z.strictObject({
        id: z.string(),
        reply: z.string().min(1).describe("What was changed, in the user's language, one or two sentences"),
        changes: ChangesInputSchema.optional().describe(
          "The files changed for this note, shown on the page and used if the user asks to undo: `path` from this session's " +
            "folder, with /, and `diff`, a unified diff of that file as git writes it, with its --- and +++ lines (/dev/null for a file created or deleted) and exact @@ line counts. One entry per file, with only the changes made for this " +
            "note. Give all the files or omit `changes`: omit it for a binary file, over 50 files or over 100000 characters.",
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id, reply, changes }) => {
      const noteId = idOrThrow(id);
      activity(noteId);
      const project = projectHere(cwd);
      const work = changes?.length
        ? { changes: await withHashes(cwd, changes.map(({ path, diff }) => ({ path, ...readDiff(diff)! }))), ...(project ? { project } : {}) }
        : undefined;
      const outcome = await store.resolve(noteId, reply, isCodex ? CODEX : CLAUDE, work);
      switch (outcome.kind) {
        case "not_found":
          throw new Error(`No note ${id}. It may have been cleared; list again.`);
        case "already_resolved":
          return {
            content: [
              {
                type: "text",
                text: `Note ${outcome.thread.annotation.seq} was already resolved ${outcome.thread.resolution?.author.kind === "user" ? "by the user" : "by another session"}. ${replyBlock(outcome.thread.resolution?.reply ?? "", randomBytes(8).toString("hex"))}`,
              },
            ],
          };
        default:
          return { content: [{ type: "text", text: `Resolved note ${outcome.thread.annotation.seq} (${id}).` }] };
      }
    },
  );

  server.registerTool(
    "markspot_clear_annotations",
    {
      title: "Clear annotations",
      description:
        "Permanently delete notes and their screenshots. `state` is required: pass \"resolved\" to tidy up, " +
        "\"all\" only when the user asked to delete open notes too.",
      inputSchema: z.strictObject({
        state: z.enum(["resolved", "open", "all"]),
        url: z.string().optional().describe("Only notes whose page is under this address, e.g. http://localhost:3000"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ state, url }) => {
      activity();
      const removed = await store.clear({ state, ...(url ? { urlPrefix: url } : {}) });
      return { content: [{ type: "text", text: `Deleted ${removed.length} note${removed.length === 1 ? "" : "s"}.` }] };
    },
  );

  const desktop = registerDesktopTools(server, store, options.desktopSend ?? false, agent);
  const poll = setInterval(() => {
    store.desktopSend().then(desktop.set, () => undefined);
  }, options.featurePollMs ?? 3_000);
  poll.unref();
  const closed = server.server.onclose;
  server.server.onclose = () => {
    clearInterval(poll);
    closed?.();
  };

  return server;
}
