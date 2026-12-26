// Notes export file: everything Claude needs to read them without the extension.
// Pure, tested in tests/unit/export.test.ts.

import type { Annotation, CaptureKind, Resolution, ThreadState, Turn } from "./model.ts";

const EXPORT_FORMAT = "markspot-export";

/** The same words as the MCP server gives with such a note. */
const INCOMPLETE = "Part of this thread cannot be read: a message is missing, and it may be the user's last one, or a question. Tell the user and ask before you change anything.";

interface ExportedAnnotation extends Annotation {
  /** "resolved" if the person or Claude has resolved the note. */
  state: ThreadState;
  resolution: Resolution | null;
  /** The messages between the comment and the resolution, oldest first, without their screenshots. */
  turns: Turn[];
  /** The oldest messages that could not be read back from the local program. Absent: the thread is whole. */
  omittedTurns?: number;
  /** A message could not be read, anywhere in the thread: see warning. Absent: every message is there. */
  incompleteTurns?: true;
  warning?: typeof INCOMPLETE;
  /** PNG in base64, null if the screenshot is missing. */
  png: Record<CaptureKind, string | null>;
}

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  schemaVersion: 1;
  exportedAt: string;
  annotations: ExportedAnnotation[];
}

export function buildExport(
  annotations: Annotation[],
  pngOf: (annotation: Annotation, kind: CaptureKind) => string | null,
  now: Date,
  resolutionOf: (annotation: Annotation) => Resolution | null = () => null,
  threadOf: (annotation: Annotation) => { turns: Turn[]; omittedTurns: number; incompleteTurns?: true } | undefined = () => undefined,
): ExportFile {
  return {
    format: EXPORT_FORMAT,
    schemaVersion: 1,
    exportedAt: now.toISOString(),
    annotations: [...annotations]
      .sort((a, b) => a.seq - b.seq)
      .map((annotation) => {
        const { turns, omittedTurns, incompleteTurns } = threadOf(annotation) ?? { turns: [], omittedTurns: 0 };
        return {
          ...annotation,
          state: resolutionOf(annotation) ? "resolved" : "open",
          resolution: resolutionOf(annotation),
          turns,
          ...(omittedTurns > 0 ? { omittedTurns } : {}),
          ...(incompleteTurns ? { incompleteTurns, warning: INCOMPLETE } : {}),
          png: { zone: pngOf(annotation, "zone"), context: pngOf(annotation, "context") },
        };
      }),
  };
}

/** markspot-notes-2026-11-12-0805.json, local time, without any character forbidden on Windows. */
export function exportFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `markspot-notes-${date}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}
