import type { HostStore } from "../../src/store/store.ts";

/**
 * The notes that a test makes under this address, in the real notes folder: neither shows nor removes those already
 * there, left by another local site served on the same port (#218). Call it before the first note.
 */
export async function ownNotes(store: Pick<HostStore, "list" | "clearNotes">, urlPrefix: string) {
  const before = new Set((await store.list({ urlPrefix })).map(({ annotation }) => annotation.id));
  const list = async () => (await store.list({ urlPrefix })).filter(({ annotation }) => !before.has(annotation.id));
  return {
    list,
    clear: async () => store.clearNotes((await list()).map(({ annotation }) => annotation.id), { includeOpen: true }),
  };
}
