// markspot listen: waits for a "Send to Claude" dispatch, prints it and exits.
// A Claude Code session runs it as a background task: it is only woken when the process
// exits, so the wait costs no Claude turn.
// Exit codes: 0 notes received, 2 timeout reached, 3 parent session gone.

import { hostname } from "node:os";
import { ulid } from "ulid";
import { renderDispatch } from "../mcp/render.ts";
import { beat, claimNext, cleanName, completeClaim, notesToDeliver, projectOf, releaseClaim, removeBeat, type Listener } from "../store/dispatch.ts";
import { loadConfig, openAgentStore } from "../store/store.ts";
import { actsWithoutAsking } from "./claude-command.ts";

const BEAT_MS = 10_000;
const SCAN_MS = 2_000;

export async function listen(options: { urlPrefix: string; timeoutSeconds: number; name: string }): Promise<number> {
  const config = await loadConfig();
  const auth = config.dispatchKey && config.consumedDir ? { key: config.dispatchKey, consumedDir: config.consumedDir } : null;
  if (!auth) {
    process.stderr.write("markspot: no dispatch key on this machine. Run markspot install (and copy the key from your other machine with markspot key).\n");
    return 1;
  }
  const store = await openAgentStore(config);
  const me: Listener = {
    id: ulid(),
    name: cleanName(options.name),
    ...projectOf(cleanName(options.name), process.cwd()),
    urlPrefix: options.urlPrefix,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    host: hostname(),
    ...(actsWithoutAsking() ? { bypass: true } : {}),
  };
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
  const stop = () => void removeBeat(config.dataDir, me.id).finally(() => process.exit(130));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const deadline = Date.now() + Math.max(5, options.timeoutSeconds) * 1000;
  let lastBeat = 0;
  try {
    while (Date.now() < deadline) {
      if (!parentAlive()) return 3; // orphan: do not steal the dispatches of another session
      if (Date.now() - lastBeat >= BEAT_MS) {
        await beat(config.dataDir, me);
        lastBeat = Date.now();
      }
      const dispatch = await claimNext(config.dataDir, me, auth);
      if (dispatch) {
        const open = await notesToDeliver(store, dispatch, me);
        if (open.length === 0) {
          await completeClaim(config.dataDir, dispatch, me, auth); // already resolved in the meantime: keep listening
          continue;
        }
        const text = `${renderDispatch(dispatch.id, open)}\n`;
        const written = await new Promise<boolean>((resolve) => process.stdout.write(text, (error) => resolve(!error)));
        if (!written) {
          await releaseClaim(config.dataDir, dispatch, me);
          return 1;
        }
        await completeClaim(config.dataDir, dispatch, me, auth);
        return 0;
      }
      await new Promise((r) => setTimeout(r, SCAN_MS));
    }
    process.stdout.write(`Markspot: no note sent in ${options.timeoutSeconds} s. Run markspot listen again to keep listening.\n`);
    return 2;
  } finally {
    await removeBeat(config.dataDir, me.id);
  }
}
