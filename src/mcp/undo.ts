// The files of a fix, compared with the disk: right after the fix, then when the person asks to undo it.
// Only reads: Claude is the one that changes the files.

import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { diffStats, type FileChange } from "../core/changes.ts";
import type { ProjectRef, Thread } from "../core/model.ts";
import { MASK } from "../core/secrets.ts";
import { cleanName, projectOf } from "../store/dispatch.ts";
import { sha256 } from "../store/integrity.ts";
import type { ThreadReader } from "../store/store.ts";

/** The answer to a request to undo. blocked: why no file may be touched; empty: go. */
export interface UndoCheck {
  /** Number of the note to undo, null if it is gone. */
  seq: number | null;
  changes: FileChange[];
  blocked: string[];
}

/** The hash of a file, null if it does not exist, undefined if it cannot be read. */
async function hashOf(cwd: string, path: string): Promise<string | null | undefined> {
  try {
    return sha256(await readFile(join(cwd, path)));
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? null : undefined;
  }
}

/** Only removed lines, in one hunk that leaves nothing. */
const deletesFile = (diff: string): boolean => /^@@ -\S+ \+0,0 @@/.test(diff) && diffStats(diff).added === 0;

/** Adds the state of each file. A missing file that the diff does not delete was named from another folder: no state. */
export function withHashes(cwd: string, changes: FileChange[]): Promise<FileChange[]> {
  return Promise.all(
    changes.map(async ({ path, diff }) => {
      const after = await hashOf(cwd, path);
      return after === undefined || (after === null && !deletesFile(diff)) ? { path, diff } : { path, diff, after };
    }),
  );
}

/** The session's project, as `markspot listen` announces it. */
export function projectHere(cwd: string): ProjectRef | undefined {
  const name = cleanName(basename(cwd));
  return name ? { name, host: cleanName(hostname()), dir: projectOf(name, cwd).dir } : undefined;
}

export async function checkUndo(store: ThreadReader, cwd: string, undo: Thread): Promise<UndoCheck> {
  const origin = undo.annotation.undoes ? await store.get(undo.annotation.undoes) : null;
  if (!origin) return { seq: null, changes: [], blocked: ["the note to undo was deleted"] };
  const { seq } = origin.annotation;
  const { resolution } = origin;
  if (!origin.verified || !resolution?.changes || !resolution.project) return { seq, changes: [], blocked: ["the changes of that note are no longer known"] };
  if (Date.parse(undo.annotation.createdAt) < Date.parse(resolution.resolvedAt)) return { seq, changes: [], blocked: ["that note was reopened and fixed again since"] };
  const here = projectHere(cwd);
  if (here?.dir !== resolution.project.dir || here.host !== resolution.project.host) return { seq, changes: [], blocked: ["the change was made in another folder or on another computer"] };
  const blocked: string[] = [];
  for (const { path, diff, after } of resolution.changes) {
    const name = JSON.stringify(path);
    if (after === undefined) blocked.push(`${name} could not be checked after the fix`);
    else if (diff.includes(MASK)) blocked.push(`the diff of ${name} has a masked secret`);
    else {
      const now = await hashOf(cwd, path);
      if (now === undefined) blocked.push(`${name} cannot be read`);
      else if (now !== after) blocked.push(`${name} ${now === null ? "was deleted" : "was modified"} since the fix`);
    }
  }
  return { seq, changes: resolution.changes, blocked };
}
