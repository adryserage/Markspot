// Reads the stderr of a test run with DEBUG=pw:protocol: when a test hangs, the call Playwright
// sent and never got an answer to names the wait (#131).

/** A protocol line; the id is read at the start of the message, which may be cut in its middle. */
const PROTOCOL = /^\S+Z pw:protocol (?:(SEND ►|◀ RECV) (?:\{"id":(-?\d+))?)?/;
const WIDTH = 300;
const LAST = 10;

const cut = (line: string) => line.slice(0, WIDTH);

export function splitProtocolLog(stderr: string): { output: string; summary: string } {
  const output: string[] = [];
  const last: string[] = [];
  // Several lines per id: each connection counts from 1.
  const waiting = new Map<string, string[]>();
  for (const line of stderr.split("\n")) {
    const match = PROTOCOL.exec(line);
    if (!match) {
      output.push(line);
      continue;
    }
    if (last.push(line) > LAST) last.shift();
    const [, direction, id] = match;
    if (id === undefined) continue;
    if (direction === "SEND ►") waiting.set(id, [...(waiting.get(id) ?? []), line]);
    else waiting.get(id)?.shift();
  }
  // The lines start with their time: sorted, they are in the order of sending.
  const calls = [...waiting.values()].flat().sort();
  const head = calls.length > 0
    ? `${calls.length} DevTools call(s) without an answer:`
    : "no DevTools call of Playwright is waiting: a hang would be elsewhere, for instance in connectCdp (src/cli/cdp.ts), whose calls are not in this log";
  return { output: output.join("\n"), summary: [head, ...calls.map(cut), "last protocol lines:", ...last.map(cut)].join("\n") };
}
