// « Copier pour Claude » : des notes en Markdown, à coller dans un agent qui n'a pas Markspot.
// Pur, testé dans tests/unit/markdown.test.ts.
//
// Seule la demande est écrite par la personne. Le reste vient de la page : chaque valeur tient sur
// une ligne, entre accents graves, pour qu'un site ne puisse pas y ajouter ses propres lignes.

import { t } from "./i18n.ts";
import type { Annotation } from "./model.ts";

/** Les styles qui disent quelque chose : ni vides, ni laissés à leur valeur neutre. */
export function nonEmptyStyles(styles: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(styles).filter(([, v]) => v !== "" && v !== "none" && v !== "normal" && v !== "auto"),
  );
}

const flat = (text: string) => text.replaceAll("`", "'").replace(/\s+/g, " ").trim();
const code = (text: string) => `\`${flat(text)}\``;

function renderNote({ seq, author, page, comment, mark, viewport }: Annotation): string {
  const { selector, text, tag, attributes, styles, sourceHint } = mark.anchor;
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
  if (viewport) lines.push(`- ${t("copy.screen")} ${viewport.width}×${viewport.height}`);
  // Un agent a pu recopier un texte de la page : sa note est une suggestion, pas une demande.
  // Son texte tient sur une ligne : il ne peut pas imiter une autre note.
  const byAgent = author.kind === "agent";
  const label = byAgent ? t("copy.suggestion", { name: flat(author.name) }) : t("copy.request");
  return [`## ${t("overlay.note", { seq })} — ${flat(page.url)}`, "", `**${label}** ${byAgent ? flat(comment) : comment.trim()}`, "", ...lines].join("\n");
}

export function renderMarkdown(annotations: Annotation[]): string {
  return `${[t("copy.intro"), ...annotations.map(renderNote)].join("\n\n")}\n`;
}
