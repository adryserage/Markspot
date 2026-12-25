// The files Claude changed to resolve a note, and the request to undo them.
// Pure, tested in tests/unit/changes.test.ts.

import type { Annotation, Resolution, Thread } from "./model.ts";
import { maskSecrets } from "./secrets.ts";

export interface FileChange {
  /** Relative to the session's folder, with "/". */
  path: string;
  /** The hunks of a unified diff, without the file headers. */
  diff: string;
  /** sha256 of the file right after the fix; null: the fix deleted it. Absent: not checked, so it cannot be undone. */
  after?: string | null;
}

export const MAX_CHANGES = 50;
/** For all the files of a note: a thread goes to the extension in one frame of 1 MB. */
export const MAX_DIFF_CHARS = 100_000;
export const DIFF_LINES_SHOWN = 200;

/** A relative path, which cannot carry the name of a home folder. Control and direction characters would falsify its display. */
export const isProjectPath = (path: string): boolean =>
  path.length > 0 && path.length <= 1000 && !/^[/~]|^[a-z][a-z\d+.-]*:|\\|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu.test(path) && !path.split("/").includes("..");

/**
 * The hunks of a diff of one file, secrets masked. null if it is not one. What comes before the first
 * hunk is dropped: the "---" and "+++" headers can carry absolute paths.
 */
export function cleanDiff(raw: string): string | null {
  const start = /^@@(?!@)/m.exec(raw)?.index;
  if (start === undefined) return null;
  const hunks = raw.slice(start).replace(/\n$/, "");
  // The headers of a second file would pass for a removed and an added line.
  if (/^--- .*\n\+\+\+ .*\n@@/m.test(hunks)) return null;
  if (!hunks.split("\n").every((line) => /^(?:[ +\-\\]|@@(?!@)|\r?$)/.test(line))) return null;
  return maskSecrets(hunks);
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
  (resolution.changes?.length ?? 0) > 0 &&
  resolution.changes!.every((change) => change.after !== undefined);

/** The last request to undo the current resolution of a note. One made before the note was reopened and fixed again does not count. */
export function lastUndo<T extends { annotation: Annotation; resolution: Resolution | null }>(notes: T[], origin: T): T | undefined {
  const since = Date.parse(origin.resolution?.resolvedAt ?? "");
  return notes
    .filter(({ annotation: a }) => a.undoes === origin.annotation.id && a.author.kind === "user" && Date.parse(a.createdAt) >= since)
    .sort((a, b) => b.annotation.seq - a.annotation.seq)[0];
}

/** Open, undone (Claude gives the files it put back), or refused. */
export const undoState = (undo: { resolution: Resolution | null }): "open" | "done" | "refused" =>
  !undo.resolution ? "open" : undo.resolution.changes ? "done" : "refused";
