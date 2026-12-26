import assert from "node:assert/strict";
import { test } from "node:test";
import { splitProtocolLog } from "../e2e/protocol-log.ts";

const line = (second: number, rest: string) => `2026-12-26T09:00:0${second}.000Z pw:protocol ${rest}`;
const send = (second: number, id: number, method: string) => line(second, `SEND ► {"id":${id},"method":"${method}"}`);
const recv = (second: number, id: number) => line(second, `◀ RECV {"id":${id},"result":{}}`);

test("names the calls without an answer, in the order they were sent", () => {
  const { summary } = splitProtocolLog([send(1, 1, "Page.enable"), send(2, 2, "Runtime.evaluate"), send(3, 3, "DOM.getDocument"), recv(4, 1), send(5, 4, "Input.dispatchKeyEvent")].join("\n"));
  const waiting = summary.split("last protocol lines")[0]!;
  assert.ok(!waiting.includes("Page.enable"));
  assert.match(waiting, /09:00:02.*Runtime\.evaluate[^\n]*\n.*DOM\.getDocument[^\n]*\n.*09:00:05.*Input\.dispatchKeyEvent/);
});

test("a reply cut by Playwright counts as received, and events without an id are ignored", () => {
  const cut = line(2, `◀ RECV {"id":7,"result":{"data":"aaaa <<<<<( LOG TRUNCATED )>>>>> aaaa"}`);
  const event = line(3, `◀ RECV {"method":"Page.loadEventFired","params":{}}`);
  const { summary } = splitProtocolLog([send(1, 7, "Page.captureScreenshot"), cut, event].join("\n"));
  assert.match(summary, /^no DevTools call of Playwright is waiting/);
});

test("the answer of one connection does not hide the call of another with the same id", () => {
  const { summary } = splitProtocolLog([send(1, 1, "Browser.getVersion"), send(2, 1, "Browser.getVersion"), recv(3, 1)].join("\n"));
  assert.match(summary, /^1 DevTools call\(s\) without an answer/);
});

test("an ordinary failure keeps its output, without the protocol", () => {
  const error = "AssertionError [ERR_ASSERTION]: comment\n\n    at edit-delete.e2e.ts:12\n";
  assert.equal(splitProtocolLog(`${send(1, 1, "Page.enable")}\nwarning\n${recv(2, 1)}\n${error}`).output, `warning\n${error}`);
});

test("an empty log says that nothing is waiting", () => {
  const { output, summary } = splitProtocolLog("");
  assert.equal(output, "");
  assert.match(summary, /^no DevTools call of Playwright is waiting/);
});

test("keeps the last 10 protocol lines and cuts the long ones", () => {
  const events = Array.from({ length: 12 }, (_, i) => line(1, `◀ RECV {"method":"event${i}"}`));
  const { summary } = splitProtocolLog([...events, send(2, 1, "x".repeat(1000))].join("\n"));
  assert.ok(!summary.includes(`"event2"`));
  assert.ok(summary.includes(`"event3"`));
  assert.ok(summary.split("\n").every((text) => text.length <= 300));
});
