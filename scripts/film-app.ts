// Serves the test page for a recording of the extension (ci/runs.json), and stays in the foreground.
// CHROME_PROFIL is the throwaway Chrome profile of the recording: the built local program is declared there.
// Run after npm run build: CHROME_PROFIL=<folder> node scripts/film-app.ts <port>

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { launcherFor } from "../src/cli/launcher.ts";
import { currentPlatform, pathsFor } from "../src/core/paths.ts";
import { HOST_NAME } from "../src/core/protocol.ts";
import { EXTENSION_ID } from "../tests/e2e/extension-id.ts";
import { serveFixtures } from "../tests/fixtures/serve.ts";

const profile = process.env.CHROME_PROFIL;
assert.ok(profile, "CHROME_PROFIL is missing");
const { keyFile } = pathsFor(currentPlatform(), process.env, homedir());
await mkdir(dirname(keyFile), { recursive: true });
// "wx": on a computer that already uses Markspot, its key stays.
await writeFile(keyFile, randomBytes(32).toString("base64"), { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "EEXIST") throw error;
});
const launcher = launcherFor(currentPlatform(), process.execPath, resolve("dist/cli.js"));
const path = join(profile, launcher.fileName);
await writeFile(path, launcher.content, { mode: launcher.mode });
const hosts = join(profile, "NativeMessagingHosts");
await mkdir(hosts, { recursive: true });
await writeFile(
  join(hosts, `${HOST_NAME}.json`),
  JSON.stringify({ name: HOST_NAME, description: "Markspot native host", path, type: "stdio", allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }),
);
await serveFixtures(Number(process.argv[2]));
