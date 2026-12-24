// Hint of an element's source file, read in the page in development mode (Vue, Svelte,
// React). The page writes it: it is untrusted data, a search lead for Claude.
// Pure, tested in tests/unit/source-hint.test.ts.

export const FRAMEWORKS = ["vue", "svelte", "react"] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface SourceHint {
  framework: Framework;
  /** Name of the component, if known. */
  component: string | null;
  /** Path of the file as the build tool gives it (it may contain the user name). */
  file: string | null;
  line: number | null;
  column: number | null;
}

export const COMPONENT_MAX = 100;
export const FILE_MAX = 300;

/** Control characters, Unicode line separators and text direction controls. */
const UNSAFE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "g");

const text = (raw: unknown, max: number): string | null => {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(UNSAFE, "").trim().slice(0, max);
  return clean === "" ? null : clean;
};
const position = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 1_000_000 ? raw : null;

/** Keeps a well-formed hint, cut to the planned lengths; null for everything else. */
export function cleanSourceHint(raw: unknown): SourceHint | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!FRAMEWORKS.includes(r.framework as Framework)) return null;
  // Vite sometimes adds a query to the path (?vue&type=script): we remove it.
  const file = typeof r.file === "string" ? text(r.file.split(/[?#]/)[0], FILE_MAX) : null;
  const hint: SourceHint = {
    framework: r.framework as Framework,
    component: text(r.component, COMPONENT_MAX),
    file,
    line: file ? position(r.line) : null,
    column: file ? position(r.column) : null,
  };
  return hint.component || hint.file ? hint : null;
}

/** One line for Claude, the page's texts in JSON quotes. */
export function describeSourceHint(hint: SourceHint): string {
  const parts: string[] = [hint.framework];
  if (hint.component) parts.push(`component ${JSON.stringify(hint.component)}`);
  if (hint.file) {
    const at = hint.line ? `:${hint.line}${hint.column ? `:${hint.column}` : ""}` : "";
    parts.push(`file ${JSON.stringify(hint.file)}${at}`);
  }
  return parts.join(", ");
}
