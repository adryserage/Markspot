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

/**
 * The storage key of a choice kept for a site, as sameSite sees it: an origin or, for a page without one (file:),
 * the page itself, by a fingerprint: its path can hold the user name.
 */
export async function siteKey(name: string, url: string): Promise<string> {
  const { origin, protocol, host, pathname } = new URL(url);
  if (origin !== "null") return `${name}:${origin}`;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${protocol}//${host}${pathname}`));
  return `${name}:${protocol}${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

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

/** A folder name in a free text: it stops where a quote or a tag would close. 255: the longest name of a file system. */
const NAME = String.raw`[^\\/:"\x60<>|\r\n]{1,255}`;
/** The same in a path alone: the whole segment, whatever it holds. */
const SEGMENT = String.raw`[^\\/\r\n]+`;
/**
 * The same folder in what an agent wrote, without what tells it from a folder of the site: at the start of a full path,
 * also stuck to an option (-I/home/…), after a colon (host:/home/…), in an editor link (vscode://file/home/…)
 * or right after a folder already replaced.
 */
const TEXT_START = String.raw`(?:(?<![\p{L}\p{N}_~%/:]|(?<![\p{L}\p{N}])\.{1,2})/+|(?<=(?<![\p{L}\p{N}])-[A-Za-z]{1,10}|://file|~/)/+|(?<=:)(?:/|/{3,}))(?:(?:var|usr|export|[a-z])/+)?(?:home|Users)/+`;
/** A word of a name, without the comma or the full stop that ends it. Initials keep their full stop (J. Doe, J.R. Doe). */
const WORD = String.raw`(?:(?:\p{L}\.)+(?= )|[^\s\\/:"\x60<>|.,;!?)]+(?:\.+[^\s\\/:"\x60<>|.,;!?)]+)*)`;
/**
 * The rest of a name with spaces and nothing after it (/home/jane doe): up to the quote that ends the path, else the
 * words up to a comma, a full stop, the end of the line or the next path. Nothing tells them from the sentence.
 */
const NAME_REST = String.raw`(?:(?<=(?<quote>["'\x60])[^\s"'\x60]{1,400}) [^\\/:"\x60<>|\r\n]*?(?=\k<quote>)|(?: +(?![A-Za-z]:[\\/]|\w+://|[^\s:;,|<]*[\\/])${WORD})+)?`;
/** The user name in a free text. A name can hold spaces, but does not go on up to the next path of the sentence. */
const user = (rest: string): string => String.raw`(?:${NAME}(?<!\s)(?!${TEXT_START})[\\/]+|${NAME.replace("\\r\\n", "\\s")}(?<![.,;!?)])${rest})`;
const USER = user("");
/**
 * A personal folder, which holds the user name, in a full path: behind file:, a Windows drive or share, Vite's /@fs
 * or WSL. Whatever the case: Windows ignores it.
 */
const home = (name: string): RegExp =>
  new RegExp(
    `(?:${[
      String.raw`file:(?://[^/\s]*(?:/[^/\s:]+(?=/+home/))?)?(?:/*[a-z]:)?`,
      String.raw`(?:[\w-]{1,30}://[^/\s]*)?/@fs(?:/+[a-z]:)?`,
      String.raw`(?<![a-z\d])[a-z]:`,
      String.raw`(?<![\w.%-])/(?:mnt|cygdrive)/[a-z]`,
      String.raw`\\\\[^\\/\s]+(?:\\[^\\/\s]+)??`,
      String.raw`(?<![\w:/])//wsl[^/\s]*/[^/\s]+`,
    ].join("|")})${String.raw`[\\/]+(?:home|users)[\\/]+`}${name}`,
    "giu",
  );
const HOME = home(USER);
/** The same for what an agent wrote: there the rest of the name leaves with it. */
const HOME_NAMED = home(user(NAME_REST));
const HOME_TEXT = new RegExp(TEXT_START + user(NAME_REST), "gu");
const HOME_PATH = home(`${SEGMENT}[\\\\/]*`);
/** The same at the start of a path, without what tells it from a folder of the site: only for a file. */
const HOME_START = new RegExp(`^/+(?:(?:var|usr|export|[a-z])/)?(?:home|Users)/+${SEGMENT}/*`);

/** The backslash a shell puts before a space, a quote or a bracket of the user name (/Users/jane\ doe): it would end the name too soon. Not in a selector, which has its own. */
const ESCAPED = /(?<=[\\/](?:home|users)[\\/]+(?:[^\\/\r\n]|\\[ '()&]){1,255})\\(?=[ '()&])/gi;

/** A value written by the page or by an agent, on one line, without its secrets nor the user name. */
const clean = (text: string): string => flat(maskSecrets(text).replace(UNSAFE, " ").replace(HOME, "~/"));
const LINE = /[\r\n\u2028\u2029]/;
/** The same for what an agent wrote, line by line: a name does not go on to the next line. Any space counts as one. */
const cleanText = (text: string): string => flat(maskSecrets(text).split(LINE).map((line) => line.replace(UNSAFE, " ").replace(/\s+/g, " ").replace(ESCAPED, "").replace(HOME_NAMED, "~/").replace(HOME_TEXT, "~/")).join("\n"));
const cleanPath = (path: string): string => clean(path.replace(HOME_START, "~/").replace(HOME_PATH, "~/"));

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

  const masked = maskSecrets(comment).trim();
  const raw = own ? masked : cleanText(masked);
  const firstLine = (own ? flat : cleanText)(masked.split(LINE)[0]!);
  // The whole comment is in the body: a shorter title loses nothing.
  const title = clip(own ? firstLine : firstLine.replaceAll("@", "@\u200b"), MAX.title);
  // An open <pre> or <!-- would let what the page wrote, further down, out of its backticks.
  const text = own ? raw.replaceAll("<", "&lt;") : raw;
  const from = own ? "" : `${t("overlay.author", { name: code(short(cleanText(author.name), MAX.author)) })}\n\n`;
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
