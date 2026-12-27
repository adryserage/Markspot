// `markspot linear login` and `logout`: the Linear key goes from the terminal to the system's keychain,
// never through a page or the extension.

import type { Readable, Writable } from "node:stream";
import { isLinearKey, type Keychain } from "../host/keychain.ts";
import { changeTicketSettings } from "../host/tickets.ts";

interface Place { settingsFile: string; keychain: Keychain; log: (line: string) => void }
type Input = Readable & { isTTY?: boolean; setRawMode?(raw: boolean): unknown };

/** Reads one line. In a terminal, nothing of it shows. */
export async function readSecret(input: Input, output: Writable, question: string): Promise<string> {
  const terminal = input.isTTY === true && input.setRawMode !== undefined;
  if (terminal) {
    output.write(question);
    input.setRawMode!(true);
  }
  let line = "";
  try {
    read: for await (const chunk of input) {
      for (const char of String(chunk)) {
        if (char === "\u0003") throw new Error("cancelled"); // Ctrl+C
        if (char === "\r" || char === "\n" || char === "\u0004") break read;
        line = char === "\u007f" || char === "\b" ? line.slice(0, -1) : line + char;
      }
    }
  } finally {
    if (terminal) {
      input.setRawMode!(false);
      output.write("\n");
    }
  }
  // A terminal can wrap a paste in these two marks.
  return line.replace(/\u001b\[20[01]~/g, "").trim();
}

export async function linearLogin({ settingsFile, keychain, log, input, output }: Place & { input: Input; output: Writable }): Promise<void> {
  const key = await readSecret(input, output, "Linear API key (Linear, Settings, Security & access, Personal API keys): ");
  if (!isLinearKey(key)) throw new Error("this does not look like a Linear API key");
  await keychain.set(key);
  await changeTicketSettings(settingsFile, (settings) => ({ ...settings, linear: true }));
  log("The key is in this system's keychain. Markspot uses it only for the sites where you turn the sync on.");
}

export async function linearLogout({ settingsFile, keychain, log }: Place): Promise<void> {
  await keychain.remove();
  await changeTicketSettings(settingsFile, ({ linear: _linear, ...settings }) => settings);
  log("The Linear key is no longer in this system's keychain.");
}
