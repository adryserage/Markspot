import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { oldLaunchersStep, removeLeftovers } from "../../src/cli/install.ts";
import { binDirOf, pathsFor } from "../../src/core/paths.ts";

async function file(path: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "x");
}

test("uninstall removes the notes and Markspot's folders, keeps foreign files and a shared notes folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "markspot-uninstall-"));
  try {
    // Disposition Linux : config et clé d'envoi dans ~/.config/markspot, notes ailleurs.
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
    // Disposition Windows : config et notes dans le même dossier, clé dans un dossier voisin.
    const dir = join(root, "markspot");
    const keyDir = join(root, "markspot-key");
    await file(join(dir, "config.json"));
    await file(join(dir, "local", "01J", "zone.png"));
    await file(join(keyDir, "dispatch-consumed", "abc"));
    await mkdir(join(keyDir, "bin")); // vidé par les étapes

    await removeLeftovers({ configDir: dir, dataDir: dir, keyFile: join(keyDir, "dispatch.key") }, undefined, () => {});

    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(keyDir), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the launchers sit outside the notes folder on every system", () => {
  for (const [platform, home] of [["linux", "/home/ada"], ["darwin", "/Users/ada"]] as const) {
    const paths = pathsFor(platform, {}, home);
    assert.ok(!binDirOf(paths.keyFile).startsWith(`${paths.dataDir}/`), platform);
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
