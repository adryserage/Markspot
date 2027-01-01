// markspot listen: waits for a "Send to Claude" dispatch, prints it and exits.
// A Claude Code session runs it as a background task: it is only woken when the process
// exits, so the wait costs no Claude turn.
// Exit codes: 0 notes received, 2 limit reached, 3 parent session gone, 4 T3 Code already
// delivers the notes to this session. The limit is --timeout, or an
// hour; with the "Permanent listening" option and no --timeout, there is none.

import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { ulid } from "ulid";
import { renderDispatch } from "../mcp/render.ts";
import { beat, claimNext, cleanName, completeClaim, liveListeners, notesToDeliver, projectOf, releaseClaim, removeBeat, type Listener } from "../store/dispatch.ts";
import { loadConfig, openAgentStore } from "../store/store.ts";
import { actsWithoutAsking } from "./claude-command.ts";

const BEAT_MS = 10_000;
const SCAN_MS = 2_000;
const DEFAULT_SECONDS = 3600;

/** The parent of a process; null where it cannot be read (Windows). */
const parentOf = (pid: number) =>
  new Promise<string | null>((done) => execFile("ps", ["-o", "ppid=", "-p", String(pid)], (error, out) => done(error ? null : out.trim())));

export async function listen(options: { urlPrefix: string; timeoutSeconds: number | null; name: string }): Promise<number> {
  const config = await loadConfig();
  const auth = config.dispatchKey && config.consumedDir ? { key: config.dispatchKey, consumedDir: config.consumedDir } : null;
  if (!auth) {
    process.stderr.write("markspot: no dispatch key on this machine. Run markspot install (and copy the key from your other machine with markspot key).\n");
    return 1;
  }
  const store = await openAgentStore(config);
  // Codex gives this variable to the commands it runs.
  const codex = Boolean(process.env.CODEX_THREAD_ID);
  const me: Listener = {
    id: ulid(),
    name: cleanName(options.name),
    ...projectOf(cleanName(options.name), process.cwd()),
    urlPrefix: options.urlPrefix,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    host: hostname(),
    ...(actsWithoutAsking(process.env, process.ppid, codex ? "codex" : "claude-code") ? { bypass: true } : {}),
    ...(codex ? { agent: "codex" as const } : {}),
  };
  // T3 Code's relay announces each of its conversations under this id and delivers their notes itself.
  const thread = process.env.T3CODE_THREAD_ID;
  const relayId = thread ? `t3-${thread.replace(/[^A-Za-z0-9-]/g, "-")}` : null;
  const parent = process.ppid;
  // On Windows, ppid does not change when the parent dies: check that it still exists.
  const parentAlive = () => {
    if (process.ppid !== parent) return false;
    try {
      process.kill(parent, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  // Claude Code starts this command through a shell, which can outlive a session that was killed.
  const session = await parentOf(parent);
  const sessionAlive = async () => {
    const now = await parentOf(parent);
    return session === null || now === null || now === session;
  };
  const stop = () => void removeBeat(config.dataDir, me.id).finally(() => process.exit(130));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const seconds = options.timeoutSeconds ?? DEFAULT_SECONDS;
  const deadline = Date.now() + seconds * 1000;
  // Read again at each turn once the hour has passed: the option also applies to a session that already listens.
  // One failed read on a shared folder also says "off": only three in a row end a wait.
  let offs = 0;
  const over = async () => {
    if (Date.now() < deadline) return false;
    if (options.timeoutSeconds !== null) return true;
    offs = (await store.alwaysListen()) ? 0 : offs + 1;
    return offs >= 3;
  };
  let lastBeat = 0;
  let cut = false; // said once
  /** The exit code, or null to go on waiting. */
  const look = async (): Promise<number | null> => {
    if (Date.now() - lastBeat >= BEAT_MS) {
      if (!(await sessionAlive())) return 3;
      // Before the first beat, so this session is never listed twice; then again, for a relay that comes back.
      if (relayId && (await liveListeners(config.dataDir)).some((l) => l.id === relayId)) {
        process.stdout.write("Markspot: T3 Code already delivers the notes to this session. Nothing to start: do not run markspot listen again.\n");
        return 4;
      }
      await beat(config.dataDir, me);
      lastBeat = Date.now();
    }
    for (let dispatch; (dispatch = await claimNext(config.dataDir, me, auth)); ) {
      const open = await notesToDeliver(store, dispatch, me);
      if (open.length > 0) {
        const text = `${renderDispatch(dispatch.id, open)}\n`;
        const written = await new Promise<boolean>((resolve) => process.stdout.write(text, (error) => resolve(!error)));
        // The session has the notes, or is gone: an error of the folder changes nothing to that.
        await (written ? completeClaim(config.dataDir, dispatch, me, auth) : releaseClaim(config.dataDir, dispatch, me)).catch(() => undefined);
        return written ? 0 : 1;
      }
      await completeClaim(config.dataDir, dispatch, me, auth); // already resolved in the meantime: keep listening
    }
    return null;
  };
  try {
    while (!(await over())) {
      if (!parentAlive()) return 3; // orphan: do not steal the dispatches of another session
      const code = await look().catch((error: Error) => {
        if (lastBeat === 0) throw error; // never worked: the folder is wrong, not cut off
        if (!cut) process.stderr.write(`Markspot: the notes folder cannot be read (${error.message}). Still listening, in case it comes back.\n`);
        cut = true;
        return null; // share cut off: try again next round
      });
      if (code !== null) return code;
      await new Promise((r) => setTimeout(r, SCAN_MS));
    }
    process.stdout.write(`Markspot: no note sent in ${seconds} s. Run markspot listen again to keep listening.\n`);
    return 2;
  } finally {
    await removeBeat(config.dataDir, me.id).catch(() => undefined); // it goes stale by itself
  }
}
