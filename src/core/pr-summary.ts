// "Copy the summary for a PR": the resolved notes in Markdown, to paste in the description of a pull request.
// Pure, tested in tests/unit/pr-summary.test.ts.
//
// A pull request can be public: local addresses, absolute paths and known secrets are taken out of every text.

import { lastUndo, undoState } from "./changes.ts";
import { byUrgency, groupNotes } from "./groups.ts";
import { t } from "./i18n.ts";
import { excerpt } from "./markdown.ts";
import { isQuestion, priorityOf, redactText, type Annotation, type Resolution, type Turn } from "./model.ts";
import { UNSAFE } from "./source-hint.ts";

interface SummedNote { annotation: Annotation; resolution: Resolution | null; turns?: Turn[] }

/** The notes that tell a change still in the code: resolved, neither a question nor a request to undo, and not undone since. */
export function notesToSum<T extends SummedNote>(notes: T[]): T[] {
  return notes.filter((note) => {
    if (!note.resolution || note.annotation.undoes || isQuestion(note)) return false;
    const undo = lastUndo(notes, note);
    return !undo || undoState(undo) !== "done";
  });
}

const HIDDEN = "…";
/** The punctuation of the sentence, after an address or a path. */
const AFTER = /[).,;:!?\]}»*_]*$/;
const hide = (piece: string, kept = "") => (kept || HIDDEN) + AFTER.exec(piece)![0];

const PRIVATE_IP = "(?:(?:127|10)(?:\\.\\d{1,3}){3}|0\\.0\\.0\\.0|192\\.168(?:\\.\\d{1,3}){2}|169\\.254(?:\\.\\d{1,3}){2}|172\\.(?:1[6-9]|2\\d|3[01])(?:\\.\\d{1,3}){2}|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])(?:\\.\\d{1,3}){2})";
const LOCAL_NAME = "(?:[\\p{L}\\p{N}_-]+\\.)*(?:localhost|[\\p{L}\\p{N}_-]+\\.(?:local|lan|internal|home\\.arpa))";
const REST = "[^\\s\"'`<>]*";
/** An address without http://. A name without a dot is one only with a port: z-index:1000 is not. */
const BARE_ADDRESS = new RegExp(
  `(?<![\\p{L}\\p{N}_.-])(?:(?:${LOCAL_NAME}|${PRIVATE_IP})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])(?::\\d+)?|\\[[\\da-f.]*:[\\da-f.]*:[\\da-f:.]*(?:%\\w+)?\\](?::\\d+)?|::1(?![\\p{L}\\p{N}:])|(?<![/@:])(?!z-index:)[a-z][a-z\\d-]{0,62}:(?:80|443|\\d{4,5})(?![\\p{L}\\p{N}_-]))(?:[/?#\\\\]${REST})?`,
  "giu",
);
const FULL_ADDRESS = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"'`<>]*/gi;
const WHOLLY_LOCAL = new RegExp(`^(?:${LOCAL_NAME}|${PRIVATE_IP}|\\[.*)$`, "iu");

/** Does this part of an address hold, once decoded, even several times, something to hide? Badly encoded, it cannot be told: yes. */
function hides(encoded: string, hidden: (text: string) => string): boolean {
  try {
    const decoded = decodeURIComponent(encoded);
    return decoded !== encoded && (hidden(decoded) !== decoded || hides(decoded, hidden));
  } catch {
    return true;
  }
}

function isPublic(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/\.$/, "");
  if (!host.includes(".") || WHOLLY_LOCAL.test(host)) return false;
  // A local address encoded in this one, or a path in its parameters: ?next=http%3A%2F%2Flocalhost%3A3000
  return !hides(url.pathname, hideAddresses) && !hides(url.search + url.hash, (text) => hidePaths(hideAddresses(text)));
}

/** Where an absolute path starts: /a, ~/, C:\, \\server. After a letter, "./", "@/" or "(group)/", it is the rest of a relative one. */
const START = "(?:(?<![\\p{L}\\p{N}/@#)}\\]]|[\\p{L}\\p{N}]_|(?:^|[^\\p{L}\\p{N}])\\.{1,2}|\\/\\*{1,2})(?:\\/+(?=[^\\s/])|~(?:[a-z_][\\w.-]*)?[\\\\/])|(?<![\\p{L}\\p{N}])[a-z]:[\\\\/](?!\\/)|(?<!\\\\)\\\\\\\\(?=[^\\s\\\\]))";
/** Between quotes, a path can hold spaces. */
const QUOTED_PATH = new RegExp(`(["'\`])(${START}(?:(?!\\1).)*)\\1`, "giu");
const PATH = new RegExp(`${START}${REST}`, "giu");

function hidePath(path: string): string {
  const bare = path.replace(AFTER, "");
  // One name after the slash is an address of the site (/pricing); "//cdn.example.com/a" is a public address.
  if (/^\/[^/\\]*$/.test(bare) || (/^\/\/[^/]+\.[^/]+\//.test(bare) && isPublic(`https:${bare}`))) return path;
  const parts = bare.split(/[\\/]+/);
  const last = parts.at(-1)!;
  // The name of a home folder can have a dot too: /home/jane.doe
  const isHome = parts.length <= 3 && /^(?:home|users)$/i.test(parts.at(-2) ?? "");
  return hide(path, !isHome && /^[^:]+\.[a-z][a-z\d]{0,9}(?::\d+){0,2}$/i.test(last) ? last : "");
}

const hideAddresses = (text: string): string =>
  text
    .replace(FULL_ADDRESS, (address) => (isPublic(address.replace(AFTER, "")) ? address : hide(address)))
    .replace(BARE_ADDRESS, (address) => hide(address));

const hidePaths = (text: string): string =>
  text
    .replace(QUOTED_PATH, (_all, quote: string, path: string) => quote + hidePath(path) + quote)
    .replace(PATH, hidePath);

/** A text on one line, without local addresses, absolute paths nor known secrets. */
const clean = (text: string): string =>
  hidePaths(hideAddresses(redactText(text.replace(UNSAFE, (char) => (/\s/.test(char) ? char : ""))))).replace(/\s+/g, " ").trim();

/** No tag, nor a comment that would hide the rest. Between backticks, "<" is already plain text. */
const plain = (line: string) => line.replace(/(`+)(?!`).*?(?<!`)\1(?!`)|</g, (piece) => (piece === "<" ? "&lt;" : piece));

function line({ annotation, resolution }: SummedNote): string {
  const priority = priorityOf(annotation);
  const comment = excerpt(clean(annotation.comment));
  // Resolved by hand: the text only says so.
  const text =
    resolution!.author.kind === "agent"
      ? t("summary.line", { comment: comment.replace(/[\s.,;:]+$/, ""), reply: clean(resolution!.reply) })
      : comment;
  return plain(`- ${priority === "normal" ? "" : `[${priority}] `}${text}`);
}

export function renderPrSummary(notes: SummedNote[]): string {
  const summed = notesToSum(notes);
  /** By title: two components with the same name share one. */
  const sections = new Map<string, SummedNote[]>();
  for (const { name, notes: group } of groupNotes(summed, "component")) {
    const title = name === null ? t("menu.others") : clean(name);
    sections.set(title, [...(sections.get(title) ?? []), ...group]);
  }
  const files = new Set(summed.flatMap(({ resolution }) => (resolution!.changes ?? []).map(({ path }) => plain(clean(path)))));
  return `${[
    `## ${t("summary.title", { count: summed.length })}`,
    ...[...sections].map(([title, group]) => [`### ${title}`, ...group.sort(byUrgency).map(line)].join("\n")),
    ...(files.size > 0 ? [t("summary.files", { files: [...files].join(", ") })] : []),
  ].join("\n\n")}\n`;
}
