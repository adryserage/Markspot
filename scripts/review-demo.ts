// The review of the demo page, for the review video (video/film.ts) and the store screenshot
// (store-screenshot.ts): the notes go through the real MCP server, so their author is the real one.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { capture, type Demo, type Lang } from "./demo-browser.ts";
import { REVIEW_SCRIPTS } from "./video/storyboard.ts";

/** Checks the option in the options page, as a person does, then plays Claude Desktop: one note per problem. */
export async function prepareNotes(demo: Demo, lang: Lang): Promise<void> {
  const { page } = demo;
  await page.goto(`chrome-extension://${demo.extensionId}/dist/options.html`);
  await page.locator('input[name="desktopSend"]').check();
  await page.locator("#saved").filter({ hasText: /\S/ }).waitFor();
  await page.goto(demo.url);
  await page.evaluate(() => document.fonts.ready);

  const client = new Client({ name: "claude-desktop-demo", version: "1" });
  const env = Object.fromEntries(Object.entries(demo.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("dist/cli.js"), "mcp"], env }));
  try {
    for (const { selector, tag, comment } of REVIEW_SCRIPTS[lang].notes) {
      const element = page.locator(selector).first();
      const rect = await element.boundingBox();
      assert.ok(rect, `${selector} not visible`);
      const result = await client.callTool({
        name: "markspot_create_annotation",
        arguments: { url: demo.url, title: await page.title(), selector, tag, element_text: (await element.innerText()).slice(0, 80), comment, rect, zone_png: (await capture(demo, rect)).toString("base64") },
      });
      assert.ok(!result.isError, `note refused: ${JSON.stringify(result.content)}`);
    }
  } finally {
    await client.close();
  }
}

/** The fixes themselves: the demo page has no source code to change. */
export async function applyFixes(demo: Demo, lang: Lang): Promise<void> {
  await demo.page.addStyleTag({ content: ".buy { width: 100% !important; } .plans { flex-wrap: wrap; }" });
  await demo.page.locator("main > p").evaluate((p, added) => p.append(added), REVIEW_SCRIPTS[lang].added);
}

/** Claude Code resolves the notes through the local program, as the skill does. */
export async function resolveNotes(demo: Demo, lang: Lang): Promise<void> {
  const store = await demo.notes();
  const threads = await store.list({ urlPrefix: demo.url });
  for (const { comment, reply } of REVIEW_SCRIPTS[lang].notes) {
    const note = threads.find((t) => t.annotation.comment === comment);
    assert.ok(note, `note missing: ${comment}`);
    await store.resolve(note.annotation.id, reply, { kind: "agent", id: "claude-code", name: "Claude" });
  }
}
