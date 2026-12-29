// Stands between Chrome and the real local program: change sees each message on its way to it, and false drops the message.

import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { FrameDecoder } from "../../src/host/host.ts";

export function relay<T>(change: (message: T) => boolean | void): ChildProcess {
  const cli = resolve(import.meta.dirname, "../../dist/cli.js");
  const host = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: ["pipe", "inherit", "inherit"] });
  const decoder = new FrameDecoder();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      if (!frame.ok || change(frame.value as T) === false) continue;
      // Not encodeFrame: its 1 MB limit is for the way to the extension, a note and its captures may weigh more.
      const body = Buffer.from(JSON.stringify(frame.value), "utf8");
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      host.stdin!.write(Buffer.concat([header, body]));
    }
  });
  process.stdin.on("end", () => host.stdin!.end());
  host.on("exit", (code) => process.exit(code ?? 1));
  return host;
}
