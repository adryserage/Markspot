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
const SHAPE_LIST = [
  "eyJ[\\w-]{10,8000}\\.[\\w-]{10,}(?:\\.[\\w-]*)*",
  "-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\\s\\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----|(?:\\s*[A-Za-z0-9+/=]{16,})*)",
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

/** `name: value` or `"name":"value"` in an attribute (data-config in JSON, or JSON inside JSON: \"name\":\"value\"), when the name announces a secret. A quote behind a backslash is part of the value, unless it ends it. */
const SECRET_KEY = "(?:token|secret|passw(?:or)?d|pwd|jwt|csrf|api[-_]?key|private[-_]?key)[\\w-]{0,100}";
const NAMED_VALUE = new RegExp(`(${SECRET_KEY}\\\\{0,8}["']?\\s*[:=]\\s*\\\\{0,8}["']?)(?!\\\\{0,8}["'])((?:[^"'\\s,;&{}[\\]]|(?<=\\\\)["'](?=[^"'\\s,;&{}[\\]:])){6,})`, "gi");
export const maskNamedValues = (text: string): string => text.replace(NAMED_VALUE, (_all, name: string) => `${name}${MASK}`);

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
