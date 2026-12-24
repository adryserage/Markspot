// ID of the built extension, read from extension/manifest.json as build.mjs does.

import { readFileSync } from "node:fs";
import { extensionIdFromKey } from "../../src/cli/extension-id.ts";

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8")) as { key: string };
export const EXTENSION_ID = extensionIdFromKey(manifest.key);
