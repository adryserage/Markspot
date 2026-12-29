// The service worker's gate: Chrome puts it to sleep, and it wakes up with its list of notes empty,
// filled by the sync that follows the connection to the host. A reply that reads this list waits for
// the sync, at most waitMs if the host does not answer (program absent, trial version).

interface SyncGate {
  /** A connection starts: reads wait for the next sync. Returns what to call once it is done: nothing if another one is expected since. */
  expect(): () => void;
  /** No sync will come: reads go through. */
  done(): void;
  /** Waits for the sync; once a timeout has passed, later reads do not wait again. */
  ready(): Promise<void>;
}

export function createSyncGate(waitMs: number): SyncGate {
  let synced: Promise<void> = Promise.resolve();
  const nothing = () => {};
  let release: () => void = nothing;
  const done = () => {
    release();
    release = nothing;
  };
  return {
    expect() {
      const before = release;
      // The reads already waiting go through with this sync too: a wake-up expects one, then the connection does.
      let own = nothing;
      synced = new Promise((resolve) => (release = own = () => (before(), resolve())));
      return () => {
        if (release === own) done();
      };
    },
    done,
    async ready() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), waitMs)));
      const outcome = await Promise.race([synced, timeout]);
      clearTimeout(timer);
      if (outcome === "timeout") done();
    },
  };
}
