import assert from "node:assert/strict";
import { test } from "node:test";
import { EXISTS, READS, readToken } from "../../extension/src/read-grant.ts";

test("readToken is the ChaCha20 block of RFC 8439, on the key, the purpose, the event and the reading", () => {
  // Section 2.3.2: key 00 01 … 1f, counter 1, nonce 00 00 00 09 00 00 00 4a 00 00 00 00.
  const key = Array.from({ length: 8 }, (_, i) => ((4 * i + 3) << 24) | ((4 * i + 2) << 16) | ((4 * i + 1) << 8) | (4 * i));
  assert.deepEqual(readToken(key, 1, 0x09000000, 0x4a000000), [0xe4e7f110, 0x15593bd1, 0x1fdd0f50, 0xc47120a3]);
});

test("a token changes with the key, the purpose, the event and the reading, and with nothing of the page", () => {
  const key = [1, 2, 3, 4, 5, 6, 7, 0xffffffff];
  const token = readToken(key, READS, 7, 1).join();
  assert.equal(readToken([...key], READS, 7, 1).join(), token);
  for (const other of [readToken([2, ...key.slice(1)], READS, 7, 1), readToken(key, EXISTS, 7, 1), readToken(key, READS, 8, 1), readToken(key, READS, 7, 2), readToken([...key.slice(0, 7), 0], READS, 7, 1)]) {
    assert.notEqual(other.join(), token);
    assert.ok(other.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff));
  }
  // Alone in its function, and no method of a list: a page that replaced them changes nothing.
  const text = readToken.toString();
  assert.doesNotMatch(text.replace(/key\[\d\]|[xd]\[\w+\]|start\[\w+\]/g, ""), /\.\w+\(|\.\.\.|\bconst \[|\bfor \(const/);
  const alone = (0, eval)(`(${text})`) as typeof readToken;
  const methods = ["map", "push", "join", Symbol.iterator] as const;
  const real = methods.map((name) => Object.getOwnPropertyDescriptor(Array.prototype, name)!);
  try {
    for (const name of methods) Object.defineProperty(Array.prototype, name, { value: () => { throw new Error("a method of the page"); }, configurable: true });
    assert.equal(`${alone(key, READS, 7, 1)[0]}.${alone(key, READS, 7, 1)[3]}`, `${token.split(",")[0]}.${token.split(",")[3]}`);
  } finally {
    methods.forEach((name, i) => Object.defineProperty(Array.prototype, name, real[i]!));
  }
});
