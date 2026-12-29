// Runs the e2e tests, three at a time, each in its own Chrome with its own notes folder: nothing touches
// the real notes or a Chrome already open, and one test cannot disturb another.
// Run: npm run build && npm run e2e [name…]   (MARKSPOT_CHROME: path of Chrome)

import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownChrome } from "./own-chrome.ts";
import { splitProtocolLog } from "./protocol-log.ts";

const AT_ONCE = 3;
/** Started first: the others then fill the time they take. */
const LONGEST = ["cut-link", "remote-link", "style-origin", "edit-delete"];
const LIMIT_MS = 5 * 60_000;
/** By hand only: two cost turns of Claude or Codex, the other downloads the store's extension (npm run e2e:store). */
const BY_HAND = ["real-session", "real-codex", "store-extension"];

const wanted = process.argv.slice(2);
const names = (await readdir(import.meta.dirname))
  .flatMap((file) => /^(.+)\.e2e\.ts$/.exec(file)?.[1] ?? [])
  .filter((name) => (wanted.length > 0 ? wanted.includes(name) : !BY_HAND.includes(name)));
if (names.length === 0 || names.length < wanted.length) throw new Error(`unknown test in: ${wanted.join(", ")}`);

async function run(name: string): Promise<boolean> {
  const began = Date.now();
  const root = await mkdtemp(join(tmpdir(), `markspot-e2e-${name}-`));
  let chrome: Awaited<ReturnType<typeof ownChrome>> | undefined;
  let out = "";
  let code: number | null = 1;
  try {
    chrome = await ownChrome(root, "extension");
    const { env, cdpUrl } = chrome;
    let errors = "";
    let stopped = false;
    code = await new Promise((resolve) => {
      // The protocol log is always on: a hang is too rare to be run again for it (#131).
      const child = spawn(process.execPath, [join(import.meta.dirname, `${name}.e2e.ts`)], { env: { ...env, MARKSPOT_CDP: cdpUrl, DEBUG: "pw:protocol" }, timeout: LIMIT_MS });
      child.stdout.on("data", (chunk) => (out += chunk));
      // Decoded by the stream: a character cut between two chunks stays whole.
      child.stderr.setEncoding("utf8").on("data", (chunk) => (errors += chunk));
      child.on("close", (status, signal) => {
        stopped = signal === "SIGTERM";
        resolve(status);
      });
    });
    const { output, summary } = splitProtocolLog(errors);
    // Printed for a failure only. One too rare to come back when it is run again leaves this trace (#188).
    out += `${output}\n${stopped ? "stopped at the limit\n" : ""}${summary}`;
  } catch (error) {
    out += (error as Error).stack;
  } finally {
    await chrome?.browser.close().catch(() => undefined);
    if (chrome && chrome.chrome.exitCode === null && chrome.chrome.signalCode === null) await new Promise((resolve) => (chrome!.chrome.once("exit", resolve), chrome!.chrome.kill()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(`${code === 0 ? "ok  " : "FAIL"} ${name} (${Math.round((Date.now() - began) / 1000)} s)${code === 0 ? "" : `\n${out}`}`);
  return code === 0;
}

const queue = [...LONGEST.filter((name) => names.includes(name)), ...names.filter((name) => !LONGEST.includes(name))];
let failed = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let name = queue.shift(); name; name = queue.shift()) if (!(await run(name))) failed++;
}));
console.log(failed === 0 ? `${names.length} e2e tests passed` : `${failed} of ${names.length} e2e tests failed`);
process.exit(failed === 0 ? 0 : 1);
