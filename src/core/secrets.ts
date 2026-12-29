// Recognizes what looks like a secret: by the name of a field, or by the shape of a value.
// Pure, tested in tests/unit/secrets.test.ts. An unknown shape gets through: this is a safety net, not a guarantee.

export const MASK = "[masqué]";

/** Why a part of the capture is covered with a solid rectangle. */
export const MASK_REASONS = ["password", "code", "card", "secret", "frame"] as const;
export type MaskReason = (typeof MASK_REASONS)[number];

/**
 * Known shapes: JWT token, PEM private key, and prefixes that providers reserve for their keys.
 * What comes before the decisive character has a maximum length: a page cannot make the search quadratic.
 */
/** White space and the base64 letters of a PEM key, also escaped as in a JSON text. */
const PEM_SPACE = "(?:\\s|\\\\+(?:[nrt]|u00(?:0[9ad]|20)))";
const PEM_LETTER = "(?:[\\w+/=]|\\\\+(?:/|u002[bf]|u003d))";
const SHAPE_LIST = [
  "eyJ[\\w-]{10,8000}\\.[\\w-]{10,}(?:\\.[\\w-]*)*",
  "-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\\s\\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----|" +
    // Cut before its end: the headers of an encrypted key, its lines, then a last one that is shorter.
    `(?:${PEM_SPACE}*(?:Proc-Type|DEK-Info):[\\w ,-]*)*(?:(?:${PEM_SPACE}*${PEM_LETTER}{16,})+(?:${PEM_SPACE}+${PEM_LETTER}{1,15}(?![^\\s"'\\\\]))?)?)`,
  "sk-(?=[\\w-]{0,200}[A-Z])(?=[\\w-]{0,200}\\d)[\\w-]{20,}", // uppercase letter and digit required: sk-… is also a CSS class
  "(?:sk|rk)_(?:live|test)_\\w{16,}",
  "whsec_[\\w+/=]{16,}",
  "gh[pousr]_\\w{30,}",
  "github_pat_\\w{30,}",
  "glpat-[\\w-]{20,}",
  "xox[abeoprs]-[\\w-]{10,}",
  "xapp-[\\w-]{20,}",
  "(?:AKIA|ASIA)[A-Z0-9]{16}",
  "AIza[\\w-]{35}",
  "ya29\\.[\\w-]{20,}",
  "npm_\\w{36}",
  "lin_api_\\w{20,}",
  "hf_[A-Za-z0-9]{30,}",
  "SG\\.[\\w-]{16,}\\.[\\w-]{16,}",
  "shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}",
  "do[opr]_v1_[a-f0-9]{64}",
]
  .map((shape) => `(?:${shape})`)
  .join("|");
/** Start of a word, or right after an encoded character of an address (%3Dghp_…). */
const SHAPES = new RegExp(`(?:(?<![A-Za-z0-9])|(?<=%[0-9A-Fa-f]{2}))(?:${SHAPE_LIST})`, "g");
const SHAPE_HERE = new RegExp(SHAPE_LIST, "y");

/** The position of each secret recognized in a text. */
export function findSecrets(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(SHAPES)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/**
 * The secrets of a text made of pieces put end to end. starts: the start of each piece, where a
 * secret can begin even when stuck to the word before ("Token" followed by "ghp_…" in the page).
 */
export function findJoinedSecrets(text: string, starts: number[]): Array<{ start: number; end: number }> {
  const found = findSecrets(text);
  for (const start of starts) {
    SHAPE_HERE.lastIndex = start;
    const match = SHAPE_HERE.exec(text);
    if (match) found.push({ start, end: start + match[0].length });
  }
  return found;
}

export const maskSecrets = (text: string, mask = MASK): string => text.replace(SHAPES, () => mask);

/**
 * The token after "Bearer": it holds a digit, or is longer than the words that follow it in a sentence
 * (Bearer authentication failed). The digit is looked for in the token only, not up to the end of the text.
 */
const BEARER = /\b(Bearer(?:\s|\\+(?:[nrt]|u00(?:0[9ad]|20)))+)(?=(?:[\w.~+/=-]|\\+\/){0,15}\d|(?:[\w.~+/=-]|\\+\/){16})(?:[\w.~+/=-]|\\+\/){8,}/gi;
export const maskBearer = (text: string): string => text.replace(BEARER, (_all, start: string) => `${start}${MASK}`);

/** `name: value` or `"name":"value"` in an attribute (data-config in JSON, or JSON inside JSON: \"name\":\"value\"), when the name announces a secret. A quote behind a backslash is part of the value, unless it ends it. */
const SECRET_KEY = "(?:token|secret|passw(?:or)?d|pwd|jwt|csrf|api[-_]?key|private[-_]?key)[\\w-]{0,100}";
const NAMED_VALUE = new RegExp(`(${SECRET_KEY}\\\\{0,8}["']?\\s*[:=]\\s*\\\\{0,8}["']?)(?!\\\\{0,8}["'])((?:[^"'\\s,;&{}[\\]]|(?<=\\\\)["'](?=[^"'\\s,;&{}[\\]:])){6,})`, "gi");
export const maskNamedValues = (text: string): string => text.replace(NAMED_VALUE, (_all, name: string) => `${name}${MASK}`);

/** The same value at the end of a text that was cut, where it can be too short to be recognized; between quotes, all that follows the one left open. */
const CUT_VALUE = new RegExp(`(${SECRET_KEY}\\\\{0,8}["']?\\s*[:=]\\s*)\\\\{0,8}(?:(["'])(?:(?!\\2)[^]|(?<=\\\\)\\2)*|(?:[^"'\\s,;&{}[\\]]|(?<=\\\\)["'])+)$`, "i");
export const withoutCutValue = (text: string): string => text.replace(CUT_VALUE, "$1");

/** "name":"value" in JSON, also inside another JSON text: the whole value, whatever it holds, up to the quote that ends it. */
const JSON_VALUE = new RegExp(`((\\\\{0,8}["'])[\\w-]{0,50}?${SECRET_KEY}\\2\\s*:\\s*(\\\\{0,8}["']))[^\\n]{0,1000}?(?<!\\\\)\\3`, "gi");
export const maskJsonValues = (text: string): string => text.replace(JSON_VALUE, (_all, start: string, _key, quote: string) => `${start}${MASK}${quote}`);

const ONE_TIME_WORD = "(?:reset|verify|verification|confirm|confirmation|activate|activation|invites?|invitations?|magic|unsubscribe)";
/** The pages whose address ends with a single-use token: /reset/<token>, /verify-email/<token>. */
const ONE_TIME_PAGE = new RegExp(`^${ONE_TIME_WORD}(?:[-_.]|$)|[-_.]${ONE_TIME_WORD}$`, "i");

/** A segment that looks randomly generated, not words joined by hyphens (order-summary-2024-page). */
function isOpaque(segment: string): boolean {
  if (!/^[\w.~%=-]{16,}$/.test(segment) || !/\d/.test(segment)) return false;
  const mixed = segment.split(/[-_.~]/).filter((part) => /[a-z][A-Z]|\d[a-z]|[a-z]\d/.test(part) || /\d[A-Z]|[A-Z]\d/.test(part));
  return mixed.join("").length >= 8;
}

/** Path of an address without its secrets. The same path, once masked, no longer changes. */
export function maskPath(path: string): string {
  const mask = encodeURIComponent(MASK);
  let oneTime = false;
  return maskSecrets(path, mask)
    .split("/")
    .map((segment) => {
      if (oneTime && segment !== mask && isOpaque(segment)) return mask;
      oneTime ||= ONE_TIME_PAGE.test(segment);
      return segment;
    })
    .join("/");
}

// Read on a name in lowercase, with words separated by a space (cardCvc, card_cvc: "card cvc").
const PASSWORD_NAME = /passw|passphrase|passcode|\bpwd|pwd\b|mot ?de ?passe|\bmdp\b/;
const CARD_NAME = /card ?(?:num|no\b)|\bcv[cv]2?\b|num[eé]ro de carte/;
const CODE_NAME = /\bone ?time\b|\b(?:t?otp|2fa|mfa)\d*\b/;
const SECRET_NAME = /token|secret|jeton|(?:api|private) ?key|cl[eé] (?:d )?api/;
const words = (name: string): string => name.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3 $2$4").replace(/[^\p{L}\d]+/gu, " ").toLowerCase();

/** A form field to cover, from its type, its autocomplete and its names (name, id, label). */
export function fieldReason(type: string, autocomplete: string, names: string[]): MaskReason | null {
  const auto = autocomplete.toLowerCase().split(/\s+/);
  const read = names.map(words);
  const named = (pattern: RegExp) => read.some((name) => pattern.test(name));
  if (type === "password" || auto.includes("current-password") || auto.includes("new-password") || named(PASSWORD_NAME)) return "password";
  if (auto.includes("one-time-code") || named(CODE_NAME)) return "code";
  if (auto.some((token) => token.startsWith("cc-")) || named(CARD_NAME)) return "card";
  return named(SECRET_NAME) ? "secret" : null;
}

const SENSITIVE_KEY = new RegExp(`${SECRET_KEY}|authorization|cookie|session|credential`, "i");
/** Short names, as words of their own: db_pass, smtpAuth, connect.sid, PHPSESSID; neither passed, author nor inside. */
const SHORT_KEY = /\b(?:pin|pass|auth|sid|iban|(?:php)?sess ?id)\b|\baccess ?key/;
/** STRIPE_KEY, a variable of the environment; neither PRIMARY_KEY nor DUPLICATE_KEY. */
export const ENV_NAME = "(?!(?:\\w*_)?(?:PRIMARY|FOREIGN|UNIQUE|DUP|DUPLICATE|INVALID|MISSING|UNKNOWN|PUBLIC|CACHE|SORT|PARTITION|ROW|GROUP|INDEX)_KEY\\b)[A-Z][A-Z\\d_]*_KEY(?!\\w)";
const ENV_KEY = new RegExp(`^${ENV_NAME}$`);
/** The names read lately: a response repeats the same ones in each of its objects. */
const knownKeys = new Map<string, boolean>();
const KNOWN_KEYS_MAX = 2000;
/** Does the name of a value announce a secret? \u0070assword is password, and a character that nobody sees does not count. */
function isSensitiveKey(raw: string): boolean {
  const known = knownKeys.get(raw);
  if (known !== undefined) return known;
  const sensitive = readKey(raw);
  if (knownKeys.size >= KNOWN_KEYS_MAX) knownKeys.clear();
  if (raw.length <= 100) knownKeys.set(raw, sensitive);
  return sensitive;
}
function readKey(raw: string): boolean {
  const decoded = raw.replace(/(?<!\\)\\+u([\da-f]{4})/gi, (_all, code: string) => String.fromCharCode(parseInt(code, 16)));
  // The letter after a backslash is a line break (\notp) or the start of the name (\\otp): both are read.
  // As a character that nobody sees, the line break can also hide a name (pass\nword).
  const reads = [decoded.replace(/(?<!\\)\\+[nrtbf]/g, "\n").replace(/\\+./g, " "), decoded.replace(/\\+/g, " ")];
  // With them, they separate two words (otp, tab, field); without them, they hide one (pass, nothing, word).
  const keys = new Set(reads.flatMap((read) => [read, read.replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")]));
  return [...keys].some((key) => SENSITIVE_KEY.test(key) || fieldReason("", "", [key]) !== null || SHORT_KEY.test(words(key)) || ENV_KEY.test(key));
}

/** A quote, where a name between quotes can start, or a name without quotes: password=, API key: */
const NAME_START = /(?<!\\)(\\*)(["'])|(?<![\p{L}\p{N}_.[\]-])(?:(?:api|private|one time|mot de) )?[\p{L}\p{N}_.[\]-]+(?=\s*[:=])/giu;
/** White space, also escaped as in a JSON text inside another one. */
const SPACE = "(?:\\s|\\\\+(?:[nrtbf]|u00(?:0[9ad]|20)))";
const SPACES = new RegExp(`${SPACE}+`, "gi");
const GAP = `${SPACE}*`;
/** Also the one of var_dump, with the type of the value: ["password":protected]=> string(8) "…" */
const SEPARATOR = new RegExp(`(?::"?[\\w\\\\]{1,200}"?){0,2}\\]=>${GAP}(?:string\\(\\d+\\)\\s*|array\\(\\d+\\)\\s*(?=\\{))?|${GAP}(?:[:=]|\\\\+u003[ad])${GAP}`, "iy");
const VALUE_END = new RegExp(`${GAP}(?:[,}\\]]|$)`, "iy");
/** A whole value already masked, or what is left of one when the text is cut after it or right before it. */
const MASKED_VALUE = /^(?:\[masqué\]|%5Bmasqu%C3%A9%5D|(\\*["'])\[masqué\]\1|(?:\\*["'](?:\[masqué\]\\*)?)?\\* ?…)$/;
const JSON_WORD = /-?\d[\d.e+-]*|true|false|null/iy;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** The string whose first quote is at `at - 1`, behind `depth` backslashes: where its content ends, and where it ends; the end of the text when it is cut. */
function stringEnd(text: string, at: number, quote: string, depth: number): [number, number] {
  const ends = quote === '"' ? /(?<!\\)(\\*)"/g : /(?<!\\)(\\*)'/g;
  ends.lastIndex = at;
  for (let m = ends.exec(text); m; m = ends.exec(text)) {
    // Behind one more level of backslashes, the quote is part of the value; behind fewer, the text around ends too.
    if (m[1]!.length % (2 * depth + 2) <= depth) return [m.index, m[1]!.length < depth ? m.index : ends.lastIndex];
  }
  return [text.length, text.length];
}

/** The end of the list or object that starts at `at`; the end of the text when it is cut. */
function containerEnd(text: string, at: number): number {
  const token = /(?<!\\)(\\*)(["'])|[[\]{}]/g;
  token.lastIndex = at;
  let open = 0;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    if (m[2]) token.lastIndex = stringEnd(text, token.lastIndex, m[2], m[1]!.length)[1];
    else open += "[{".includes(m[0]) ? 1 : -1;
    if (open === 0 && !m[2]) return token.lastIndex;
  }
  return text.length;
}

/** The end of the value that starts at `at`. What does not read as JSON has no sure end: it goes to the end of its line. */
function valueEnd(text: string, at: number, named: boolean): number {
  const string = matchAt(/(\\*)(["'])/y, text, at);
  const end = string
    ? stringEnd(text, at + string[0].length, string[2]!, string[1]!.length)[1]
    : /[[{]/.test(text[at] ?? "")
      ? containerEnd(text, at)
      : at + (named ? 0 : (matchAt(JSON_WORD, text, at)?.[0].length ?? 0));
  if (end > at && matchAt(VALUE_END, text, end)) return end;
  const line = text.indexOf("\n", end);
  return line < 0 ? text.length : line;
}

/**
 * The names of a field in a validation error, and the names of what was sent for it: {"path":"password","value":"…"}.
 * Read by their end, whatever the case, "_" and "-": each library has its own (propertyName and attemptedValue,
 * dataPath and data, fieldPath and rejected_value, loc and input, path and originalValue).
 */
const POINTER_KEY = /(?:path|param|parametername|name|field|key|property)$|^loc$/;
const POINTED_KEY = /(?:value|input)$|^(?:received|data)$/;
/** {"card":{"number":"4242 …"}}: a number of 12 digits or more, not the one of a card of the page. */
const CARD_NUMBER = /["']?(?:\d[ -]?){12}/y;
/** A name as it reads: \u0076alue, v_alue and VALUE are value, and a character that nobody sees does not count. */
const plain = (name: string): string =>
  name.replace(/(?<!\\)\\+u([\da-f]{4})/gi, (_all, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/**
 * Where the names "value" and "input" start in the objects that name a sensitive field beside them,
 * whatever the order of the keys: [{"loc":["body","password"],"input":"…"}]. Read once, from start to end.
 */
function pointedValues(text: string): Set<number> {
  const pointed = new Set<number>();
  if (!/[[{]/.test(text)) return pointed;
  /** values: the names found in an object. list: a list right under a name such as "loc". card: an object right under a name such as "card". */
  const open: { values: number[]; sensitive: boolean; list: boolean; card: boolean }[] = [];
  const close = () => {
    const done = open.pop();
    if (!done?.sensitive) return;
    for (const at of done.values) pointed.add(at);
    // A list under "path" names the field for the object around it; an object of this list, for the list ("path":[{"key":"password"}]).
    const around = open.at(-1);
    if (around && (done.list || around.list)) around.sensitive = true;
  };
  const token = /(?<!\\)["']|[[\]{}]/g;
  /** The value that comes next is the one of a name such as "path". */
  let pointer = false;
  let card = false;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const top = open.at(-1);
    if (m[0] === "{" || m[0] === "[") open.push({ values: [], sensitive: false, list: m[0] === "[" && pointer, card });
    else if (m[0] === "}" || m[0] === "]") close();
    if (!/["']/.test(m[0])) {
      pointer = card = false;
      continue;
    }
    // An apostrophe of the text around the JSON, after a letter or without its other half, starts no string: don't, it's.
    if (m[0] === "'" && (!top || /[\p{L}\p{N}]/u.test(text[m.index - 1] ?? ""))) continue;
    const [end, after] = stringEnd(text, token.lastIndex, m[0], 0);
    if (m[0] === "'" && text[after - 1] !== "'") continue;
    const content = text.slice(token.lastIndex, end);
    token.lastIndex = after;
    if (top && (pointer || top.list)) {
      top.sensitive ||= isSensitiveKey(content);
      pointer = false;
    } else if (top && matchAt(SEPARATOR, text, after)) {
      if (POINTED_KEY.test(plain(content))) top.values.push(m.index);
      token.lastIndex = SEPARATOR.lastIndex;
      if (top.card && plain(content) === "number" && matchAt(CARD_NUMBER, text, token.lastIndex)) pointed.add(m.index);
      card = text[token.lastIndex] === "{" && plain(content).endsWith("card");
      // Only a text or a list names a field: after a number, null or false, the next name is not the value of this one.
      pointer = /["'[]/.test(text[token.lastIndex] ?? "") && POINTER_KEY.test(plain(content));
    }
  }
  while (open.length > 0) close();
  return pointed;
}

/** Two texts of a list, the name of a header and its value: ["authorization","Basic …"]. Without a scheme, a digit or a "=", the second is another name. */
const HEADER_PAIR = /((["'])(?:(?:proxy-)?authorization|(?:set-)?cookie)\2\s*,\s*)\2(?=(?:basic|bearer|digest|negotiate)\s+[^\s"']+["']|[^\s"']+\s[^\s"']*\d|[^"'=]*=)(?:(?!\2)[^\\]|\\[^])*\2/gi;
/** What an error message quotes: a digit or a sign early in the word, or a long one, tells it from the words of the sentence. */
const TOLD = "(?!\\[masqué\\])(?=[^\\s\"'`<>]{0,15}[\\d!@#$%^&*~+=]|[^\\s\"'`<>]{16})[^\\s\"'`]{6,}?";
const TOLD_NAME = "(?:(?:api|access|private|secret)[-_ ]?key|passw(?:or)?d|passphrase|secret|token|mot de passe|jeton|cl[eé] api)";
/** "Invalid API key provided: …" and "password … is too short". */
const TOLD_VALUE = new RegExp(
  `(${TOLD_NAME}\\s(?:provided|supplied|given|received|fournie?)\\s?:\\s{0,3}["'\`]?)${TOLD}(?=[.,;:!?)\\]}]{0,8}(?:[\\s"'\`]|$))|(${TOLD_NAME}\\s["'\`]?)${TOLD}(?=["'\`]?\\s(?:is|was|has|est|provided|supplied|given|fournie?)(?![\\p{L}\\p{N}]))`,
  "giu",
);
/** <password>…</password> */
const TAG = /(<([\w:.-]{1,100})(?:\s[^<>]{0,300})?>)(?:<!\[CDATA\[(?:(?!\]\]>)[^]){0,1000}\]\]>|[^<])+(?=<\\?\/\2\s*>)/g;
/** A text that starts otherwise is not JSON: no need to try, an exception for each word is slow. */
const JSON_START = /^[ \t\r\n]*["[{\d-]|^[ \t\r\n]*(?:true|false|null)/;
function maskTold(text: string): string {
  const paired = text.replace(HEADER_PAIR, (_all, start: string, quote: string) => start + quote + MASK + quote);
  // The strings of a JSON text are read one by one, once decoded.
  if (JSON_START.test(paired) && isJson(paired)) return paired;
  return paired.replace(TOLD_VALUE, (_all, before?: string, name?: string) => (before ?? name) + MASK).replace(TAG, (all, start: string, name: string) => (isSensitiveKey(name) ? start + MASK : all));
}
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** What a text inside a JSON string loses, once decoded, when the caller gives nothing more. */
const maskShapes = (text: string): string => maskBearer(maskSecrets(text));

/** A JSON text inside a string of another one: decoded, masked, then encoded again only when that changed it. null when it is not a JSON string. */
function maskInside(literal: string, maskText: (text: string) => string): string | null {
  // \u002e, \/ and \n are a dot, a slash and a line break once read: a token can hide behind them.
  if (!/[:=\\\s<]/.test(literal)) return literal;
  const cut = !/^"(?:[^"\\]|\\[^])*"$/.test(literal);
  try {
    const inner = JSON.parse(cut ? `${literal.replace(/\\(?:u[\da-f]{0,3})?$/i, "")}"` : literal) as string;
    // Decoded, a token shows its shape: eyJ…\u002e… is one, and postgres:\/\/user:password@host is an address.
    const masked = maskText(maskJsonBody(inner, maskText));
    return masked === inner ? literal : JSON.stringify(masked).slice(0, cut ? -1 : undefined);
  } catch {
    return null;
  }
}

/**
 * The text of a response without the values whose name is sensitive, whatever they are: text,
 * number, list or object. Only null stays in JSON. It reads the text itself, not JSON.parse: the rest
 * keeps its spelling (large numbers too), and a cut or invalid text is masked too, further if need be.
 * maskText: what a string loses once its JSON escapes are read (\/, \u002f), at each level.
 */
export function maskJsonBody(raw: string, maskText: (text: string) => string = maskShapes): string {
  const text = maskTold(raw);
  const pointed = pointedValues(text);
  // done: what is copied. read: a name inside a pair already read is not one.
  let [masked, done, read] = ["", 0, 0];
  for (const start of text.matchAll(NAME_START)) {
    if (start.index < read) continue;
    const [all, slashes = "", quote = ""] = start;
    const at = start.index + all.length;
    const [nameEnd, after] = quote ? stringEnd(text, at, quote, slashes.length) : [at, at];
    const separator = matchAt(SEPARATOR, text, after);
    if (all === '"' && (separator || matchAt(VALUE_END, text, after))) {
      // A whole string of the text: read alone, so that "token=" at its end does not take what follows it.
      const inside = maskInside(text.slice(start.index, after), maskText);
      if (inside !== null) {
        masked += text.slice(done, start.index) + inside;
        done = read = after;
      }
    }
    if (!separator || !(pointed.has(start.index) || isSensitiveKey(quote ? text.slice(at, nameEnd) : all))) continue;
    const from = after + separator[0].length;
    read = from;
    const end = valueEnd(text, from, !quote);
    if (end === from || text.slice(from, end) === "null") continue;
    read = end;
    // A mask followed by something else is not the end of the value: the page can write one itself.
    if (MASKED_VALUE.test(text.slice(from, end))) continue;
    // An escaped line break before the mask would read as a value for maskNamedValues.
    masked += text.slice(done, after) + separator[0].replace(SPACES, " ") + slashes + quote + MASK + slashes + quote;
    done = end;
  }
  return masked + text.slice(done);
}
