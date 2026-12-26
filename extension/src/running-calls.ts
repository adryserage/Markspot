// For a page that replaced fetch, extension/src/page-hook.ts only has the browser's timings: which calls
// a timing can belong to, and which abort() ended it. Pure, tested in tests/unit/running-calls.test.ts.

import { EVENTS_MAX } from "../../src/core/page-events.ts";

export const UNREAD = Symbol();
export interface Call { start: number; method: string; mode: unknown }
/** Calls that the timings do not tell apart: the last ones, and what all of them have in common, those that left too. */
export interface Group<C extends Call> { calls: C[]; method: string; mode: unknown }

export const alone = <C extends Call>(call: C): Group<C> => ({ calls: [call], method: call.method, mode: call.mode });

/** Makes one group of the calls found and of their groups. Only the running calls hold a group: it goes away with the last of them. */
export function confuse<C extends Call>(running: Map<C, Group<C>>, found: C[]): void {
  const groups = new Set(found.map((call) => running.get(call)!));
  const shared = <T>(values: T[], otherwise: T): T => (values.every((value) => value === values[0]) ? values[0]! : otherwise);
  const merged: Group<C> = {
    calls: [...new Set([...groups].flatMap((group) => group.calls))].sort((a, b) => a.start - b.start).slice(-EVENTS_MAX),
    method: shared([...groups].map((group) => group.method), "UNKNOWN"),
    mode: shared([...groups].map((group) => group.mode), UNREAD),
  };
  for (const [call, group] of running) if (groups.has(group)) running.set(call, merged);
}

/** Between a call of abort() and the end of the request in its timing: 1 ms, once the page lets the browser work. */
const SLACK_MS = 50;
/** A call of abort() and the signal it stops. freed: when the page was done with the task that made it, Infinity until then. */
export interface Abort { signal: unknown; at: number; freed: number }
/** An abort() ends its request at once: one from the middle of the request was for another, one from after it only tidies up. */
export const endedBy = ({ at, freed }: Pick<Abort, "at" | "freed">, end: number): boolean => at <= end + 0.01 && end <= freed + SLACK_MS;
