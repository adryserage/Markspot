// The real local program, behind a connection that a test cuts with files in the home folder:
// - cut: the program stops, and does not start while the file is there;
// - mute: the next request for the whole list gets no reply;
// - refuse: the next one is refused at once;
// - slow: the program answers nothing for 20 s, then everything;
// - stall: the next note sent gets no reply.
// Each start, each request for the list and each cut adds a line to host.log. Chrome starts it in the place of dist/cli.js (see own-chrome.ts).

import { appendFileSync, existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { relay } from "./relay.ts";

const file = (name: string) => join(homedir(), name);
const log = (line: string) => appendFileSync(file("host.log"), `${line}\n`);
/** true once: the file is removed. */
const asked = (name: string) => existsSync(file(name)) && (rmSync(file(name)), true);

if (existsSync(file("cut"))) process.exit(1);
log("start");
const host = relay<{ type: string }>((message) => {
  if (message.type === "create") return !asked("stall");
  if (message.type !== "sync") return true;
  log("sync");
  if (asked("slow")) {
    host.kill("SIGSTOP");
    setTimeout(() => host.kill("SIGCONT"), 20_000);
  }
  if (asked("refuse")) message.type = "unknown";
  return !asked("mute");
});
setInterval(() => {
  if (!existsSync(file("cut"))) return;
  log("cut");
  host.kill();
  process.exit(1);
}, 100);
