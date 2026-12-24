// Reconnaît ce qui ressemble à un secret : par le nom d'un champ, ou par la forme d'une valeur.
// Pur, testé dans tests/unit/secrets.test.ts. Une forme inconnue passe : c'est un filet, pas une garantie.

export const MASK = "[masqué]";

/** Pourquoi une partie de la capture est couverte d'un rectangle plein. */
export const MASK_REASONS = ["password", "code", "card", "secret", "frame"] as const;
export type MaskReason = (typeof MASK_REASONS)[number];

/** Formes connues : jeton JWT, clé privée PEM, et préfixes que les fournisseurs réservent à leurs clés. */
const SHAPES = new RegExp(
  [
    "eyJ[\\w-]{10,}\\.[\\w-]{10,}(?:\\.[\\w-]*)*",
    "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)",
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
    .map((shape) => `(?<![A-Za-z0-9])(?:${shape})`)
    .join("|"),
  "g",
);

/** La place de chaque secret reconnu dans un texte. */
export function findSecrets(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(SHAPES)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

export const maskSecrets = (text: string, mask = MASK): string => text.replace(SHAPES, () => mask);

/** « nom: valeur » ou « "nom":"valeur" » dans un attribut (data-config en JSON), quand le nom annonce un secret. */
const NAMED_VALUE = /((?:token|secret|passw(?:or)?d|pwd|jwt|csrf|api[-_]?key|private[-_]?key)[\w-]*["']?\s*[:=]\s*["']?)([^"'\s,;&{}[\]]{6,})/gi;
export const maskNamedValues = (text: string): string => text.replace(NAMED_VALUE, (_all, name: string) => `${name}${MASK}`);

/** Les pages dont l'adresse finit par un jeton à usage unique : /reset/<jeton>. */
const ONE_TIME_PAGE = /(?:^|[-_.])(?:reset|verify|verification|confirm|confirmation|activate|activation|invite|invitation|magic|magic-link|unsubscribe)$/i;
const OPAQUE = /^(?=.*\d)(?=.*[a-z])[\w.~%=-]{16,}$/i;

/** Chemin d'une adresse sans ses secrets. Le même chemin déjà masqué ne change plus. */
export function maskPath(path: string): string {
  const mask = encodeURIComponent(MASK);
  let oneTime = false;
  return maskSecrets(path, mask)
    .split("/")
    .map((segment) => {
      if (oneTime && segment !== mask && OPAQUE.test(segment)) return mask;
      oneTime ||= ONE_TIME_PAGE.test(segment);
      return segment;
    })
    .join("/");
}

const PASSWORD_NAME = /passw|passphrase|passcode|(?<![a-z])pwd|pwd(?![a-z])|mot[-_ ]?de[-_ ]?passe|(?<![a-z])mdp(?![a-z])/i;
const CARD_NAME = /card[-_ ]?(?:num|no(?![a-z]))|cardnumber|(?<![a-z])cv[cv]2?(?![a-z])|num[eé]ro[-_ ]de[-_ ]carte/i;
const CODE_NAME = /one[-_ ]?time|(?<![a-z])(?:t?otp|2fa|mfa)|[a-z](?:Otp|OTP)/;
const SECRET_NAME = /token|secret|jeton|api[-_ ]?key|private[-_ ]?key|cl[eé][-_ ]api/i;

/** Un champ de formulaire à couvrir, d'après son type, son autocomplete et ses noms (name, id, étiquette). */
export function fieldReason(type: string, autocomplete: string, names: string[]): MaskReason | null {
  const auto = autocomplete.toLowerCase().split(/\s+/);
  const named = (pattern: RegExp) => names.some((name) => pattern.test(name));
  if (type === "password" || auto.includes("current-password") || auto.includes("new-password") || named(PASSWORD_NAME)) return "password";
  if (auto.includes("one-time-code") || named(CODE_NAME)) return "code";
  if (auto.some((token) => token.startsWith("cc-")) || named(CARD_NAME)) return "card";
  return named(SECRET_NAME) ? "secret" : null;
}
