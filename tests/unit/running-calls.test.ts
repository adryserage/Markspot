import assert from "node:assert/strict";
import { test } from "node:test";
import { alone, confuse, endedBy, UNREAD, type Call, type Group } from "../../extension/src/running-calls.ts";
import { EVENTS_MAX } from "../../src/core/page-events.ts";

const call = (start: number, method = "GET", mode: unknown = "cors"): Call => ({ start, method, mode });

test("calls that overlap without end keep a bounded group, and what they had in common", () => {
  const running = new Map<Call, Group<Call>>();
  const add = (one: Call) => running.set(one, alone(one));
  add(call(0, "POST"));
  for (let i = 1; i <= 1000; i++) {
    add(call(i));
    const found = [...running.keys()];
    confuse(running, found);
    running.delete(found[0]!); // its timing came
    const group = running.get(found[1]!)!;
    assert.ok(group.calls.length <= EVENTS_MAX, `${group.calls.length} calls`);
    assert.equal(group.calls.at(-1)!.start, i, "the last ones stay");
    assert.equal(group.method, "UNKNOWN", "the POST left, but the doubt stays");
    assert.equal(group.mode, "cors");
  }
  assert.equal(running.size, 1);
});

test("a group takes in the groups of its calls, and leaves the other calls alone", () => {
  const [a, b, c, d] = [call(1), call(2), call(3, "GET", "no-cors"), call(4)];
  const running = new Map([a, b, c, d].map((one) => [one, alone(one)]));
  confuse(running, [a, b]);
  confuse(running, [b, c]);
  assert.deepEqual(running.get(a), { calls: [a, b, c], method: "GET", mode: UNREAD });
  assert.equal(running.get(a), running.get(c));
  assert.deepEqual(running.get(d), alone(d));
});

test("an abort() ends a request at once, or when the page lets the browser work", () => {
  assert.ok(endedBy({ at: 100, freed: 100.2 }, 101));
  assert.ok(endedBy({ at: 100, freed: 100.2 }, 99.9), "clocks are rounded");
  assert.ok(endedBy({ at: 100, freed: 400 }, 410), "the page was busy after it");
  assert.ok(endedBy({ at: 100, freed: Infinity }, 200), "the page is still busy");
  assert.ok(!endedBy({ at: 100, freed: 100.2 }, 350), "the request went on: it was for another one");
  assert.ok(!endedBy({ at: 500, freed: 500.2 }, 350), "after the end");
});
