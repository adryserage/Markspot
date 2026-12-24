// The service worker's gate: Chrome puts it to sleep, and it wakes up with its list of notes empty,
// filled by the sync that follows the connection to the host. A reply that reads this list waits for
// the sync, at most waitMs if the host does not answer (program absent, trial version).

export interface SyncGate {
  /** A connection starts: reads wait for the next sync. */
  expect(): void;
  /** The sync is done: reads go through. */
  done(): void;
  /** Waits for the sync; once a timeout has passed, later reads do not wait again. */
  ready(): Promise<void>;
}

export function createSyncGate(waitMs: number): SyncGate {
  let synced: Promise<void> = Promise.resolve();
  let release: () => void = () => {};
  return {
    expect() {
      synced = new Promise((resolve) => (release = resolve));
    },
    done() {
      release();
    },
    async ready() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), waitMs)));
      const outcome = await Promise.race([synced, timeout]);
      clearTimeout(timer);
      if (outcome === "timeout") release();
    },
  };
}
