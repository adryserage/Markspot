import assert from "node:assert/strict";
import { test } from "node:test";
import { SCREENS_BUDGET, cleanScreens, describeScreen, parseScreenWidths, type ScreenStyles } from "../../src/core/screens.ts";

test("the widths typed in the options: one to five whole numbers from 200 to 4000, each one once", () => {
  assert.deepEqual(parseScreenWidths("375, 768, 1440"), [375, 768, 1440]);
  assert.deepEqual(parseScreenWidths(" 1440;375 768,"), [1440, 375, 768]);
  assert.deepEqual(parseScreenWidths("375, 768, 375"), [375, 768]);
  assert.deepEqual(parseScreenWidths("200,4000"), [200, 4000]);
  for (const wrong of ["", " , ", "199", "4001", "375, wide", "375px", "37.5", "-375", "1e3", "0x200", "300,301,302,303,304,305", 375, null, undefined, [375]]) {
    assert.equal(parseScreenWidths(wrong), null, JSON.stringify(wrong));
  }
});

const change = (n: number, text = "x") => ({ property: "width", before: `${n}px`, after: text });
const added = (screens?: ScreenStyles[]) => Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a", screens } } }, null, 2)) - Buffer.byteLength(JSON.stringify({ mark: { anchor: { tag: "a" } } }, null, 2));

test("when the limit cuts changes, the size stays and says that it is not complete", () => {
  for (const count of [1, 3, 5]) {
    for (const text of ["é", "é".repeat(200), '"\\'.repeat(100)]) {
      const raw = Array.from({ length: count }, (_, i) => ({ width: 300 + i, changes: Array.from({ length: 300 }, (_, n) => change(n, text)) }));
      const kept = cleanScreens(raw)!;
      assert.deepEqual(kept.map(({ width }) => width), raw.map(({ width }) => width));
      for (const { changes, problem } of kept) {
        assert.ok(changes.length > 0 && changes.length < 300);
        assert.equal(problem, "partial");
      }
      assert.ok(added(kept) <= SCREENS_BUDGET, `${added(kept)} bytes`);
      assert.deepEqual(cleanScreens(kept), kept, "cleaned again by the local program");
    }
  }
  assert.deepEqual(cleanScreens([{ width: 375, changes: [change(1)] }]), [{ width: 375, changes: [change(1)] }], "nothing cut, nothing said");
});

test("a secret, an address and a line break in a value never reach the note", () => {
  const token = "ghp_".padEnd(40, "a1B2");
  const [screen] = cleanScreens([{ width: 375, changes: [{ property: "background", before: `url(https://a.test/?token=s3cret)`, after: `"${token}"\nx` }] }])!;
  const [{ before, after }] = screen!.changes as unknown as [{ before: string; after: string }];
  assert.equal(before, "url(…)");
  assert.ok(!after.includes(token) && !after.includes("\n"), after);
});

test("two values that come out the same once cut or masked are not a change: the size says that something is missing", () => {
  const long = "a".repeat(210);
  const secret = (end: string) => "ghp_".padEnd(39, "a1B2") + end;
  for (const [before, after] of [[`${long}, serif`, `${long}, monospace`], [secret("x"), secret("y")], ["url(a.png)", "url(b.png)"]]) {
    assert.deepEqual(cleanScreens([{ width: 375, changes: [{ property: "font-family", before, after }, change(1)] }]), [{ width: 375, changes: [change(1)], problem: "partial" }]);
  }
});

test("a malformed part is dropped and the size says so; a size without a valid width is not one", () => {
  assert.deepEqual(cleanScreens([{ width: 375, changes: [change(1), { property: "x;y", before: "1", after: "2" }, { property: "width", before: 1, after: null }, null] }]), [{ width: 375, changes: [change(1)], problem: "partial" }]);
  assert.deepEqual(cleanScreens([{ width: 375 }, { width: 768, changes: [change(1)], problem: "unread" }, { width: 1440, changes: [], problem: "other" }]), [
    { width: 375, changes: [], problem: "unread" },
    { width: 768, changes: [], problem: "unread" },
    { width: 1440, changes: [], problem: "partial" },
  ]);
  assert.deepEqual(cleanScreens([{ width: 375, changes: [] }, { width: 375, changes: [change(1)] }])?.length, 1);
  for (const wrong of [undefined, null, {}, "375", [], [null, 3, { width: "375" }, { width: 5, changes: [] }]]) assert.equal(cleanScreens(wrong), undefined);
});

test("one line per size: the changes, none found, not complete, or not read", () => {
  assert.equal(
    describeScreen({ width: 768, changes: [{ property: "width", before: "340px", after: "100%" }, { property: "display", before: null, after: "none" }] }),
    '768 px: width "340px" → "100%" · display not set → "none"',
  );
  assert.equal(describeScreen({ width: 1440, changes: [] }), "1440 px: no change found");
  assert.match(describeScreen({ width: 375, changes: [change(1)], problem: "partial" }), /^375 px: width "1px" → "x" \(incomplete: /);
  assert.match(describeScreen({ width: 375, changes: [], problem: "partial" }), /^375 px: no change found \(incomplete: /);
  assert.match(describeScreen({ width: 375, changes: [], problem: "unread" }), /^375 px: could not be read/);
});
