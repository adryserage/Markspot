import assert from "node:assert/strict";
import { test } from "node:test";
import { pageKeyOf, redactAttribute, redactUrl } from "../../src/core/model.ts";
import { fieldReason, findJoinedSecrets, findSecrets, maskPath, maskSecrets } from "../../src/core/secrets.ts";

// Assembled here: written in one piece, the repositories' secret checks would take them for real ones.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".");
const KEYS = [
  JWT,
  `sk-${"Ab1".repeat(10)}`,
  `sk_${"live"}_${"a1B2".repeat(6)}`,
  `ghp${"_"}${"a1B2".repeat(9)}`,
  `AKIA${"ABCD1234".repeat(2)}`,
  `xoxb${"-"}${"123456789012"}`,
  `lin_api${"_"}${"a1B2".repeat(10)}`,
];

test("known key shapes are masked inside a text, the rest stays", () => {
  for (const key of KEYS) assert.equal(maskSecrets(`Key: ${key} (new)`), "Key: [masqué] (new)", key.slice(0, 6));
  assert.deepEqual(findSecrets(`a ${JWT} b`), [{ start: 2, end: 2 + JWT.length }]);
});

test("a secret cut in pieces and stuck to the word before is found", () => {
  const pieces = ["Key", ...JWT.split(/(?<=\.)/)];
  const starts = pieces.map((_, i) => pieces.slice(0, i).join("").length);
  assert.ok(findJoinedSecrets(pieces.join(""), starts).some(({ start, end }) => start === 3 && end === 3 + JWT.length));
});

test("ordinary words, ids and class names are not secrets", () => {
  for (const text of ["sk-loading-indicator-chase-dot-2", "task-1234567890123456789", "550e8400-e29b-41d4-a716-446655440000", "eyJ", "risk-Assessment2026-for-the-board"]) {
    assert.equal(maskSecrets(text), text);
  }
});

test("redactUrl masks a secret by its shape, in the path, the query and the fragment", () => {
  const mask = "%5Bmasqu%C3%A9%5D";
  assert.equal(redactUrl(`https://app.test/d/${JWT}/view?next=${JWT}#/x/${JWT}`), `https://app.test/d/${mask}/view?next=${mask}#/x/${mask}`);
  assert.equal(redactUrl("https://app.test/reset/3f9a8b7c6d5e4f3a2b1c"), `https://app.test/reset/${mask}`);
  assert.equal(redactUrl("https://app.test/#/password-reset/3f9a8b7c6d5e4f3a2b1c"), `https://app.test/#/password-reset/${mask}`);
  for (const page of ["reset-password", "verify-email/12", "confirm-email", "invitations"]) {
    assert.equal(redactUrl(`https://app.test/${page}/3f9a8b7c6d5e4f3a2b1c`), `https://app.test/${page}/${mask}`);
  }
  assert.equal(redactUrl("https://app.test/invite/550e8400-e29b-41d4-a716-446655440000"), `https://app.test/invite/${mask}`);
  assert.equal(redactUrl("https://app.test/confirm/order-summary-2024-page"), "https://app.test/confirm/order-summary-2024-page");
  assert.ok(!redactUrl(`https://app.test/login?next=%2Fcb%3Fx%3D${KEYS[3]}`).includes("a1B2"), "after an encoded character");
  const nested = redactUrl("https://app.test/login?next=%2Fcb%3Ftoken%3Dabcdef123");
  assert.ok(!nested.includes("abcdef123"), nested);
  assert.equal(redactUrl(nested), nested, "masking twice changes nothing");
  for (const next of ["/cb?code=abcdef123&x=1", "https://ada:abcdef123@h.test/", "https://h.test/reset/3f9a8b7c6dabcdef123"]) {
    const url = redactUrl(`https://app.test/login?next=${encodeURIComponent(next)}`);
    assert.ok(!url.includes("abcdef123"), url);
    assert.equal(redactUrl(url), url, "masking twice changes nothing");
  }
  assert.equal(redactUrl("https://app.test/?next=https%3A%2F%2Fh.test%2Fa&q=50%25"), "https://app.test/?next=https%3A%2F%2Fh.test%2Fa&q=50%25");
  assert.equal(redactUrl("https://app.test/reset/done"), "https://app.test/reset/done");
  assert.equal(redactUrl("https://app.test/orders/3f9a8b7c6d5e4f3a2b1c"), "https://app.test/orders/3f9a8b7c6d5e4f3a2b1c", "an id is not a one-time token");
});

test("a masked address keeps the page key of the real one", () => {
  const url = "https://app.test/accounts/reset/MQ/c5x-3f9a8b7c6d5e4f3a/";
  assert.equal(pageKeyOf(url), pageKeyOf(redactUrl(url)));
  assert.equal(maskPath(maskPath("/reset/3f9a8b7c6d5e4f3a2b1c")), maskPath("/reset/3f9a8b7c6d5e4f3a2b1c"));
});

test("redactAttribute masks a secret in an attribute with a neutral name", () => {
  assert.equal(redactAttribute("data-config", '{"env":"prod","apiToken":"abc-123-def","n":2}'), '{"env":"prod","apiToken":"[masqué]","n":2}');
  assert.equal(redactAttribute("data-props", `{"v":"${JWT}"}`), '{"v":"[masqué]"}');
  assert.equal(redactAttribute("data-key", "row-12"), "row-12");
});

test("fieldReason reads the type, the autocomplete and the names", () => {
  assert.equal(fieldReason("password", "", []), "password");
  assert.equal(fieldReason("text", "current-password", []), "password");
  assert.equal(fieldReason("text", "", ["", "Mot de passe"]), "password");
  assert.equal(fieldReason("text", "one-time-code", []), "code");
  assert.equal(fieldReason("tel", "", ["userOtp"]), "code");
  for (const name of ["One-time code", "oneTimeCode", "OTP", "Enter OTP", "TOTP", "2FA code", "otp1", "OTPCode", "smsOTPInput"]) assert.equal(fieldReason("text", "", [name]), "code", name);
  for (const name of ["cardCvc", "cvvCode", "CVCCode", "cardNumber"]) assert.equal(fieldReason("text", "", [name]), "card", name);
  assert.equal(fieldReason("tel", "section-a billing cc-number", []), "card");
  assert.equal(fieldReason("text", "", ["card_number"]), "card");
  assert.equal(fieldReason("text", "", ["client_secret"]), "secret");
  assert.equal(fieldReason("text", "", ["access_token"]), "secret");
  for (const name of ["email", "footprint", "hotpink", "card_note", "postal_code", "company"]) assert.equal(fieldReason("text", "", [name]), null, name);
});

test("a private key is masked to its end, and a lone header does not swallow the text after it", () => {
  const dash = "-----";
  const body = "MIIEvQIBADANBgkqhkiG9w0BAQ";
  assert.equal(maskSecrets(`a ${dash}BEGIN PRIVATE KEY${dash}\n${body}\n${dash}END PRIVATE KEY${dash} b`), "a [masqué] b");
  assert.equal(maskSecrets(`${dash}BEGIN RSA PRIVATE KEY${dash}\n${body}\n${body}`), "[masqué]");
  assert.equal(maskSecrets(`${dash}BEGIN PRIVATE KEY${dash} is the first line.`), "[masqué] is the first line.");
});
