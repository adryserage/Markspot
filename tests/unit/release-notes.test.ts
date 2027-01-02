import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { releaseNotes } from "../../scripts/release-notes.ts";

const changelog = "# Changelog\n\n## 1.10.0 (2027-01-03)\n\n- Ten\n\n## 1.1.0 (2027-01-02)\n\n### Fixed\n\n- One\n\n## 1.0.0 (2027-01-01)\n";

test("the notes of a release are the section of its version, and no other", () => {
  const notes = releaseNotes("v1.1.0", "1.1.0", changelog);
  assert.match(notes, /markspot@1\.1\.0`/);
  assert.ok(notes.endsWith("\n\n### Fixed\n\n- One\n"));
  assert.doesNotMatch(notes, /Ten|1\.0\.0/);
});

test("a tag that is not the version of package.json is refused", () => {
  for (const tag of ["v1.1.1", "1.1.0", "v1.1", "v1.1.0-beta.0", "v1.10.0", "V1.1.0", "v1.1.0 ", ""]) {
    assert.throws(() => releaseNotes(tag, "1.1.0", changelog), /does not match/, tag);
  }
});

test("a version missing from the changelog, or with nothing under its title, is refused", () => {
  assert.throws(() => releaseNotes("v1.2.0", "1.2.0", changelog), /says nothing/);
  assert.throws(() => releaseNotes("v1.0.0", "1.0.0", changelog), /says nothing/);
});

test("every action of the release workflow is pinned to a commit", () => {
  const uses = readFileSync(".github/workflows/release.yml", "utf8").match(/uses: .*/g)!;
  for (const line of uses) assert.match(line, /^uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
});
