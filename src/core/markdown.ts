// "Copy for Claude": notes in Markdown, to paste into an agent that does not have Markspot.
// Pure, tested in tests/unit/markdown.test.ts.
//
// Only the request is written by the person. The rest comes from the page: each value fits on
// one line, between backticks, so that a site cannot add its own lines to it. An answer from an
// agent fits on one line too.

import { describeAccessibility } from "./accessibility.ts";
import { t } from "./i18n.ts";
import { cutText, isQuestion, type Annotation, type Author, type Resolution, type Turn } from "./model.ts";
import { describePageEvent } from "./page-events.ts";
import { describeScreen } from "./screens.ts";
import type { SourceHint } from "./source-hint.ts";
import { describeSteps, playwrightTest } from "./steps.ts";
import { describeStyleOrigin, type StyleOrigin } from "./style-origin.ts";

/** The styles that say something: neither empty, nor left at their neutral value. */
export function nonEmptyStyles(styles: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(styles).filter(([, v]) => v !== "" && v !== "none" && v !== "normal" && v !== "auto"),
  );
}

/** The start of a comment, for a list: 90 characters at most, cut between two words, with "…". flat: on one line. */
export function excerpt(flat: string): string {
  // One extra character: if the 91st is a space, the word that ends at the 90th is whole and stays.
  const head = flat.slice(0, 91);
  const words = /\s/.test(head) ? head.replace(/\s+\S*$/, "") : ""; // a single word: cut off at exactly 90
  return flat.length <= 90 ? flat : `${(words || cutText(flat, 90)).trimEnd()}…`;
}

export const flat = (text: string) => text.replaceAll("`", "'").replace(/\s+/g, " ").trim();
export const code = (text: string) => `\`${flat(text)}\``;

// The lines about the element, shared with the ticket of issue.ts.
export const elementLine = (selector: string): string => `- ${t("copy.element")} ${code(selector)}`;

export function componentLine({ component, file, line }: Pick<SourceHint, "component" | "file" | "line">): string {
  const path = file ? code(`${file}${line ? `:${line}` : ""}`) : "";
  const name = component ? code(component) : "";
  return `- ${t("copy.component")} ${[name, name && path ? `(${path})` : path].filter(Boolean).join(" ")}`;
}

export function stylesLine(styles: Record<string, string>): string[] {
  const list = Object.entries(nonEmptyStyles(styles)).map(([name, value]) => `${name}: ${value}`).join("; ");
  return list ? [`- ${t("copy.styles")} ${code(list)}`] : [];
}

export const originLines = (origins: StyleOrigin[]): string[] =>
  origins.length > 0 ? [`- ${t("copy.styleOrigins")}`, ...origins.map((origin) => `  - ${code(describeStyleOrigin(origin))}`)] : [];

/** What a note needs to be copied: its thread too, when it has one. */
export interface CopiedNote { annotation: Annotation; resolution?: Resolution | null; turns?: Turn[]; omittedTurns?: number; incompleteTurns?: true }

function renderMessage({ author, text }: { author: Author; text: string }): string {
  return author.kind === "user" ? `**${t("copy.followUp")}** ${text.trim()}` : `**${t("copy.answer", { name: flat(author.name) })}** ${flat(text)}`;
}

function renderNote({ annotation, resolution, turns = [], omittedTurns = 0, incompleteTurns }: CopiedNote): string {
  const { seq, author, page, comment, mark, viewport, events = [], steps } = annotation;
  const { selector, text, tag, attributes, styles, sourceHint, styleOrigins, screens, accessibility } = mark.anchor;
  const attributeList = Object.entries(attributes).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ");
  const lines = [`${elementLine(selector)} (${code(`<${tag}>`)})${text ? `, ${t("copy.text")} ${code(text)}` : ""}`];
  if (mark.kind === "region") {
    const { x, y, width, height } = mark.rectInAnchor;
    const [left, top, w, h] = [x, y, width, height].map(Math.round);
    lines.push(`- ${t("copy.region")} ${w}×${h}, x ${left}, y ${top}`);
  }
  if (attributeList) lines.push(`- ${t("copy.attributes")} ${code(attributeList)}`);
  if (sourceHint) lines.push(componentLine(sourceHint));
  lines.push(...stylesLine(styles), ...originLines(styleOrigins ?? []));
  if (accessibility) lines.push(`- ${t("copy.accessibility")}`, ...describeAccessibility(accessibility).map((line) => `  - ${code(line)}`));
  if (viewport) lines.push(`- ${t("copy.screen")} ${viewport.width}×${viewport.height}`);
  if (screens) lines.push(`- ${t("copy.screens")}`, ...screens.map((screen) => `  - ${code(describeScreen(screen))}`));
  for (const event of events) lines.push(`- ${t(event.kind === "console" ? "copy.console" : "copy.network")} ${code(describePageEvent(event, page.url))}`);
  // In the code, a text of the page cannot hold a backtick (quote): it cannot close the fence.
  if (steps) lines.push(`- ${t("copy.steps")}`, ...describeSteps(steps).map((line, i) => `  ${i + 1}. ${code(line)}`), `- ${t("copy.test")}`, "", "```ts", playwrightTest(seq, steps), "```");
  // An agent may have copied a text from the page: its note is a suggestion, not a request.
  // Its text fits on one line: it cannot imitate another note.
  const byAgent = author.kind === "agent";
  const label = byAgent ? t("copy.suggestion", { name: flat(author.name) }) : t("copy.request");
  const messages = [
    ...turns,
    // Resolved by hand: the text only says so, it is not a message.
    ...(resolution?.author.kind === "agent" ? [{ author: resolution.author, text: resolution.reply }] : []),
  ].flatMap((message) => [renderMessage(message), ""]);
  const question = isQuestion({ annotation, turns }) ? [t("copy.question"), ""] : [];
  return [`## ${t("overlay.note", { seq })} — ${flat(page.url)}`, "", `**${label}** ${byAgent ? flat(comment) : comment.trim()}`, "", ...(omittedTurns > 0 ? [t("copy.omitted", { count: omittedTurns }), ""] : []), ...messages, ...(incompleteTurns ? [t("copy.incomplete"), ""] : []), ...question, ...lines].join("\n");
}

export function renderMarkdown(notes: CopiedNote[]): string {
  return `${[t("copy.intro"), ...notes.map(renderNote)].join("\n\n")}\n`;
}
