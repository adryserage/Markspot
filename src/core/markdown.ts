// "Copy for Claude": notes in Markdown, to paste into an agent that does not have Markspot.
// Pure, tested in tests/unit/markdown.test.ts.
//
// Only the request is written by the person. The rest comes from the page: each value fits on
// one line, between backticks, so that a site cannot add its own lines to it. An answer from an
// agent fits on one line too.

import { describeAccessibility } from "./accessibility.ts";
import { t } from "./i18n.ts";
import { isQuestion, type Annotation, type Author, type Resolution, type Turn } from "./model.ts";
import { describePageEvent } from "./page-events.ts";
import { describeScreen } from "./screens.ts";
import { describeStyleOrigin } from "./style-origin.ts";

/** The styles that say something: neither empty, nor left at their neutral value. */
export function nonEmptyStyles(styles: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(styles).filter(([, v]) => v !== "" && v !== "none" && v !== "normal" && v !== "auto"),
  );
}

const flat = (text: string) => text.replaceAll("`", "'").replace(/\s+/g, " ").trim();
const code = (text: string) => `\`${flat(text)}\``;

/** What a note needs to be copied: its thread too, when it has one. */
export interface CopiedNote { annotation: Annotation; resolution?: Resolution | null; turns?: Turn[]; omittedTurns?: number; incompleteTurns?: true }

function renderMessage({ author, text }: { author: Author; text: string }): string {
  return author.kind === "user" ? `**${t("copy.followUp")}** ${text.trim()}` : `**${t("copy.answer", { name: flat(author.name) })}** ${flat(text)}`;
}

function renderNote({ annotation, resolution, turns = [], omittedTurns = 0, incompleteTurns }: CopiedNote): string {
  const { seq, author, page, comment, mark, viewport, events = [] } = annotation;
  const { selector, text, tag, attributes, styles, sourceHint, styleOrigins, screens, accessibility } = mark.anchor;
  const attributeList = Object.entries(attributes).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ");
  const styleList = Object.entries(nonEmptyStyles(styles)).map(([name, value]) => `${name}: ${value}`).join("; ");
  const lines = [`- ${t("copy.element")} ${code(selector)} (${code(`<${tag}>`)})${text ? `, ${t("copy.text")} ${code(text)}` : ""}`];
  if (mark.kind === "region") {
    const { x, y, width, height } = mark.rectInAnchor;
    const [left, top, w, h] = [x, y, width, height].map(Math.round);
    lines.push(`- ${t("copy.region")} ${w}×${h}, x ${left}, y ${top}`);
  }
  if (attributeList) lines.push(`- ${t("copy.attributes")} ${code(attributeList)}`);
  if (sourceHint) {
    const file = sourceHint.file ? `${sourceHint.file}${sourceHint.line ? `:${sourceHint.line}` : ""}` : null;
    const name = sourceHint.component ? code(sourceHint.component) : "";
    lines.push(`- ${t("copy.component")} ${[name, file ? (name ? `(${code(file)})` : code(file)) : ""].filter(Boolean).join(" ")}`);
  }
  if (styleList) lines.push(`- ${t("copy.styles")} ${code(styleList)}`);
  if (styleOrigins) lines.push(`- ${t("copy.styleOrigins")}`, ...styleOrigins.map((origin) => `  - ${code(describeStyleOrigin(origin))}`));
  if (accessibility) lines.push(`- ${t("copy.accessibility")}`, ...describeAccessibility(accessibility).map((line) => `  - ${code(line)}`));
  if (viewport) lines.push(`- ${t("copy.screen")} ${viewport.width}×${viewport.height}`);
  if (screens) lines.push(`- ${t("copy.screens")}`, ...screens.map((screen) => `  - ${code(describeScreen(screen))}`));
  for (const event of events) lines.push(`- ${t(event.kind === "console" ? "copy.console" : "copy.network")} ${code(describePageEvent(event, page.url))}`);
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
