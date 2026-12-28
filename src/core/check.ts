// Is the fix of a note there? Once the page is loaded again, the marked element is read and compared to what the
// note kept. Pure: the overlay reads the page.

import { isUndone } from "./changes.ts";
import { ANCHOR_TEXT_MAX, ATTRIBUTES_MAX, ATTRIBUTE_NAME_MAX, STYLE_PROPS, VALUE_MAX, isQuestion, type Annotation, type ElementAnchor, type Thread, type Viewport } from "./model.ts";

/** What the page shows of an element, read as the note read it. */
export type Seen = Pick<ElementAnchor, "text" | "attributes" | "styles">;
export type CheckResult = "changed" | "same" | "missing";
/** name: a style, an attribute, or "text". null: the attribute is not there. */
export interface Difference { name: string; before: string | null; after: string | null }
export interface Check { result: CheckResult; differences: Difference[] }

/**
 * Only a fix of an agent, seen on a page loaded since. Not a question, which changes no file, nor a request to undo,
 * whose note holds the state before the fix, nor a fix undone since. A note from an MCP client has no styles to
 * compare with. notes: those of the site.
 */
export function canCheck(
  note: Pick<Thread, "annotation" | "resolution" | "turns" | "incompleteTurns">,
  notes: Pick<Thread, "annotation" | "resolution">[],
  loadedAt: number,
): boolean {
  const { annotation, resolution } = note;
  return (
    resolution?.author.kind === "agent" &&
    loadedAt > Date.parse(resolution.resolvedAt) &&
    annotation.source.kind === "extension" &&
    !annotation.undoes &&
    !note.incompleteTurns &&
    !isQuestion(note) &&
    !isUndone(notes, note)
  );
}

/** The color of a border of no width follows "color": only its width and style tell. */
const borderless = (value: string) => /^0px \S+/.exec(value)?.[0] ?? value;
const sameStyle = (name: string, before: string, after: string) =>
  name === "border" ? borderless(before) === borderless(after) : before === after;

/** In another window, only the look of an element does not change on its own: a size, a margin or a layout can. */
const LOOK = new Set<string>(["font-family", "font-weight", "color", "background-color", "border", "box-shadow", "opacity"]);
/** At another zoom, a border of 1px is not 1px wide: only its style and color tell. */
const unsized = (value: string) => value.replace(/^\S+ /, "");
const followsWindow = (name: string, before: string, after: string, sameZoom: boolean) =>
  !LOOK.has(name) || (name === "border" && !sameZoom && unsized(before) === unsized(after));

/** Cut as the note was stored. Half an emoji left by the cut became U+FFFD on the way to the storage. */
const cut = (value: string, max: number) => value.slice(0, max).toWellFormed();
const cutAll = (attributes: Record<string, string>) =>
  new Map(Object.entries(attributes).map(([name, value]) => [cut(name, ATTRIBUTE_NAME_MAX), cut(value, VALUE_MAX)]));

/**
 * seen: null when the selector finds no element, or several. viewport: the window now.
 * Gives null when only the window may explain what differs: neither "changed" nor "same" would be sure.
 */
export function compareElement(annotation: Pick<Annotation, "mark" | "viewport">, seen: Seen | null, viewport: Viewport): Check | null {
  if (!seen) return { result: "missing", differences: [] };
  const { anchor } = annotation.mark;
  const then = annotation.viewport;
  const sameZoom = then?.devicePixelRatio === viewport.devicePixelRatio;
  const sameWindow = sameZoom && then?.width === viewport.width && then.height === viewport.height;
  const differences: Difference[] = [];
  let unsure = false;

  for (const name of STYLE_PROPS) {
    const before = cut(anchor.styles[name] ?? "", VALUE_MAX);
    if (!before || (!sameWindow && (name === "width" || name === "height"))) continue;
    const after = cut(seen.styles[name] ?? "", VALUE_MAX);
    if (sameStyle(name, before, after)) continue;
    if (!sameWindow && followsWindow(name, before, after, sameZoom)) unsure = true;
    else differences.push({ name, before, after });
  }

  const text = cut(anchor.text, ANCHOR_TEXT_MAX);
  const textNow = cut(seen.text, ANCHOR_TEXT_MAX);
  if (textNow !== text) differences.push({ name: "text", before: text, after: textNow });

  // By name: the browser's storage does not keep the order.
  const now = cutAll(seen.attributes);
  const kept = cutAll(anchor.attributes);
  for (const [name, before] of kept) {
    const after = now.get(name) ?? null;
    if (after !== before) differences.push({ name, before, after });
  }
  // A full note may have left attributes out: one more cannot be told from one left out.
  if (kept.size < ATTRIBUTES_MAX) {
    for (const [name, after] of now) if (!kept.has(name)) differences.push({ name, before: null, after });
  }

  if (differences.length > 0) return { result: "changed", differences };
  return unsure ? null : { result: "same", differences };
}
