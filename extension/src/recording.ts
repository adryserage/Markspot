// Worker side of a recording of steps: the list of each tab, kept while the page changes, and the
// overlay put back in the next page of the same site. In chrome.storage.session: in memory only, gone
// with the browser, and out of reach of the pages.

import { cleanRecording, type RecordedStep } from "../../src/core/steps.ts";

export interface Recording {
  steps: RecordedStep[];
  /** false: stopped, the steps wait for the next note. */
  recording: boolean;
}

const keyOf = (tabId: number) => `steps:${tabId}`;

let writing: Promise<unknown> = Promise.resolve();
/** One at a time, in the order of the messages: a page about to leave has just sent its last step. */
function queued<T>(run: () => Promise<T>): Promise<T> {
  const done = writing.then(run);
  writing = done.catch(() => undefined);
  return done;
}
const read = async (tabId: number): Promise<Recording | null> => ((await chrome.storage.session.get(keyOf(tabId)))[keyOf(tabId)] as Recording | undefined) ?? null;

export const readRecording = (tabId: number): Promise<Recording | null> => queued(() => read(tabId));
export const keepRecording = (tabId: number, { steps, recording }: Recording): Promise<void> =>
  queued(() => chrome.storage.session.set({ [keyOf(tabId)]: { steps: cleanRecording(steps), recording } }));
export const clearRecording = (tabId: number): Promise<void> => queued(() => chrome.storage.session.remove(keyOf(tabId)));

/** Chrome refuses the first try right after a reload, and every one on another site: activeTab is for one site. */
const TRIES = 8;
const TRY_AGAIN_MS = 250;

/** Runs in the page. true: the overlay is there (page back from the browser's memory) and goes on. */
function resumeInPage(): boolean {
  const overlay = globalThis.__markspot;
  void overlay?.resume();
  return overlay !== undefined;
}

const following = new Map<number, Promise<void>>();
/**
 * The page of this tab is gone: goes on in the one that takes its place, or stops the recording and
 * calls stopped(). inject: puts the overlay in the page, which finds the recording by itself.
 */
export function followRecording(tabId: number, inject: (tabId: number) => Promise<void>, stopped: (tabId: number) => Promise<void>): void {
  const run = async () => {
    for (let left = TRIES; left > 0; left--) {
      if (!(await readRecording(tabId))?.recording) return;
      try {
        const [page] = await chrome.scripting.executeScript({ target: { tabId }, func: resumeInPage });
        if (!page?.result) await inject(tabId);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
      }
    }
    const open = await chrome.tabs.get(tabId).then(() => true, () => false);
    const lost = await queued(async () => {
      const held = await read(tabId);
      if (!held?.recording) return false;
      await (open ? chrome.storage.session.set({ [keyOf(tabId)]: { ...held, recording: false } }) : chrome.storage.session.remove(keyOf(tabId)));
      return open;
    });
    if (lost) await stopped(tabId);
  };
  // One after the other: two overlays put in the same page would turn each other off.
  const last = (following.get(tabId) ?? Promise.resolve()).then(run).catch(() => undefined);
  following.set(tabId, last);
  void last.then(() => following.get(tabId) === last && following.delete(tabId));
}
