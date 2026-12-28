// The files of a fix, compared with the disk: right after the fix, then when the person asks to undo it.
// Only reads: Claude is the one that changes the files.

import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import type { FileChange } from "../core/changes.ts";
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

/**
 * The hash of a file, null if it does not exist, undefined if that is not certain. No link is followed, folders
 * included: it could lead out of the project. A folder replaced by a file, or a special file, is not certain either.
 */
async function hashOf(cwd: string, path: string): Promise<string | null | undefined> {
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  try {
    let at = cwd;
    for (const [i, segment] of segments.entries()) {
      at = join(at, segment);
      const found = await lstat(at);
      if (i < segments.length - 1) {
        if (!found.isDirectory()) return undefined;
        continue;
      }
      if (!found.isFile()) return undefined;
      const file = await open(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const opened = await file.stat();
        return opened.isFile() && opened.ino === found.ino && opened.dev === found.dev ? sha256(await file.readFile()) : undefined;
      } finally {
        await file.close();
      }
    }
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** Adds the state of each file. No state if it does not match what the fix did, as when the path was named from another folder. */
export function withHashes(cwd: string, changes: FileChange[]): Promise<FileChange[]> {
  return Promise.all(
    changes.map(async (change) => {
      const after = await hashOf(cwd, change.path);
      return after === undefined || (after === null) !== (change.op === "deleted") ? change : { ...change, after };
    }),
  );
}

/** The session's project, as `markspot listen` announces it. */
export function projectHere(cwd: string): ProjectRef | undefined {
  const name = cleanName(basename(cwd));
  return name ? { name, host: cleanName(hostname()), dir: projectOf(name, cwd).dir } : undefined;
}

export async function checkUndo(store: ThreadReader, cwd: string, undo: Thread): Promise<UndoCheck> {
  const { undoes } = undo.annotation;
  const origin = undoes ? await store.get(undoes.id) : null;
  if (!undoes || !origin) return { seq: null, changes: [], blocked: ["the note to undo was deleted"] };
  const { seq } = origin.annotation;
  const { resolution } = origin;
  if (!origin.verified || !resolution?.changes || !resolution.project) return { seq, changes: [], blocked: ["the changes of that note are no longer known"] };
  if (undoes.resolvedAt !== resolution.resolvedAt) return { seq, changes: [], blocked: ["that note was reopened and fixed again since"] };
  const here = projectHere(cwd);
  if (here?.dir !== resolution.project.dir || here.host !== resolution.project.host) return { seq, changes: [], blocked: ["the change was made in another folder or on another computer"] };
  const blocked: string[] = [];
  for (const { path, diff, after } of resolution.changes) {
    const name = JSON.stringify(path);
    if (after === undefined) blocked.push(`${name} could not be checked after the fix`);
    else if (diff.includes(MASK)) blocked.push(`the diff of ${name} has a masked secret`);
    else {
      const now = await hashOf(cwd, path);
      if (now === undefined) blocked.push(`${name} cannot be checked: a folder, a link or a special file is in its place or on its path`);
      else if (now !== after) blocked.push(`${name} ${now === null ? "was deleted" : "was modified"} since the fix`);
    }
  }
  return { seq, changes: resolution.changes, blocked };
}
