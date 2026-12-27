// The notes by page, by priority or by component, for the menu and the summary for a pull request.
// Pure, tested in tests/unit/groups.test.ts.

import { PRIORITIES, pageKeyOf, priorityOf, type Annotation } from "./model.ts";
import type { SourceHint } from "./source-hint.ts";

export const GROUPINGS = ["page", "priority", "component"] as const;
export type Grouping = (typeof GROUPINGS)[number];

interface Noted { annotation: Annotation }
/** key: the page, the priority or the component. name: of the component only; null: the notes without one. */
export interface NoteGroup<T> { key: string; name: string | null; notes: T[] }

/** One word that a file or a component can have as a name: the page writes it, and an agent reads it in a list. */
const NAME = /^[\p{L}\p{M}\p{N}_$.+\-()[\]]{1,100}$/u;

/**
 * The component of a note, from its source hint. key: the whole path of the file, so that two index.tsx stay apart;
 * name: the file without its folders, otherwise the component. null: no hint, or no name that can be shown.
 */
export function componentOf(hint: SourceHint | null | undefined): { key: string; name: string } | null {
  const name = [hint?.file?.split(/[/\\]/).at(-1), hint?.component].find((text) => text && NAME.test(text));
  return name ? { key: hint!.file ?? name, name } : null;
}

const rank = ({ annotation }: Noted) => PRIORITIES.indexOf(priorityOf(annotation));
/** The most urgent first, then in pin order. */
export const byUrgency = (a: Noted, b: Noted): number => rank(a) - rank(b) || a.annotation.seq - b.annotation.seq;

/** Pages: the one with the most recent note first. Priorities: in their order. Components: the most urgent first, the notes without one last. */
export function groupNotes<T extends Noted>(notes: T[], by: Grouping): NoteGroup<T>[] {
  const groups = new Map<string, NoteGroup<T>>();
  for (const note of notes) {
    const { annotation } = note;
    const component = by === "component" ? componentOf(annotation.mark.anchor.sourceHint) : null;
    const key = by === "page" ? pageKeyOf(annotation.page.url) : by === "priority" ? priorityOf(annotation) : (component?.key ?? "");
    const group = groups.get(key) ?? { key, name: component?.name ?? null, notes: [] };
    group.notes.push(note);
    groups.set(key, group);
  }
  const all = [...groups.values()];
  if (by === "page") {
    const latest = (group: NoteGroup<T>) => group.notes.reduce((max, { annotation: { createdAt } }) => (createdAt > max ? createdAt : max), "");
    return all.sort((a, b) => latest(b).localeCompare(latest(a)));
  }
  for (const group of all) group.notes.sort(byUrgency);
  return all.sort((a, b) => Number(a.key === "") - Number(b.key === "") || byUrgency(a.notes[0]!, b.notes[0]!));
}
