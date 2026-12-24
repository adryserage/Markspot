import assert from "node:assert/strict";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installStatus } from "../../src/cli/status.ts";

const broken = () => Promise.reject(new Error("--data-dir must be an absolute path"));

test("a notes folder closed to writing is reported, not turned into an error", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "markspot-status-"));
  try {
    await chmod(dir, 0o500);
    assert.deepEqual(await installStatus(dir, broken)(false), { notesWritable: false, sessions: 0, steps: null });
  } finally {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  }
});

test("settings that cannot be read are the missing step", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markspot-status-"));
  try {
    const status = await installStatus(dir, broken)(true);
    assert.equal(status.notesWritable, true);
    assert.deepEqual(status.steps, [{ name: "settings (--data-dir must be an absolute path)", ok: false }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
