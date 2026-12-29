// The help bar and the notes menu do not overlap at any width (issue #40).
// Run: node tests/e2e/top-row.e2e.ts
// Headless browser and throwaway profile (see scripts/demo-browser.ts): the notes stay there.
// Captures in MARKSPOT_ARTIFACTS (default tests/e2e/artifacts).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { capture, openDemo, overlayBox, type Box } from "../../scripts/demo-browser.ts";
import { assertTyping } from "./ui.ts";

const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");
const WIDTHS = [2560, 1920, 1280, 1024, 700, 400];
const HEIGHT = 800;

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const extensionDir = await mkdtemp(join(tmpdir(), "markspot-ext-"));
// The full version shows all the buttons. On Windows, the host is found through the registry,
// even with a throwaway profile: the trial version avoids writing to the real notes.
execFileSync(process.execPath, ["build.mjs", process.platform === "win32" ? "--trial" : "--out", extensionDir]);
await mkdir(ARTIFACTS, { recursive: true });

try {
  for (const lang of ["en", "fr"] as const) {
    const demo = await openDemo({ extensionDir, lang, width: 1280, height: HEIGHT, scale: 1 });
    try {
      const check = async (step: string) => {
        for (const width of WIDTHS) {
          await demo.pageCdp.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
          await demo.page.waitForTimeout(150);
          const name = `top-row-${lang}-${step}-${width}`;
          await writeFile(join(ARTIFACTS, `${name}.png`), await capture(demo));
          const bar = await overlayBox(demo, { tag: "div", cls: "bar" });
          const buttons = await overlayBox(demo, { tag: "div", cls: "menu-top" });
          const seen = `${name}: bar ${JSON.stringify(bar)}, buttons ${JSON.stringify(buttons)}`;
          console.log(seen);
          assert.ok(!overlap(bar, buttons), `the bar overlaps the menu, ${seen}`);
          assert.ok(bar.x >= 0 && bar.width > 150 && buttons.x + buttons.width <= width, `out of the window, ${seen}`);
          if (width === 2560) assert.ok(Math.abs(bar.x + bar.width / 2 - width / 2) < 1, `the bar is not centered, ${seen}`);
        }
        await demo.pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
        await demo.page.waitForTimeout(150);
      };

      await demo.toggleAnnotate();
      // Without the local program, the extension waits for it a few seconds before showing the menu.
      for (let i = 0; i < 40; i++) {
        if (await overlayBox(demo, { tag: "div", cls: "menu-top" }).catch(() => null)) break;
        await demo.page.waitForTimeout(250);
      }
      await check("pick");
      const button = await demo.page.locator("#buy-starter").boundingBox();
      assert.ok(button);
      await demo.page.mouse.click(button.x + 20, button.y + button.height / 2);
      await assertTyping(demo.page, "the field takes the typing");
      await demo.page.keyboard.type("Note");
      await demo.page.keyboard.press("Enter");
      await demo.page.waitForTimeout(800);
      await check("saved");
      const toggle = await overlayBox(demo, { tag: "button", cls: "menu-toggle" });
      await demo.page.mouse.click(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2);
      await demo.page.waitForTimeout(400);
      await check("open");
    } finally {
      await demo.close();
    }
  }
  console.log("ok: the help bar never overlaps the notes menu");
} finally {
  await rm(extensionDir, { recursive: true, force: true });
}
