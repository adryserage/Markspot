// What the documents and the video promise about the review of a site by an AI ("Review", « Audit »).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { videoSeconds } from "../../scripts/video/render.ts";
import { REVIEW_SCRIPTS, SCRIPTS } from "../../scripts/video/storyboard.ts";
import { en, fr } from "../../src/core/i18n.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "..", path), "utf8");
const LANGS = ["en", "fr"] as const;
const file = (name: string, lang: (typeof LANGS)[number]) => read(`${name}${lang === "fr" ? ".fr" : ""}.md`);

/** Read each note before it is sent, above all on a site that is not yours. */
const WARNING = {
  en: /Read each note before you (?:send it|confirm the numbers to send), above all on a site that is not yours/,
  fr: /Lis chaque note avant de (?:l'envoyer|confirmer les numéros à envoyer), surtout sur un site qui n'est pas le tien/,
};
/** The part of a Markdown document under a heading, up to the next one of the same level or above. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `no heading "${heading}"`);
  const body = text.slice(start + heading.length + 2);
  const end = body.search(new RegExp(`^#{1,${heading.indexOf(" ")}} `, "m"));
  return end < 0 ? body : body.slice(0, end);
}

test("the README starts with a short table of what sets Markspot apart, the review first", () => {
  for (const [lang, title, rows] of [
    ["en", "## Why Markspot", [/review/i, /two computers.*sign/i, /draw/i, /port/i]],
    ["fr", "## Pourquoi Markspot", [/audit/i, /deux ordinateurs.*sign/i, /dessin/i, /port/i]],
  ] as const) {
    const text = file("README", lang);
    assert.equal(/^## .+$/m.exec(text)?.[0], title, "the first section");
    const table = section(text, title).split("\n").filter((line) => line.startsWith("|")).slice(2);
    assert.equal(table.length, rows.length);
    for (const [i, row] of rows.entries()) assert.match(table[i]!, row);
  }
});

test("each place that describes the review keeps the warning, in English and in French", () => {
  for (const [name, headings] of [
    ["README", { en: ["## Why Markspot", "### Review: let Claude review a site"], fr: ["## Pourquoi Markspot", "### Audit : laisser Claude auditer un site"] }],
    ["docs/features", { en: ["### Review: letting Claude send notes", "## Review a site with Claude"], fr: ["### Audit : laisser Claude envoyer des notes", "## Faire auditer un site par Claude"] }],
    ["docs/sending-notes", { en: ["## Review a site with Claude"], fr: ["## Faire auditer un site par Claude"] }],
  ] as const) {
    for (const lang of LANGS) for (const heading of headings[lang]) assert.match(section(file(name, lang), heading), WARNING[lang], `${name} ${lang}, ${heading}`);
  }
  for (const [lang, start] of [["en", "- Review: "], ["fr", "- Audit : "]] as const) {
    const entries = file("CHANGELOG", lang).split("\n").filter((line) => line.startsWith(start));
    assert.ok(entries.length > 0, `CHANGELOG ${lang} announces the review`);
    for (const entry of entries) assert.match(entry, WARNING[lang], `CHANGELOG ${lang}`);
  }
  for (const lang of LANGS) {
    const line = file("docs/privacy-and-security", lang).split("\n").find((l) => l.includes({ en, fr }[lang]["options.desktopSend"]));
    assert.match(line ?? "", WARNING[lang], `docs/privacy-and-security ${lang}`);
  }
  assert.match(en["options.desktopSendHelp"], WARNING.en);
  assert.match(fr["options.desktopSendHelp"], WARNING.fr);
});

test("the four store descriptions have the review block, with the warning and the option off by default", () => {
  for (const name of LANGS) {
    const blocks = [...file("CHROMEWEBSTORE", name).matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
    for (const [lang, title, off] of [
      ["en", "LET CLAUDE REVIEW THE SITE FOR YOU", /"Review"[^\n]*off by default/],
      ["fr", "LAISSE CLAUDE AUDITER LE SITE POUR TOI", /« Audit »[^\n]*décochée par défaut/],
    ] as const) {
      const found = blocks.filter((block) => block.includes(`\n${title}\n`));
      assert.equal(found.length, 1, `${title} in the ${name} listing`);
      const block = found[0]!.split(`\n${title}\n`)[1]!.split("\n\n")[0]!;
      assert.match(block, WARNING[lang]);
      assert.match(block, off);
      assert.match(block, /Claude Desktop/);
      assert.match(block, /Claude Code/);
    }
  }
});

test("the promise to cover screenshots is kept to those of the extension, not those of a review", () => {
  const LIMIT = {
    en: /screenshots? (?:that )?(?:Claude Desktop or Claude Code adds|added by Claude Desktop or Claude Code)[^\n]* not covered/i,
    fr: /captures (?:que Claude Desktop ou Claude Code joint|jointes par Claude Desktop ou Claude Code)[^\n]* ne sont pas couvertes/i,
  };
  for (const lang of LANGS) {
    const listing = file("CHROMEWEBSTORE", lang);
    for (const [text, title, extension] of [
      ["en", "WHAT CLAUDE RECEIVES", /- With a note made in the extension, two screenshots:/],
      ["fr", "CE QUE CLAUDE REÇOIT", /- Avec une note faite dans l'extension, deux captures :/],
    ] as const) {
      const block = listing.split(`\n${title}\n`)[1]!.split("\n\n")[0]!;
      assert.match(block, extension, `${title} in the ${lang} listing`);
      assert.match(block, LIMIT[text], `${title} in the ${lang} listing`);
    }
    assert.match(section(file("README", lang), { en: "### Sensitive parts are covered", fr: "### Les parties sensibles sont couvertes" }[lang]), LIMIT[lang]);
    for (const name of ["PRIVACY", "docs/privacy-and-security"]) assert.match(file(name, lang), LIMIT[lang], `${name} ${lang}`);
  }
});

test("the feature guide gives three prompts to copy: accessibility, mobile, texts", () => {
  for (const [lang, heading, topics] of [
    ["en", "### Prompts to copy", [/accessibility/i, /390 px/, /texts/i]],
    ["fr", "### Consignes à copier", [/accessibilité/i, /390 px/, /textes/i]],
  ] as const) {
    const text = section(file("docs/features", lang), heading);
    const prompts = [...text.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
    assert.equal(prompts.length, 3);
    for (const [i, topic] of topics.entries()) assert.match(prompts[i]!, topic);
    assert.match(text, WARNING[lang]);
  }
});

test("the public name is Review in English and Audit in French", () => {
  assert.equal(en["options.desktopTitle"], "Review");
  assert.equal(fr["options.desktopTitle"], "Audit");
  for (const lang of LANGS) {
    const label = { en, fr }[lang]["options.desktopSend"];
    for (const name of ["README", "docs/features", "docs/sending-notes", "docs/installation", "docs/other-computers", "docs/privacy-and-security", "CHROMEWEBSTORE"]) {
      assert.ok(file(name, lang).includes(label), `${name} ${lang} names the option as the page does`);
    }
  }
});

test("the review video lasts 30 to 45 seconds and carries the warning, in both languages", () => {
  for (const lang of LANGS) {
    const { scenes, notes } = REVIEW_SCRIPTS[lang];
    // Each scene lasts one crossfade longer than its seconds, and the crossfade takes it back.
    const seconds = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
    assert.ok(seconds >= 30 && seconds <= 45, `${lang}: ${seconds} s`);
    assert.equal(notes.length, 3);
    const captions = scenes.map((scene) => scene.caption ?? "").join("\n");
    assert.match(captions, { en: /Read each note before sending.*site/, fr: /Lis chaque note avant l'envoi.*site/ }[lang]);
    assert.ok(SCRIPTS[lang].scenes.every((scene) => scene.kind === "card" || !["found", "fixed"].includes(scene.take)), "the first video does not change");
  }
});

// store/ is not in git: the files are there once `node scripts/video/make.ts <lang> --review` has run.
for (const lang of LANGS) {
  const path = join(import.meta.dirname, "..", "..", "store", "video", `markspot-review-${lang}.mp4`);
  test(`the review video file lasts 30 to 45 seconds (${lang})`, { skip: !existsSync(path) && "not made on this computer" }, () => {
    const seconds = videoSeconds(path);
    assert.ok(seconds >= 30 && seconds <= 45, `${lang}: ${seconds} s`);
  });
}
