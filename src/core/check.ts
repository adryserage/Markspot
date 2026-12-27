// Is the fix of a note there? Once the page is loaded again, the marked element is read and compared to what the
// note kept. Pure: the overlay reads the page.

import { ANCHOR_TEXT_MAX, ATTRIBUTES_MAX, ATTRIBUTE_NAME_MAX, STYLE_PROPS, VALUE_MAX, isQuestion, type Annotation, type ElementAnchor, type Thread, type Viewport } from "./model.ts";

/** What the page shows of an element, read as the note read it. */
export type Seen = Pick<ElementAnchor, "text" | "attributes" | "styles">;
export type CheckResult = "changed" | "same" | "missing";
/** name: a style, an attribute, or "text". null: the attribute is not there. */
export interface Difference { name: string; before: string | null; after: string | null }
export interface Check { result: CheckResult; differences: Difference[] }

/**
 * Only a fix of an agent, seen on a page loaded since. Not a question, which changes no file, nor a request to undo,
 * whose note holds the state before the fix. A note from an MCP client has no styles to compare with.
 */
export function canCheck(note: Pick<Thread, "annotation" | "resolution" | "turns" | "incompleteTurns">, loadedAt: number): boolean {
  const { annotation, resolution } = note;
  return (
    resolution?.author.kind === "agent" &&
    loadedAt > Date.parse(resolution.resolvedAt) &&
    annotation.source.kind === "extension" &&
    !annotation.undoes &&
    !note.incompleteTurns &&
    !isQuestion(note)
  );
}

/** The color of a border of no width follows "color": only its width and style tell. */
const borderless = (value: string) => /^0px \S+/.exec(value)?.[0] ?? value;
const sameStyle = (name: string, before: string, after: string) =>
  name === "border" ? borderless(before) === borderless(after) : before === after;

/** seen: null when the selector finds no element, or several. viewport: the window now. */
export function compareElement(annotation: Pick<Annotation, "mark" | "viewport">, seen: Seen | null, viewport: Viewport): Check {
  if (!seen) return { result: "missing", differences: [] };
  const { anchor } = annotation.mark;
  const then = annotation.viewport;
  // In another window, the size of an element changes on its own.
  const sameWindow = then && then.width === viewport.width && then.height === viewport.height && then.devicePixelRatio === viewport.devicePixelRatio;
  const differences: Difference[] = [];

  for (const name of STYLE_PROPS) {
    const before = anchor.styles[name];
    if (!before || (!sameWindow && (name === "width" || name === "height"))) continue;
    const after = (seen.styles[name] ?? "").slice(0, VALUE_MAX);
    if (!sameStyle(name, before, after)) differences.push({ name, before, after });
  }

  const text = seen.text.slice(0, ANCHOR_TEXT_MAX);
  if (text !== anchor.text) differences.push({ name: "text", before: anchor.text, after: text });

  // Cut as the note was stored. By name: the browser's storage does not keep the order.
  const now = new Map(Object.entries(seen.attributes).map(([name, value]) => [name.slice(0, ATTRIBUTE_NAME_MAX), value.slice(0, VALUE_MAX)]));
  const kept = Object.entries(anchor.attributes);
  for (const [name, before] of kept) {
    const after = now.get(name) ?? null;
    if (after !== before) differences.push({ name, before, after });
  }
  // A full note may have left attributes out: one more cannot be told from one left out.
  if (kept.length < ATTRIBUTES_MAX) {
    for (const [name, after] of now) if (!Object.hasOwn(anchor.attributes, name)) differences.push({ name, before: null, after });
  }

  return { result: differences.length > 0 ? "changed" : "same", differences };
}
