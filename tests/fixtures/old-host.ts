// A local program from before steps and priorities: it relays to the real one and, as 0.5.0 does,
// keeps a note without either. Chrome starts it in the place of dist/cli.js (see own-chrome.ts).

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { FrameDecoder } from "../../src/host/host.ts";

const cli = resolve(import.meta.dirname, "../../dist/cli.js");
const host = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: ["pipe", "inherit", "inherit"] });
const decoder = new FrameDecoder();
process.stdin.on("data", (chunk: Buffer) => {
  for (const frame of decoder.push(chunk)) {
    if (!frame.ok) continue;
    const message = frame.value as { type: string; annotation?: { steps?: unknown; priority?: unknown } };
    delete message.annotation?.steps;
    delete message.annotation?.priority;
    // Not encodeFrame: its 1 MB limit is for the way to the extension, a note and its captures may weigh more.
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    host.stdin.write(Buffer.concat([header, body]));
  }
});
process.stdin.on("end", () => host.stdin.end());
host.on("exit", (code) => process.exit(code ?? 1));
