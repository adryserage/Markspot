// The markspot_wait_for_annotations tool as a listener: a session that calls it ("listen to my
// annotations" without a channel) announces itself in "Send to" and gets the dispatches meant for it.
// The tool's return confirms receipt: no receipt to wait for, like `markspot listen`.
// The heartbeat lasts during the wait and WAIT_LINGER_MS after: a session that no longer calls the
// tool disappears from the page instead of staying there without ever taking the dispatches.

import { hostname } from "node:os";
import { ulid } from "ulid";
import type { Thread } from "../core/model.ts";
import type { Agent } from "../core/protocol.ts";
import {
  beat,
  claimNext,
  cleanName,
  completeClaim,
  notesToDeliver,
  pendingWork,
  projectOf,
  releaseClaim,
  removeBeat,
  type Dispatch,
  type DispatchAuth,
  type Listener,
} from "../store/dispatch.ts";
import type { AgentStore } from "../store/store.ts";

const WAIT_LINGER_MS = 10 * 60 * 1000;
const BEAT_MS = 10_000;

export interface WaitListener {
  /** A dispatch for this session and its notes still open, or null. Announces the session. */
  next(): Promise<{ dispatch: Dispatch; open: Thread[] } | null>;
  /** The call returned these notes: the dispatch is delivered. */
  complete(dispatch: Dispatch): Promise<void>;
  /** The call was cancelled: the dispatch goes back in the queue. */
  release(dispatch: Dispatch): Promise<void>;
  stop(): Promise<void>;
}

export function startWaitListener(options: {
  dataDir: string;
  store: AgentStore;
  name: string;
  auth: DispatchAuth;
  /** The session acts without asking (--dangerously-skip-permissions). */
  bypass?: boolean;
  /** Only for another agent than Claude Code. */
  agent?: Agent;
  lingerMs?: number;
  beatMs?: number;
}): WaitListener {
  const { dataDir, store, auth } = options;
  const lingerMs = options.lingerMs ?? WAIT_LINGER_MS;
  const beatMs = options.beatMs ?? BEAT_MS;
  let me: Listener | null = null;
  let timer: NodeJS.Timeout | undefined;
  let lastCall = 0;
  /** The heartbeat being written: stop waits for it, otherwise it would rewrite the file that stop removes. */
  let beating: Promise<void> = Promise.resolve();

  const tick = async () => {
    if (!me) return;
    if (Date.now() - lastCall > lingerMs) {
      clearInterval(timer);
      timer = undefined;
      const gone = me;
      me = null; // the next call announces itself again
      await removeBeat(dataDir, gone.id).catch(() => undefined);
      return;
    }
    beating = beat(dataDir, me).catch(() => undefined);
    await beating;
  };

  return {
    async next() {
      lastCall = Date.now();
      if (!me) {
        me = {
          id: ulid(),
          name: cleanName(options.name),
          ...projectOf(cleanName(options.name), process.cwd()),
          urlPrefix: "",
          startedAt: new Date().toISOString(),
          pid: process.pid,
          host: hostname(),
          ...(options.bypass ? { bypass: true } : {}),
          ...(options.agent ? { agent: options.agent } : {}),
        };
        await beat(dataDir, me).catch(() => undefined);
        timer = setInterval(() => void tick(), beatMs);
        timer.unref();
      }
      // Empty queue: one read of the folder, without writing to the share every 2 s.
      if ((await pendingWork(dataDir)) === "") return null;
      for (;;) {
        const dispatch = await claimNext(dataDir, me, auth);
        if (!dispatch) return null;
        const open = await notesToDeliver(store, dispatch, me);
        if (open.length > 0) return { dispatch, open };
        await completeClaim(dataDir, dispatch, me, auth); // already resolved: move on to the next one
      }
    },
    async complete(dispatch) {
      lastCall = Date.now();
      if (me) await completeClaim(dataDir, dispatch, me, auth);
    },
    async release(dispatch) {
      if (me) await releaseClaim(dataDir, dispatch, me);
    },
    async stop() {
      clearInterval(timer);
      await beating;
      if (me) await removeBeat(dataDir, me.id).catch(() => undefined); // a second stop also waits for the removal
      me = null;
    },
  };
}
