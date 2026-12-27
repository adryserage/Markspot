// "Create a GitHub issue": the address of a new ticket, already filled in, on GitHub or Linear. The person
// reads the ticket there and submits it. Pure, tested in tests/unit/issue.test.ts.
//
// The ticket can be public. What the page or an agent wrote stays between backticks, where neither a mention,
// a link nor an image works. Page errors, attributes, texts of the page and the thread are left out.

import { t } from "./i18n.ts";
import { code, componentLine, elementLine, flat, originLines, stylesLine } from "./markdown.ts";
import type { Annotation } from "./model.ts";
import { maskSecrets } from "./secrets.ts";
import { UNSAFE } from "./source-hint.ts";

/** Where the tickets of a site go. */
export type Tracker = { kind: "github"; repo: string } | { kind: "linear"; team: string };

const REPO = "([A-Za-z\\d][\\w-]{0,38}/[\\w.-]{1,100})";
const GITHUB = new RegExp(`^(?:${REPO}|https://github\\.com/${REPO}(?:[/?#]\\S*)?)$`);
const LINEAR = /^https:\/\/linear\.app\/(?:[\w-]+\/)?team\/([A-Za-z\d]{1,20})(?:[/?#]\S*)?$/;

/** owner/repo, an address of a GitHub repository, or an address of a Linear team. null for anything else. */
export function parseTracker(raw: unknown): Tracker | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const team = LINEAR.exec(text)?.[1];
  if (team) return { kind: "linear", team };
  const found = GITHUB.exec(text);
  const repo = (found?.[1] ?? found?.[2])?.replace(/\.git$/, "");
  return repo && !/\/\.{0,2}$/.test(repo) ? { kind: "github", repo } : null;
}

/** The text that parseTracker reads back: what the person sees in the field, and what is kept. */
export const trackerText = (tracker: Tracker): string =>
  tracker.kind === "github" ? tracker.repo : `https://linear.app/team/${tracker.team}`;

/** The whole address, encoded. Measured on GitHub: 6000 characters of body pass, 7000 fail. Linear gives no limit. */
export const MAX_URL = 6000;
/** Encoded lengths: together with the labels, they leave room for a comment. */
const MAX = { title: 300, author: 300, page: 1500, selector: 800, component: 300, file: 600 };

const encodedLength = (text: string): number => new URLSearchParams({ "": text }).toString().length - 1;

/** Cut to this encoded length, never inside a character or a "&lt;". */
function clip(text: string, max: number): string {
  if (encodedLength(text) <= max) return text;
  let kept = "";
  let left = max - encodedLength("…");
  for (const unit of text.match(/&lt;|[^]/gu)!) {
    if ((left -= encodedLength(unit)) < 0) break;
    kept += unit;
  }
  return `${kept.trimEnd()}…`;
}

/** A value written by the page or by an agent, without its secrets, on one line. */
const clean = (text: string): string => flat(maskSecrets(text).replace(UNSAFE, " "));

/** The personal folder at the start of a path, which holds the user name: also behind file://, Vite's /@fs, and WSL. */
const HOME = /^(?:(?:[\w-]+:\/\/[^/]*)?\/@fs|[\w-]+:\/\/|\/mnt\/[a-z]|[\\/]{2}wsl[^\\/]*[\\/]+[^\\/]+)?(?:\/?[A-Za-z]:[\\/]+[Uu]sers|[\\/]+(?:home|Users))[\\/]+[^\\/]+[\\/]+/;
const cleanPath = (path: string): string => clean(path.replace(HOME, "~/"));

/** image: the close-up is in the clipboard, and the ticket says to paste it. */
export function issueUrl(tracker: Tracker, { author, page, comment, mark }: Annotation, { image }: { image: boolean }): string {
  const { selector, styles, sourceHint, styleOrigins = [] } = mark.anchor;
  const own = author.kind === "user";
  let shortened = false;
  const short = (text: string, max: number): string => {
    const kept = clip(text, max);
    shortened ||= kept !== text;
    return kept;
  };

  const raw = own ? maskSecrets(comment).trim() : clean(comment);
  const firstLine = flat(raw.split("\n")[0]!);
  // The whole comment is in the body: a shorter title loses nothing.
  const title = clip(own ? firstLine : firstLine.replaceAll("@", "@\u200b"), MAX.title);
  // An open <pre> or <!-- would let what the page wrote, further down, out of its backticks.
  const text = own ? raw.replaceAll("<", "&lt;") : raw;
  const from = own ? "" : `${t("overlay.author", { name: code(short(clean(author.name), MAX.author)) })}\n\n`;
  const facts = [
    `- ${t("issue.page")} ${code(short(cleanPath(page.url), MAX.page))}`,
    elementLine(short(clean(selector), MAX.selector)),
    ...(sourceHint
      ? [componentLine({
          component: sourceHint.component && short(clean(sourceHint.component), MAX.component),
          file: sourceHint.file && short(cleanPath(sourceHint.file), MAX.file),
          line: sourceHint.line,
        })]
      : []),
  ];
  const styleFacts = stylesLine(Object.fromEntries(Object.entries(styles).map(([name, value]) => [clean(name), clean(value)])));
  const originFacts = originLines(
    styleOrigins.map((origin) => ({
      ...origin,
      name: clean(origin.name),
      value: clean(origin.value),
      selector: clean(origin.selector),
      file: origin.file && cleanPath(origin.file),
      chain: origin.chain.map(clean),
    })),
  );

  const address = (said: string, more: string[]): string => {
    const body = [
      `${from}${own ? said : code(said)}`,
      [...facts, ...more].join("\n"),
      ...(image ? [t("issue.paste")] : []),
      ...(shortened ? [t("issue.shortened")] : []),
    ].join("\n\n");
    return tracker.kind === "github"
      ? `https://github.com/${tracker.repo}/issues/new?${new URLSearchParams({ title, body })}`
      : `https://linear.app/team/${tracker.team}/new?${new URLSearchParams({ title, description: body })}`;
  };
  // What matters least goes first: where the styles are written, the styles, then the end of the comment.
  for (const more of [[...styleFacts, ...originFacts], styleFacts, []]) {
    shortened ||= more.length < styleFacts.length + originFacts.length;
    const url = address(text, more);
    if (url.length <= MAX_URL) return url;
  }
  shortened = true;
  return address(clip(text, MAX_URL - address("", []).length), []);
}
