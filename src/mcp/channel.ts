// Claude Code channel: the MCP server of a session listens itself for "Send to Claude"
// dispatches and pushes them into the session, which wakes up even when idle.
// Active only when the session was started with the channels flag (MARKSPOT_CHANNEL=1,
// set by `markspot claude` and `markspot launch`).
//
// Claude Code does not confirm receipt and can drop a message without an error (channel refused,
// channels disabled). So a pushed dispatch stays claimed until Claude opens or resolves
// one of its notes (seen). With no sign after ackMs, it goes back in the queue and the session goes
// silent (no heartbeat, no claim) until the next tool call: the page shows it as
// "not listening", and a `markspot listen` with the same name can take the dispatch.

import { hostname } from "node:os";
import { ulid } from "ulid";
import type { AnnotationId } from "../core/model.ts";
import {
  beat,
  claimNext,
  cleanName,
  completeClaim,
  GRACE_MS,
  notesToDeliver,
  pendingWork,
  projectOf,
  releaseClaim,
  removeBeat,
  touchClaim,
  type Dispatch,
  type DispatchAuth,
  type Listener,
} from "../store/dispatch.ts";
import type { AgentStore } from "../store/store.ts";
import { renderDispatch } from "./render.ts";

export type Push = (content: string, meta: Record<string, string>) => Promise<void>;

export interface ChannelOptions {
  dataDir: string;
  store: AgentStore;
  name: string;
  push: Push;
  /** The session acts without asking (--dangerously-skip-permissions). */
  bypass?: boolean;
  /** Key that verifies the dispatches, and list of the dispatches already delivered. */
  auth: DispatchAuth;
  /** Time without a sign from Claude before the dispatch is given back (2 minutes). */
  ackMs?: number;
  scanMs?: number;
  beatMs?: number;
}

export interface Channel {
  /** Claude called a tool; with an id, it opened or resolved this note. */
  seen(id?: AnnotationId): void;
  stop(): Promise<void>;
}

interface Pending {
  dispatch: Dispatch;
  pushedAt: number;
}

export function startChannel(options: ChannelOptions): Channel {
  const { dataDir, store, push } = options;
  const ackMs = options.ackMs ?? 120_000;
  const scanMs = options.scanMs ?? 2_000;
  const beatMs = options.beatMs ?? 10_000;
  const me: Listener = {
    id: ulid(),
    name: cleanName(options.name),
    ...projectOf(cleanName(options.name), process.cwd()),
    urlPrefix: "",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    host: hostname(),
    ...(options.bypass ? { bypass: true } : {}),
  };
  const pending = new Map<string, Pending>();
  /** Dispatches given back for lack of a sign: a late seen marks them received, without a new push. */
  const released = new Map<string, AnnotationId[]>();
  const received = new Set<string>();
  let deaf = false;
  let stopped = false;
  let lastBeat = 0;
  let timer: NodeJS.Timeout | undefined;
  /** A refused dispatch (not signed) stays in the queue: as long as the queue does not change, read it less often. */
  let emptyQueue = "";
  let emptyAt = 0;

  const settlePending = async () => {
    const now = Date.now();
    for (const [id, entry] of pending) {
      const threads = await Promise.all(entry.dispatch.ids.map((n) => store.get(n)));
      if (threads.every((t) => !t || t.resolution)) {
        pending.delete(id); // everything is resolved, by Claude or by hand
        await completeClaim(dataDir, entry.dispatch, me, options.auth);
      } else if (now - entry.pushedAt >= ackMs) {
        pending.delete(id);
        released.set(id, entry.dispatch.ids);
        await releaseClaim(dataDir, entry.dispatch, me);
        deaf = true; // the channel does not work: stay silent until the next tool call
        await removeBeat(dataDir, me.id);
      } else {
        await touchClaim(dataDir, entry.dispatch, me); // so that it is not taken for an abandoned claim
      }
    }
  };

  const tick = async () => {
    if (pending.size > 0) await settlePending();
    if (deaf) return;
    if (Date.now() - lastBeat >= beatMs) {
      await beat(dataDir, me);
      lastBeat = Date.now();
    }
    const queue = await pendingWork(dataDir);
    if (queue === "") return;
    if (queue === emptyQueue && Date.now() - emptyAt < GRACE_MS) return; // nothing new since the last try
    const dispatch = await claimNext(dataDir, me, options.auth);
    if (!dispatch) {
      emptyQueue = queue;
      emptyAt = Date.now();
      return;
    }
    emptyQueue = "";
    if (pending.has(dispatch.id)) return; // already pushed, waiting for its receipt: nothing to redo
    if (received.has(dispatch.id)) {
      received.delete(dispatch.id);
      return completeClaim(dataDir, dispatch, me, options.auth); // Claude had opened it after the delay
    }
    const open = await notesToDeliver(store, dispatch, me);
    if (open.length === 0) return completeClaim(dataDir, dispatch, me, options.auth);
    try {
      await push(renderDispatch(dispatch.id, open), { dispatch_id: dispatch.id, notes: String(open.length) });
    } catch {
      return releaseClaim(dataDir, dispatch, me); // the session is gone: the dispatch goes back in the queue
    }
    pending.set(dispatch.id, { dispatch, pushedAt: Date.now() });
  };

  const loop = async () => {
    if (stopped) return;
    try {
      await tick();
    } catch {
      // share cut off: try again next round
    }
    if (!stopped) {
      timer = setTimeout(() => void loop(), scanMs);
      timer.unref();
    }
  };
  void loop();

  return {
    seen(id) {
      if (deaf) {
        deaf = false;
        lastBeat = 0; // announce itself again next round
      }
      if (!id) return;
      for (const [key, entry] of pending) {
        if (entry.dispatch.ids.includes(id)) {
          pending.delete(key);
          void completeClaim(dataDir, entry.dispatch, me, options.auth).catch(() => undefined);
        }
      }
      for (const [key, ids] of released) {
        if (ids.includes(id)) {
          released.delete(key);
          received.add(key);
        }
      }
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      for (const entry of pending.values()) await releaseClaim(dataDir, entry.dispatch, me).catch(() => undefined);
      pending.clear();
      await removeBeat(dataDir, me.id);
    },
  };
}
