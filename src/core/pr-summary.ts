// "Copy the summary for a PR": the resolved notes in Markdown, to paste in the description of a pull request.
// Pure, tested in tests/unit/pr-summary.test.ts.
//
// A pull request can be public: local addresses, absolute paths and known secrets are taken out of every text.

import { isUndone } from "./changes.ts";
import { byUrgency, groupNotes } from "./groups.ts";
import { t } from "./i18n.ts";
import { excerpt } from "./markdown.ts";
import { isQuestion, priorityOf, redactText, type Annotation, type Resolution, type Turn } from "./model.ts";
import { ENV_NAME, MASK } from "./secrets.ts";
import { UNSAFE } from "./source-hint.ts";

interface SummedNote { annotation: Annotation; resolution: Resolution | null; turns?: Turn[] }

/** The notes that tell a change still in the code: resolved, neither a question nor a request to undo, and not undone since. */
export function notesToSum<T extends SummedNote>(notes: T[]): T[] {
  return notes.filter((note) => note.resolution && !note.annotation.undoes && !isQuestion(note) && !isUndone(notes, note));
}

const HIDDEN = "…";
/** The punctuation of the sentence, after an address or a path. */
const AFTER = /(?<![).,;:!?\]}»*_])[).,;:!?\]}»*_]*$/;
const hide = (piece: string, kept = "") => (kept || HIDDEN) + AFTER.exec(piece)![0];

/** What is announced as a secret, in English or in French, whatever the shape of the value. */
const SECRET_NAME =
  "(?:token|jeton|secret|passw(?:or)?d|pwd|mdp|mot de passe|passphrase|passcode|(?<=[_-])pass|pass(?=[\"'`]?\\s*=)|jwt|csrf|(?<![a-z])otp|credential|authorization|session[-_]?id|(?:api|private|access)[-_ ]?key|cl[eé] (?:d['’])?(?:api|priv[eé]e|secr[eè]te))";
/** The whole value: up to the quote that ends it, or that ends the pair ("password=a b"), or the line when none does; without a quote, up to a space. */
const SECRET_VALUE = [
  // Already hidden by AUTHORIZATION.
  `(?!\\s*${MASK.replace(/[[\]]/g, "\\$&")})(?:(?:bearer|basic|digest|negotiate|token|apikey)\\s+)?(?:`,
  "(?<quote>\\\\{0,8}[\"'`]{1,3})[^]{0,4000}?(?<!\\\\)\\k<quote>(?![\\p{L}\\p{N}])|«[^»]*»|“[^”]*”|‘[^’]*’|",
  "(?:(?!\\k<around>)[^\\n])+(?=\\k<around>)|",
  "\\\\{0,8}[\"'`«“‘][^\\n]*|",
  "\\S+?(?=[`*)\\]}»”\"'.,;:>]{0,8}(?:\\s|$)))",
].join("");
const NAMED_SECRET = new RegExp(
  `(?:(?<=(?<around>["'\`])[\\w-]{0,50})|)(?<name>(?:${SECRET_NAME}[\\w-]{0,100}[\\\\"'\`*]{0,10}\\s*[:=]=?=?>?\\*{0,2}\\s*|(?<=(?<![\\w-])--[\\w-]{0,50})${SECRET_NAME}\\s+(?!-)|\\bbearer(?:\\s+|\\s*[:=]\\s*)(?!(?:tokens?|jetons?)(?:[\\s.,;:!?)]|$))))${SECRET_VALUE}`,
  "giu",
);
/** A space of the line. */
const GAP = "[^\\S\\n]";
/** A parameter of a header: username="jane doe", Signature=abc, response = "a b". A quote that never closes: up to the end of the line. */
const PARAMETER = `[\\w.-]+${GAP}*=${GAP}*(?:"[^"\\n]*"|'[^'\\n]*'|["'][^\\n]*|[^\\s,;]*)`;
/** The scheme of an Authorization header: any first word, unless a "=", a comma or something that closes ends the value there. */
const SCHEME = "[^\\s=,;]*[^\\s=,;\"'`»”’)\\]}*]";
/**
 * The Authorization header is hidden whole, whatever its scheme (Bot, Digest, AWS4-HMAC-SHA256, My.Scheme) and its parameters.
 * When what follows on the line still looks like a value (a "=", a quote, two apostrophes), the rest of the line goes too. Between quotes, NAMED_SECRET reads it.
 */
const AUTHORIZATION = new RegExp(
  `(?<name>authorization[\\\\"'\`*]{0,10}\\s*[:=]\\*{0,2}\\s*)(?![\\\\"'\`«“‘])(?:${SCHEME}${GAP}+)?(?:${PARAMETER}|"[^"\\n]*"|'[^'\\n]*'|\`[^\`\\n]*\`|«[^»\\n]*»|“[^”\\n]*”|‘[^’\\n]*’|["'\`«“‘][^\\n]*|\\S+?(?=[\`*)\\]}»”"'.,;:>]{0,8}(?:\\s|$)))(?:(?:${GAP}*[,;]${GAP}*|${GAP}+)${PARAMETER})*(?:[^\\n=]*=[^\\n]*|(?=[^\\n]*["\`«“‘]|[^\\n']*'[^\\n']*')[^\\n]*)?`,
  "giu",
);
/** The end of a word: before the punctuation that follows it, or a quote that closes. */
const WORD_END = "(?=[`*)\\]}»”\"'.,;:>]{0,8}(?:[\\s;]|$))";
/** Cookie: a=b; c=d, whole. Without a pair, or with an attribute such as SameSite=Lax, it is a sentence about cookies. */
const COOKIE_PAIR = `[^\\s=;,"'\`]{1,100}=(?:[^\\s;]+(?=;)|[^\\s;]+?${WORD_END})`;
const COOKIE = new RegExp(
  `(?<name>cookie[\\\\"'\`*]{0,10}\\s*[:=]\\*{0,2}\\s*)(?!["'\`]?(?:samesite|secure|httponly|path|domain|expires|max-age)=)(?:(?<quote>\\\\{0,8}["'\`])[^\\s=;,"'\`]{1,100}=[^\\n]{0,4000}?\\k<quote>|["'\`]?${COOKIE_PAIR}(?:;\\s*${COOKIE_PAIR})*)`,
  "giu",
);
/** curl -u name:password. For another command, -u can be a user and a group (docker run -u 1000:1000). */
const CURL_USER = new RegExp(
  `(?<=\\bcurl\\s(?:[^\\n]|\\\\\\n){0,300})(?<name>(?<!\\S)(?:-[a-z]{0,9}u\\s*|--(?:proxy-)?user(?:\\s+|=)))(?:"[^"\\n:]*:[^"\\n]*"|'[^'\\n:]*:[^'\\n]*'|[^\\s:"'\`]{1,200}:\\S*?${WORD_END})`,
  "giu",
);
/** "The password is `…`". Neither a word of the code, nor a design token ("the token is `--space-4`"). */
const TOLD_SECRET =
  /(?<name>(?:passw(?:or)?d|pwd|mdp|mot de passe|passphrase|passcode|secret|(?:api|private|access|secret)[-_ ]?key|cl[eé] (?:d['’])?(?:api|priv[eé]e|secr[eè]te)|(?:api|access|auth|bearer|refresh|session)[-_ ]token)\s+(?:is|was|est)(?:\s+(?:now|maintenant))?\s*:?\s*)(?<quote>`{1,3})(?!(?:null|undefined|true|false|required|optional|invalid|empty|hidden|requis|vide|invalide)`|--|var\(|<)[^`\n]+\k<quote>/giu;
/** STRIPE_KEY=…, in capitals only. */
const ENV_SECRET = new RegExp(`(?<name>(?<!\\w)${ENV_NAME}["'\`]?${GAP}*[:=]${GAP}*)(?!${MASK.replace(/[[\]]/g, "\\$&")})(?:"[^"\\n]*"|'[^'\\n]*'|\`[^\`\\n]*\`|\\S+?${WORD_END})`, "gu");
const hideNamedSecrets = (text: string): string => [COOKIE, CURL_USER, TOLD_SECRET, ENV_SECRET, AUTHORIZATION, NAMED_SECRET].reduce((hidden, secret) => hidden.replace(secret, `$<name>${MASK}`), text);

const PRIVATE_IP = "(?:(?:127|10)(?:\\.\\d{1,3}){3}|0\\.0\\.0\\.0|192\\.168(?:\\.\\d{1,3}){2}|169\\.254(?:\\.\\d{1,3}){2}|172\\.(?:1[6-9]|2\\d|3[01])(?:\\.\\d{1,3}){2}|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])(?:\\.\\d{1,3}){2})";
const LOCAL_NAME = "(?:[\\p{L}\\p{N}_-]+\\.)*(?:localhost|[\\p{L}\\p{N}_-]+\\.(?:local|lan|internal|home\\.arpa))";
/** Endings that are also words of the code (nav.home): an address only after http://, or with a port or a path. */
const LOCAL_ENDING = "(?:[\\p{L}\\p{N}_-]+\\.)+(?:corp|home|intranet|localdomain|private|test)";
/** Objects of the code, not machines, unless a port or a path follows: config.local, this.state.internal. */
const CODE_NAME =
  "(?<!@)(?:[\\p{L}\\p{N}_-]+\\.){0,3}(?:self|this|config|settings|options|props|state|context|ctx|env|module|process|window)\\.(?:[\\p{L}\\p{N}_-]+\\.){0,3}(?:local|internal)(?![\\p{L}\\p{N}_/\\\\-]|:\\d)";
const REST = "[^\\s\"'`<>]*";
/** Followed by a number, these are not machines: opacity:1, aspect-ratio:16/9, ligne:12. */
const NOT_A_HOST = "(?:z-index|opacity|order|flex(?:-grow|-shrink)?|font-weight|line-height|aspect-ratio|grid-(?:row|column|area)(?:-start|-end)?|column-count|columns|scale|zoom|tab-size|orphans|widows|animation-iteration-count|lines?|lignes?|col|notes?|pages?|https?)";
/** An address without http://. A name without a dot is one only with a port. */
const BARE_ADDRESS = new RegExp(
  `(?<![\\p{L}\\p{N}_.-])(?:[\\w.+-]{1,64}@)?(?:(?:(?!${CODE_NAME})${LOCAL_NAME}|${PRIVATE_IP})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])(?::\\d+)?|${LOCAL_ENDING}(?::\\d+|(?=/))|\\[[\\da-f.]*:[\\da-f.]*:[\\da-f:.]*(?:%\\w+)?\\](?::\\d+)?|(?:f[cd][\\da-f]{2}|fe[89ab][\\da-f]):[\\da-f:]*:[\\da-f:.]*(?:%\\w+)?|::(?:1|ffff:[\\da-f.:]+)(?![\\p{L}\\p{N}:])|(?<![/:])(?!${NOT_A_HOST}:)[a-z][a-z\\d_-]{0,62}:\\d{1,5}(?![\\p{L}\\p{N}_-]|[.,]\\d)|(?<=@)[a-z][a-z\\d_-]{0,62}:(?=[~/\\\\]))(?:[/?#\\\\]${REST})?`,
  "giu",
);
/** ssh root@vps4: elsewhere, a name without a dot after "@" is a version (react@next). */
const SSH_HOST = /(?<=(?<![\w-])(?:ssh|sftp|mosh|ssh-copy-id)(?: +-[\w-]{1,30}(?:[ =][^\s@-][^\s@]{0,200})?){0,8} +)[\w.+-]{1,64}@[a-z\d][\w-]{0,62}(?![\p{L}\p{N}_-]|[.:@]\w)/giu;
/** 127.1:3000, 0x7f000001:80, 10.1/admin: the browser reads a shortened address too. 10.5:1 is a contrast, 127.1 px a length; after a port, "/", "?x" or "#x" makes an address of it (127.2:9/). */
const NUMBER = "(?:0x[\\da-f]+|\\d+)";
const SHORT_IP = new RegExp(
  `(?<![\\p{L}\\p{N}_.,-])(?:(${NUMBER}(?:\\.${NUMBER}){1,3}|0x[\\da-f]{8}|\\d{8,11})(?::\\d{2,5}(?![\\p{L}\\p{N}_.,-]*\\d)|:\\d(?=/|[?#]\\S)|(?=[/?#][a-z_~]))|(0):(?:80|443|\\d{4,5})(?!\\d)|(127(?:\\.0{1,3}){0,2}\\.0{0,2}1)(?![\\p{L}\\p{N}_]|[.,]\\d|:\\d(?!\\d)|\\s?(?:px|r?em|%|m?s|v[hw])(?![\\p{L}])))(?:[/?#]${REST})?`,
  "giu",
);
const FULL_ADDRESS = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"'`<>]*/gi;
/** A file, on this computer or on another one, is never public, relative or not (file:report.html). Between quotes, its address can hold spaces. */
const FILE_ADDRESS = /(?<![\p{L}\p{N}_/])(?:(?<=(["'`]))file:(?!\s|\1)(?:(?!\1).)*(?=\1)|file:[^\s"'`<>]+)/giu;
const WHOLLY_LOCAL = new RegExp(`^(?:${LOCAL_NAME}|${LOCAL_ENDING}|${PRIVATE_IP}|\\[.*)$`, "iu");

function isShortLocal(host: string): boolean {
  try {
    return WHOLLY_LOCAL.test(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

/** Does this part of an address hold, as it is or once decoded, even several times, something to hide? Badly encoded, it cannot be told: yes. */
function hides(encoded: string, holds: (text: string) => boolean): boolean {
  if (holds(encoded)) return true;
  try {
    const decoded = decodeURIComponent(encoded);
    return decoded !== encoded && hides(decoded, holds);
  } catch {
    return true;
  }
}

/** Addresses inside addresses, each read several times: beyond this, hidden without being read. */
const MAX_NESTING = 2;

function isPublic(raw: string, depth: number): boolean {
  if (depth > MAX_NESTING) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/\.$/, "");
  if (!/^(?:https?|wss?):$/.test(url.protocol) || !host.includes(".") || WHOLLY_LOCAL.test(host)) return false;
  // A local address in this one, or a path in its parameters or its fragment: ?next=http%3A%2F%2Flocalhost%3A3000, #/home/jane/a
  const address = (text: string) => hideAddresses(text, depth + 1) !== text;
  const inside = (text: string) => address(text) || hidePaths(text, depth + 1) !== text;
  return !hides(url.pathname, (path) => address(path) || nested(path, address)) && !hides(url.search.slice(1), inside) && !hides(url.hash.slice(1), inside);
}

/**
 * In a public address, a name and a number can be a machine and its port (/go/devbox:3000) as well as a page (/guide/part:12/intro):
 * only the usual words of a page are kept.
 */
const PAGE = /^(?:articles?|chapters?|chapitres?|comments?|episodes?|fig(?:ure)?s?|ids?|issues?|items?|lessons?|levels?|lines?|modules?|notes?|pages?|part(?:ie)?s?|posts?|products?|questions?|rows?|sections?|slides?|steps?|tabs?|tickets?|units?|versions?|volumes?|étapes?|leçons?):\d+$/i;
const nested = (path: string, address: (text: string) => boolean): boolean => path.split("/").some((segment) => address(segment) && !PAGE.test(segment));

/** Folders of a computer: after "@", "#", an option or a word between brackets, the path is absolute too (@/home/jane/a.tsx, -I/home/jane/include). */
const ROOT = "(?:[Hh]ome|[Uu]sers|var|etc|srv|opt|tmp|root|mnt|usr|private|[Vv]olumes)/";
/** Where an absolute path starts: /a, ~/, C:\, \\server. After a letter, "./", "@/" or "(group)/", it is the rest of a relative one. */
const START = [
  `(?:(?<=(?<![\\p{L}\\p{N}])(?:[@#]|-[A-Za-z]{1,10})|(?<!\\S)[[({][^\\s/]{0,100}[\\])}])/+(?=${ROOT})`,
  "(?<![\\p{L}\\p{N}/@#)}\\]]|[\\p{L}\\p{N}]_|(?:^|[^\\p{L}\\p{N}])\\.{1,2}|\\/\\*{1,2})(?:\\/+(?=[^\\s/])|~(?:[A-Za-z_][\\w.-]*)?[\\\\/])",
  "(?<![\\p{L}\\p{N}])[A-Za-z]:[\\\\/](?!\\/)",
  "(?<!\\\\)\\\\\\\\(?=[^\\s\\\\]))",
].join("|");
/** Between quotes, a path can hold spaces. */
const QUOTED_PATH = new RegExp(`(["'\`])(${START}(?:(?!\\1).)*)\\1`, "gu");
/** Without quotes, a folder with a space goes on when the next words start with a capital (Mon Site/a.tsx) or end with "\", and so does a name right after the home folders (/Users/Jane Doe). */
const WORD = "[^\\s\"'`<>/\\\\]";
const HOME_NAME = "(?:(?<=[/\\\\](?:[Uu]sers|[Hh]ome)[/\\\\]\\p{Lu}[\\p{L}\\p{N}_-]{0,60})(?: \\p{Lu}[\\p{L}\\p{N}_'’-]{0,60}(?![\\p{L}\\p{N}_/\\\\-]|\\.\\p{L})){1,2})?";
const PATH = new RegExp(`(${START}${REST})((?:(?<!\\.[a-z]{1,5}|[.,;:!?)\\]}*])(?:(?: [\\p{Lu}(]${WORD}{0,60}){1,4}[\\\\/]|(?: ${WORD}{1,60}){1,4}\\\\)${REST}){0,4}${HOME_NAME})`, "gu");

function hidePath(path: string, depth: number): string {
  const bare = path.replace(AFTER, "");
  // One name after the slash is an address of the site (/pricing); "//cdn.example.com/a", or what follows "https:", is a public address.
  if (/^\/[^/\\]*$/.test(bare) || (/^\/\/[^/]+\.[^/]/.test(bare) && isPublic(`https:${bare}`, depth))) return path;
  const parts = bare.split(/[\\/]+/);
  const last = parts.at(-1)!;
  // The name of a home folder can have a dot too: /home/jane.doe
  const isHome = parts.length <= 3 && /^(?:home|users)$/i.test(parts.at(-2) ?? "");
  const isMachine = /^[\\/]{2}[^\\/]+$/.test(bare); // //nas.corp
  return hide(path, !isHome && !isMachine && /^[^:]+\.[a-z][a-z\d]{0,9}(?::\d+){0,2}$/i.test(last) ? last : "");
}

const hideAddresses = (text: string, depth = 0): string =>
  text
    .replace(FILE_ADDRESS, (address) => hide(address))
    .replace(FULL_ADDRESS, (address) => (isPublic(address.replace(AFTER, ""), depth) ? address : hide(address)))
    .replace(SHORT_IP, (address, ...hosts: Array<string | undefined>) => (isShortLocal((hosts[0] ?? hosts[1] ?? hosts[2])!) ? hide(address) : address))
    .replace(BARE_ADDRESS, (address) => hide(address))
    .replace(SSH_HOST, HIDDEN);

const hidePaths = (text: string, depth = 0): string =>
  text
    .replace(QUOTED_PATH, (_all, quote: string, path: string) => quote + hidePath(path, depth) + quote)
    // The first path can be one to keep, and the words after it hold another: https://example.com/a C:\Users\jane
    .replace(PATH, (_all, path: string, more: string) => (more && hidePath(path, depth) === path ? path + hidePaths(more, depth) : hidePath(path + more, depth)));

/** Read again from each of its spaces, a long run would hold the page up. What is left is still two of them, a line break kept: they end a value or a path. */
const SPACES = /\s{3,}/g;
/** A text on one line, without local addresses, absolute paths nor known secrets. */
const clean = (text: string): string =>
  hidePaths(hideAddresses(redactText(hideNamedSecrets(text.replace(UNSAFE, (char) => (/\s/.test(char) ? char : "")).replace(SPACES, (run) => (run.includes("\n") ? "\n " : "  ")))))).replace(/\s+/g, " ").trim();

/** No tag, nor a comment that would hide the rest. Between backticks, "<" is already plain text; a backtick after a backslash opens nothing. */
const plain = (line: string) => line.replace(/\\[\\`]|(`+)(?!`).*?(?<!`)\1(?!`)|`+|</g, (piece) => (piece === "<" ? "&lt;" : piece));

function line({ annotation, resolution }: SummedNote): string {
  const priority = priorityOf(annotation);
  const comment = excerpt(clean(annotation.comment));
  // Resolved by hand: the text only says so.
  const text =
    resolution!.author.kind === "agent"
      ? t("summary.line", { comment: comment.replace(/(?<![\s.,;:])[\s.,;:]+$/, ""), reply: clean(resolution!.reply) })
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
