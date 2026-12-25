import assert from "node:assert/strict";
import { test } from "node:test";
import { canOpen, openCommand } from "../../src/cli/open-page.ts";

const url = "https://chromewebstore.google.com/detail/abc";

test("each system opens the page with its own program, the address as a single argument", () => {
  assert.deepEqual(openCommand("linux", url), { file: "xdg-open", args: [url] });
  assert.deepEqual(openCommand("darwin", url), { file: "open", args: [url] });
  assert.deepEqual(openCommand("win32", url), { file: "rundll32", args: ["url.dll,FileProtocolHandler", url] });
});

test("nothing opens in CI, nor on a Linux without a screen", () => {
  assert.equal(canOpen("linux", { DISPLAY: ":0" }), true);
  assert.equal(canOpen("linux", { WAYLAND_DISPLAY: "wayland-0" }), true);
  assert.equal(canOpen("linux", {}), false);
  assert.equal(canOpen("linux", { DISPLAY: "" }), false);
  for (const platform of ["darwin", "win32"] as const) assert.equal(canOpen(platform, {}), true, platform);
  for (const platform of ["linux", "darwin", "win32"] as const) assert.equal(canOpen(platform, { DISPLAY: ":0", CI: "true" }), false, platform);
});
