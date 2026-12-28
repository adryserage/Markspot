import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { oldLaunchersStep, removeLeftovers, removeLinearKey } from "../../src/cli/install.ts";
import { agentRecordOf, binDirOf, pathsFor, ticketsDirOf } from "../../src/core/paths.ts";
import { linearKeyKept } from "../../src/host/ticket-sites.ts";
import { fakeKeychain } from "../fixtures/tickets.ts";

async function file(path: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "x");
}

test("uninstall removes the notes and Markspot's folders, keeps foreign files and a shared notes folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-uninstall-"));
  try {
    // Linux layout: config and dispatch key in ~/.config/markspot, notes elsewhere.
    const configDir = join(root, "config", "markspot");
    const dataDir = join(root, "share", "markspot");
    const shared = join(root, "share-network", "notes");
    await file(join(dataDir, "local", "01J", "annotation.json"));
    await file(join(dataDir, "host-status.json"));
    await file(join(configDir, "dispatch-consumed", "abc"));
    await file(join(configDir, "extension-key.pem"));
    await file(join(shared, "local", "01K", "annotation.json"));

    const lines: string[] = [];
    await removeLeftovers({ configDir, dataDir, keyFile: join(configDir, "dispatch.key") }, shared, (l) => lines.push(l));

    assert.equal(existsSync(dataDir), false, "the notes folder is gone");
    assert.equal(existsSync(join(configDir, "dispatch-consumed")), false, "consumed dispatches are gone");
    assert.equal(existsSync(join(configDir, "extension-key.pem")), true, "a file Markspot did not create stays");
    assert.equal(existsSync(join(shared, "local", "01K", "annotation.json")), true, "a --data-dir folder stays");
    assert.ok(lines.some((l) => l.startsWith("kept") && l.includes(shared)), "the kept shared folder is reported");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uninstall leaves nothing behind when the folders hold only Markspot files", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-uninstall-"));
  try {
    // Windows layout: config and notes in the same folder, key in a neighboring folder.
    const dir = join(root, "markspot");
    const keyDir = join(root, "markspot-key");
    await file(join(dir, "config.json"));
    await file(join(dir, "local", "01J", "zone.png"));
    await file(join(keyDir, "dispatch-consumed", "abc"));
    for (const name of ["sites", "links", "tries"]) await file(join(keyDir, "tickets", name, "a.json"));
    await mkdir(join(keyDir, "bin")); // emptied by the steps

    await removeLeftovers({ configDir: dir, dataDir: dir, keyFile: join(keyDir, "dispatch.key") }, undefined, () => {});

    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(keyDir), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("what is left to remove from an agent survives the cleanup, also where settings and notes share a folder", async () => {
  for (const platform of ["win32", "darwin", "linux"] as const) {
    const root = await mkdtemp(join(tmpdir(), "markspot-uninstall-"));
    try {
      const made = pathsFor(platform, { LOCALAPPDATA: root.replaceAll("/", "\\") }, root);
      // The same layout, in folders of this computer.
      const here = (path: string) => (platform === "win32" ? path.replaceAll("\\", "/") : path);
      const paths = { configDir: here(made.configDir), dataDir: here(made.dataDir), keyFile: here(made.keyFile) };
      const record = agentRecordOf(paths.keyFile);
      assert.ok(!record.startsWith(`${paths.dataDir}/`), `${platform}: never in the notes folder, which can be shared`);
      assert.equal(join(record, ".."), join(paths.keyFile, ".."), `${platform}: next to the key`);
      await file(join(paths.configDir, "config.json"));
      await file(join(paths.dataDir, "local", "01J", "annotation.json"));
      await file(join(paths.keyFile, "..", "dispatch-consumed", "abc"));
      await file(record);

      const lines: string[] = [];
      await removeLeftovers(paths, undefined, (l) => lines.push(l));

      assert.equal(existsSync(record), true, `${platform}: ${lines.join(" | ")}`);
      assert.equal(existsSync(paths.dataDir), false, platform);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("the launchers sit outside the notes folder on every system", () => {
  for (const [platform, home] of [["linux", "/home/ada"], ["darwin", "/Users/ada"]] as const) {
    const paths = pathsFor(platform, {}, home);
    assert.ok(!binDirOf(paths.keyFile).startsWith(`${paths.dataDir}/`), platform);
    assert.ok(!ticketsDirOf(paths.keyFile).startsWith(`${paths.dataDir}/`), `${platform}: the sites that follow their tickets too`);
  }
  const windows = pathsFor("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\U");
  assert.ok(!windows.keyFile.startsWith(`${windows.dataDir}\\`));
});

test("install removes the launchers an older version left in the notes folder, and only them", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-launchers-"));
  try {
    const step = oldLaunchersStep(root);
    assert.equal(await step.satisfied(), true, "nothing to clean on a new install");
    for (const name of ["bin/markspot", "bin/markspot-host", "com.markspot.host.json", "local/01J/annotation.json"]) await file(join(root, name));
    assert.equal(await step.satisfied(), false, "doctor reports it");
    await step.apply();
    assert.equal(await step.satisfied(), true);
    assert.equal(existsSync(join(root, "bin")), false);
    assert.equal(existsSync(join(root, "local/01J/annotation.json")), true, "the notes stay");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uninstall takes the Linear key out of the keychain, only if it was put there from here", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-linear-"));
  try {
    const tickets = join(root, "tickets");
    await mkdir(tickets);
    const keychain = fakeKeychain();
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    assert.equal(await removeLinearKey(tickets, keychain, log), true);
    assert.deepEqual([keychain.key !== null, keychain.reads, lines], [true, 0, []]);
    await writeFile(join(tickets, "linear-key.json"), "{}");
    assert.equal(await removeLinearKey(tickets, { ...keychain, remove: () => Promise.reject(new Error("locked")) }, log), false);
    // What says that a key is left stays with it: the next uninstall tries again.
    await removeLeftovers({ configDir: join(root, "none"), dataDir: join(root, "none"), keyFile: join(root, "dispatch.key") }, undefined, () => {});
    assert.equal(await linearKeyKept(tickets), true);
    assert.equal(await removeLinearKey(tickets, keychain, log), true);
    assert.equal(keychain.key, null);
    assert.match(lines[0]!, /^skipped  Linear key: locked\. It may still be there/);
    assert.deepEqual(lines.slice(1), ["removed  Linear key"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
