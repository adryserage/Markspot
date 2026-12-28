// The files Claude changed to resolve a note, and the request to undo them.
// Pure, tested in tests/unit/changes.test.ts.

import type { Annotation, Resolution, Thread } from "./model.ts";
import { maskSecrets } from "./secrets.ts";

export interface FileChange {
  /** Relative to the session's folder, with "/". */
  path: string;
  /** What the fix did to the file: undoing "created" deletes it, undoing "modified" never does. */
  op: "created" | "modified" | "deleted";
  /** The hunks of a unified diff, without the file headers. */
  diff: string;
  /** sha256 of the file right after the fix; null: the fix deleted it. Absent: not checked, so it cannot be undone. */
  after?: string | null;
}

export const MAX_CHANGES = 50;
/** For all the files of a note: a thread goes to the extension in one frame of 1 MB. */
export const MAX_DIFF_CHARS = 100_000;
const DIFF_LINES_SHOWN = 200;

/** A relative path, which cannot carry the name of a home folder. Control and direction characters would falsify its display. */
export const isProjectPath = (path: string): boolean =>
  path.length > 0 && path.length <= 1000 && !/^[/~]|^[a-z][a-z\d+.-]*:|\\|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu.test(path) && !path.split("/").includes("..");

/** The number of lines a hunk announces on each side, before and after. */
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Reads a unified diff of one file: what it does to the file, and its hunks, secrets masked. null if it is not
 * one. The "---" and "+++" headers can carry absolute paths: only /dev/null is read there, then they are dropped.
 */
export function readDiff(raw: string): Pick<FileChange, "op" | "diff"> | null {
  const start = /^@@ /m.exec(raw)?.index;
  if (start === undefined) return null;
  const headers = raw.slice(0, start).split(/\r?\n/);
  const starting = (mark: string) => headers.filter((line) => line.startsWith(mark));
  const [old, now] = [starting("--- "), starting("+++ ")];
  if (starting("diff ").length > 1 || old.length > 1 || now.length !== old.length) return null;

  // Each hunk holds exactly the lines it announces: the headers of a second file cannot pass for content.
  const lines = raw.slice(start).split("\n");
  let end = 0;
  let [before, after] = [0, 0];
  let hunks = 0;
  let zero = { before: false, after: false };
  while (HUNK.test(lines[end] ?? "")) {
    const [, from, a = "1", to, b = "1"] = HUNK.exec(lines[end++]!)!;
    [before, after] = [Number(a), Number(b)];
    zero = { before: from === "0" && before === 0, after: to === "0" && after === 0 };
    hunks++;
    while (before > 0 || after > 0 || lines[end]?.startsWith("\\")) {
      const line = lines[end++];
      if (line === undefined) return null;
      const mark = line === "" || line === "\r" ? " " : line[0];
      if (mark === "\\") continue;
      if (mark !== " " && mark !== "+" && mark !== "-") return null;
      if (mark !== "+") before--;
      if (mark !== "-") after--;
      if (before < 0 || after < 0) return null;
    }
  }
  if (hunks === 0 || lines.slice(end).some((line) => line.trim() !== "")) return null;

  const missing = (header: string | undefined) => /^\S+ \/dev\/null(?:\s|$)/.test(header ?? "");
  const [created, deleted] = [missing(old[0]), missing(now[0])];
  if (created && deleted) return null;
  // A file created and an empty file filled have the same hunk (and so do deleted and emptied): the headers must tell.
  if (created ? hunks > 1 || !zero.before : zero.before && old.length === 0) return null;
  if (deleted ? hunks > 1 || !zero.after : zero.after && old.length === 0) return null;
  return { op: created ? "created" : deleted ? "deleted" : "modified", diff: maskSecrets(lines.slice(0, end).join("\n")) };
}

export function diffStats(diff: string): { added: number; removed: number } {
  const lines = diff.split("\n");
  const starting = (mark: string) => lines.filter((line) => line.startsWith(mark)).length;
  return { added: starting("+"), removed: starting("-") };
}

/** The lines to show, and how many are left out. */
export function shownDiff(diff: string): { lines: string[]; hidden: number } {
  const lines = diff.split("\n");
  return { lines: lines.slice(0, DIFF_LINES_SHOWN), hidden: Math.max(0, lines.length - DIFF_LINES_SHOWN) };
}

/** Can the person ask for this fix to be undone? Only a signed note, whose files were all checked after the fix. */
export const canUndo = ({ annotation, resolution, verified }: Thread): boolean =>
  verified === true &&
  !annotation.undoes &&
  resolution?.project !== undefined &&
  resolution.changes !== undefined &&
  resolution.changes.length > 0 &&
  resolution.changes.every((change) => change.after !== undefined);

/** The request to undo this resolution of a note: the one open or done, otherwise the last refused. One made for an earlier fix does not count. */
export function lastUndo<T extends { annotation: Annotation; resolution: Resolution | null }>(notes: T[], origin: T): T | undefined {
  const asked = notes
    .filter(({ annotation: { undoes, author } }) => author.kind === "user" && undoes?.id === origin.annotation.id && undoes.resolvedAt === origin.resolution?.resolvedAt)
    .sort((a, b) => b.annotation.seq - a.annotation.seq);
  return asked.find((undo) => undoState(undo) !== "refused") ?? asked[0];
}

/** Open, undone (Claude gives the files it put back), or refused. */
export const undoState = (undo: { resolution: Resolution | null }): "open" | "done" | "refused" =>
  !undo.resolution ? "open" : undo.resolution.changes ? "done" : "refused";

/** Is the fix of this note undone, its files put back? */
export function isUndone<T extends { annotation: Annotation; resolution: Resolution | null }>(notes: T[], note: T): boolean {
  const undo = lastUndo(notes, note);
  return undo !== undefined && undoState(undo) === "done";
}
