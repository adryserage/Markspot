import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LOCAL_SCOPE } from "../../src/core/model.ts";
import { openHostStore } from "../../src/store/store.ts";
import { ownNotes } from "../e2e/own-notes.ts";
import { sampleNote } from "../fixtures/note.ts";

test("a test run by hand removes only its own notes, even when another site had the same address", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "markspot-own-notes-"));
  try {
    const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE });
    const create = async (n: number) => (await store.create({ ...sampleNote(`01JD800000000000000000000${n}`), captures: {} }, {})).annotation;
    const theirs = await create(1);
    const url = new URL("/", theirs.page.url).href;
    const mine = await ownNotes(store, url);
    assert.deepEqual(await mine.clear(), [], "stopped before its first note, it removes nothing");
    const { id } = await create(2);
    assert.deepEqual((await mine.list()).map(({ annotation }) => annotation.id), [id]);
    assert.deepEqual(await mine.clear(), [id]);
    assert.deepEqual((await store.list()).map(({ annotation }) => annotation.id), [theirs.id]);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
