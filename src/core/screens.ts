// What the page's style sheets change on the marked element at other screen sizes: the declarations
// whose value differs from the one at the size of the note. Read from the @media rules, not from a
// real rendering: a lead for Claude, who checks each size in a browser. The page writes these texts.
// The rules are read by extension/src/overlay/style-origin.ts. Pure, tested in tests/unit/screens.test.ts.

import { cleanDeclared } from "./style-origin.ts";

/** null: no declaration sets it at that size. */
export interface ScreenChange { property: string; before: string | null; after: string | null }

export interface ScreenStyles {
  width: number;
  changes: ScreenChange[];
  /** partial: something could not be read or was cut, the list may miss changes. unread: nothing is known for this size. */
  problem?: "partial" | "unread";
}

export const DEFAULT_WIDTHS = [375, 768, 1440];
const MAX_SCREENS = 5;
const MIN_WIDTH = 200;
const MAX_WIDTH = 4000;

const isWidth = (width: unknown): width is number => Number.isInteger(width) && (width as number) >= MIN_WIDTH && (width as number) <= MAX_WIDTH;

/** The widths typed in the options ("375, 768, 1440"), each one once. null when one of them is not valid, or without any. */
export function parseScreenWidths(raw: unknown): number[] | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split(/[\s,;]+/).filter(Boolean);
  const widths = [...new Set(parts.map((part) => (/^\d+$/.test(part) ? Number(part) : NaN)))];
  return widths.length > 0 && widths.length <= MAX_SCREENS && widths.every(isWidth) ? widths : null;
}

/** What the sizes may add to annotation.json, as it is written on disk: each size has its share. */
export const SCREENS_BUDGET = 5 * 1024;
/** The indentation of a change in the file, and what surrounds the changes of a size. */
const AROUND_CHANGE = 80;
const AROUND_SCREEN = 180;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function cleanChange(raw: unknown): ScreenChange | null {
  if (!raw || typeof raw !== "object") return null;
  const { property, before, after } = raw as Record<string, unknown>;
  if (typeof property !== "string" || !/^[a-z-]{1,60}$/.test(property)) return null;
  if (![before, after].every((value) => value === null || typeof value === "string")) return null;
  const [from, to] = [before, after].map((value) => (value === null ? null : cleanDeclared(value))) as [string | null, string | null];
  // The difference was in what is cut or masked: the same text twice says nothing.
  return from === to ? null : { property, before: from, after: to };
}

/** Rebuilds the sizes, secrets masked. A size is never dropped for its content: what is missing from it becomes its problem. */
export function cleanScreens(raw: unknown): ScreenStyles[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept = new Map<number, Record<string, unknown>>();
  for (const one of raw as unknown[]) {
    const width = (one as { width?: unknown } | null | undefined)?.width;
    if (isWidth(width) && !kept.has(width) && kept.size < MAX_SCREENS) kept.set(width, one as Record<string, unknown>);
  }
  if (kept.size === 0) return undefined;
  const room = SCREENS_BUDGET / kept.size - AROUND_SCREEN;
  return [...kept].map(([width, { changes: list, problem }]): ScreenStyles => {
    if (!Array.isArray(list) || problem === "unread") return { width, changes: [], problem: "unread" };
    const changes: ScreenChange[] = [];
    let used = 0;
    for (const one of list as unknown[]) {
      const change = cleanChange(one);
      if (!change) continue;
      used += bytes(change) + AROUND_CHANGE;
      if (used > room) break;
      changes.push(change);
    }
    return { width, changes, ...(problem !== undefined || changes.length < list.length ? { problem: "partial" as const } : {}) };
  });
}

/** One line for Claude, the page's texts in JSON quotes. */
export function describeScreen({ width, changes, problem }: ScreenStyles): string {
  if (problem === "unread") return `${width} px: could not be read, nothing is known for this size`;
  const quote = (value: string | null) => (value === null ? "not set" : JSON.stringify(value));
  const list = changes.map(({ property, before, after }) => `${property} ${quote(before)} → ${quote(after)}`).join(" · ") || "no change found";
  return `${width} px: ${list}${problem ? " (incomplete: some rules could not be read or did not fit, there may be other changes)" : ""}`;
}
