// Reconnaît ce qui ressemble à un secret : par le nom d'un champ, ou par la forme d'une valeur.
// Pur, testé dans tests/unit/secrets.test.ts. Une forme inconnue passe : c'est un filet, pas une garantie.

export const MASK = "[masqué]";

/** Pourquoi une partie de la capture est couverte d'un rectangle plein. */
export const MASK_REASONS = ["password", "code", "card", "secret", "frame"] as const;
export type MaskReason = (typeof MASK_REASONS)[number];

/** Formes connues : jeton JWT, clé privée PEM, et préfixes que les fournisseurs réservent à leurs clés. */
const SHAPE_LIST = [
  "eyJ[\\w-]{10,}\\.[\\w-]{10,}(?:\\.[\\w-]*)*",
  "-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\\s\\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----|(?:\\s*[A-Za-z0-9+/=]{16,})*)",
  "sk-(?=[\\w-]*[A-Z])(?=[\\w-]*\\d)[\\w-]{20,}", // majuscule et chiffre exigés : sk-… est aussi une classe CSS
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
  "hf_[A-Za-z0-9]{30,}",
  "SG\\.[\\w-]{16,}\\.[\\w-]{16,}",
  "shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}",
  "do[opr]_v1_[a-f0-9]{64}",
]
  .map((shape) => `(?:${shape})`)
  .join("|");
/** Début de mot, ou juste après un caractère encodé d'une adresse (%3Dghp_…). */
const SHAPES = new RegExp(`(?:(?<![A-Za-z0-9])|(?<=%[0-9A-Fa-f]{2}))(?:${SHAPE_LIST})`, "g");
const SHAPE_HERE = new RegExp(SHAPE_LIST, "y");

/** La place de chaque secret reconnu dans un texte. */
export function findSecrets(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(SHAPES)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/**
 * Les secrets d'un texte fait de morceaux mis bout à bout. starts : le début de chaque morceau, où un
 * secret peut commencer même collé au mot d'avant (« Token » suivi de « ghp_… » dans la page).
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

/** « nom: valeur » ou « "nom":"valeur" » dans un attribut (data-config en JSON), quand le nom annonce un secret. */
const NAMED_VALUE = /((?:token|secret|passw(?:or)?d|pwd|jwt|csrf|api[-_]?key|private[-_]?key)[\w-]*["']?\s*[:=]\s*["']?)([^"'\s,;&{}[\]]{6,})/gi;
export const maskNamedValues = (text: string): string => text.replace(NAMED_VALUE, (_all, name: string) => `${name}${MASK}`);

const ONE_TIME_WORD = "(?:reset|verify|verification|confirm|confirmation|activate|activation|invites?|invitations?|magic|unsubscribe)";
/** Les pages dont l'adresse finit par un jeton à usage unique : /reset/<jeton>, /verify-email/<jeton>. */
const ONE_TIME_PAGE = new RegExp(`^${ONE_TIME_WORD}(?:[-_.]|$)|[-_.]${ONE_TIME_WORD}$`, "i");

/** Un segment tiré au hasard, pas des mots reliés par des tirets (order-summary-2024-page). */
function isOpaque(segment: string): boolean {
  if (!/^[\w.~%=-]{16,}$/.test(segment) || !/\d/.test(segment)) return false;
  const mixed = segment.split(/[-_.~]/).filter((part) => /[a-z][A-Z]|\d[a-z]|[a-z]\d/.test(part) || /\d[A-Z]|[A-Z]\d/.test(part));
  return mixed.join("").length >= 8;
}

/** Chemin d'une adresse sans ses secrets. Le même chemin déjà masqué ne change plus. */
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

// Lus sur un nom en minuscules, aux mots séparés par une espace (cardCvc, card_cvc : « card cvc »).
const PASSWORD_NAME = /passw|passphrase|passcode|\bpwd|pwd\b|mot ?de ?passe|\bmdp\b/;
const CARD_NAME = /card ?(?:num|no\b)|\bcv[cv]2?\b|num[eé]ro de carte/;
const CODE_NAME = /\bone ?time\b|\b(?:t?otp|2fa|mfa)\d*\b/;
const SECRET_NAME = /token|secret|jeton|(?:api|private) ?key|cl[eé] (?:d )?api/;
const words = (name: string): string => name.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3 $2$4").replace(/[^\p{L}\d]+/gu, " ").toLowerCase();

/** Un champ de formulaire à couvrir, d'après son type, son autocomplete et ses noms (name, id, étiquette). */
export function fieldReason(type: string, autocomplete: string, names: string[]): MaskReason | null {
  const auto = autocomplete.toLowerCase().split(/\s+/);
  const read = names.map(words);
  const named = (pattern: RegExp) => read.some((name) => pattern.test(name));
  if (type === "password" || auto.includes("current-password") || auto.includes("new-password") || named(PASSWORD_NAME)) return "password";
  if (auto.includes("one-time-code") || named(CODE_NAME)) return "code";
  if (auto.some((token) => token.startsWith("cc-")) || named(CARD_NAME)) return "card";
  return named(SECRET_NAME) ? "secret" : null;
}
