// Where the reading of a long text stops: what is kept, and what a cut must not let through.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CHARS, withoutEnd } from "../../extension/src/overlay/page-text.ts";

const TOKEN = `ghp_${"a1B2".repeat(9)}`;

test("a long text without spaces keeps its beginning", () => {
  for (const text of ["漢".repeat(MAX_CHARS + 2), "𠮷".repeat(MAX_CHARS), "サーバー。".repeat(2000), "ภาษาไทย".repeat(1500)]) assert.equal(withoutEnd(text), `${text}…`);
  assert.equal(withoutEnd(`${"𠮷".repeat(3)}\ud842`), "𠮷𠮷𠮷…", "half of a character");
});

test("the start of a token goes whole, wherever the cut is", () => {
  for (const before of ["漢字", "サーバー", "です。", "ไทย", "word ", "漢字 "]) {
    for (let length = 1; length <= TOKEN.length; length++) assert.equal(withoutEnd(before + TOKEN.slice(0, length)), `${before}…`);
  }
});

test("the cut value of a name that announces a secret goes whole, whatever its letters", () => {
  const cuts = [
    ["token=漢字漢", "token=…"],
    ["token: 漢字漢", "token: …"],
    ["見る token: 漢字漢字漢字abc", "見る token: …"],
    ["api_key=abc漢字", "api_key=…"],
    ['{"token":"漢字,漢字漢', '{"token":…'],
    ['{"token":"漢\\"字漢', '{"token":…'],
    ['{\\"token\\":\\"漢字漢', '{\\"token\\":…'],
    ["password='漢字 漢", "password=…"],
  ] as const;
  for (const [text, expected] of cuts) assert.equal(withoutEnd(text), expected);
  assert.equal(withoutEnd('"token":"漢字漢","名":"漢字'), '"token":"漢字漢","名":"漢字…', "a value that ends before the cut");
});

test("a value with an escaped quote goes whole, wherever the cut is", () => {
  for (const quote of ['"', "'"]) {
    const value = `漢字\\${quote}漢字漢字\\${quote}漢字`;
    for (const name of ["token=", "token: ", '"token":']) {
      for (const open of ["", '"', "'", '\\"', "\\'"]) {
        for (let length = 1; length <= value.length; length++) {
          const text = `見る ${name}${open}${value.slice(0, length)}`;
          assert.equal(withoutEnd(text), `見る ${name}…`, text);
        }
      }
    }
  }
});

test("a text with spaces still loses its last word", () => {
  assert.equal(withoutEnd("mot coupé"), "mot …");
  assert.equal(withoutEnd("mot coupé  "), "mot …");
  for (const text of ["abc", "", "  ", "a".repeat(MAX_CHARS)]) assert.equal(withoutEnd(text), "…");
});

test("a page cannot make the cut slow", () => {
  for (const unit of ["token=", "token='", "token=\"'", "token\\\\\\\\", "token=\\\\\"", "token ", "a", "漢", " "]) {
    // Processor time: a busy computer does not make the test fail.
    const start = process.cpuUsage();
    withoutEnd(`${unit.repeat((2 * MAX_CHARS) / unit.length)}, 漢`);
    const { user, system } = process.cpuUsage(start);
    assert.ok(user + system < 2_000_000, `${unit}: ${(user + system) / 1000} ms`);
  }
});
