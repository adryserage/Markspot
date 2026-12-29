import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setLang } from "../../src/core/i18n.ts";
import { type Annotation, type Priority, type Resolution, type Turn } from "../../src/core/model.ts";
import { notesToSum, renderPrSummary } from "../../src/core/pr-summary.ts";
import { sampleNote } from "../fixtures/note.ts";

afterEach(() => setLang("en"));

const CLAUDE = { kind: "agent", id: "claude-code", name: "Claude" } as const;
const USER = { kind: "user", id: "local", name: "local" } as const;
const AT = "2026-11-12T09:00:00.000Z" as Resolution["resolvedAt"];

interface Over { priority?: Priority; file?: string | null; paths?: string[]; by?: typeof CLAUDE | typeof USER; turns?: string[]; undoes?: Annotation }
/** A resolved note; reply null: still open. */
function note(seq: number, comment: string, reply: string | null, over: Over = {}) {
  const id = `01JD8${String(seq).padStart(21, "0")}` as Annotation["id"];
  const base = sampleNote(id);
  const annotation: Annotation = { ...base, schemaVersion: 1, seq, comment, ...(over.priority ? { priority: over.priority } : {}) };
  if (over.file) annotation.mark.anchor.sourceHint = { framework: "react", component: null, file: over.file, line: null, column: null };
  if (over.undoes) annotation.undoes = { id: over.undoes.id, resolvedAt: AT };
  const changes = over.paths?.map((path) => ({ path, op: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b" }));
  const resolution: Resolution | null = reply === null ? null : { schemaVersion: 1, annotationId: id, resolvedAt: AT, author: over.by ?? CLAUDE, reply, ...(changes ? { changes } : {}) };
  const turns = (over.turns ?? []).map((text, i) => ({ n: i + 1, author: i % 2 ? USER : CLAUDE, text })) as unknown as Turn[];
  return { annotation, resolution, turns };
}
/** The text of one note, without the title of the summary nor of its group. */
const lineOf = (comment: string, reply = "Fait.") => renderPrSummary([note(1, comment, reply)]).split("\n").find((line) => line.startsWith("- "))!;

test("the example of the issue, in French and in English", () => {
  const card = "src/components/PricingCard.tsx";
  const notes = [
    note(1, "Marge trop grande", "37 px → var(--space-4).", { priority: "polish", file: `/home/jane/site/${card}`, paths: [card] }),
    note(2, "Menu coupé sur mobile", "débordement corrigé.", { file: "src/components/Header.tsx", paths: ["src/components/Header.tsx", card] }),
    note(3, "Texte illisible.", "couleur passée à var(--ink-900). Contraste 9,1:1.", { priority: "blocker", file: `/home/jane/site/${card}`, paths: [card] }),
    note(4, "Encore ouverte", null, { priority: "blocker", file: card }),
  ];
  setLang("fr");
  assert.equal(
    renderPrSummary(notes),
    `## Corrections visuelles (3 notes)

### PricingCard.tsx
- [blocker] Texte illisible : couleur passée à var(--ink-900). Contraste 9,1:1.
- [polish] Marge trop grande : 37 px → var(--space-4).

### Header.tsx
- Menu coupé sur mobile : débordement corrigé.

Fichiers : src/components/PricingCard.tsx, src/components/Header.tsx
`,
  );
  setLang("en");
  assert.match(renderPrSummary(notes), /^## Visual fixes \(3 notes\)\n\n### PricingCard\.tsx\n- \[blocker\] Texte illisible: couleur[^]*\nFiles: src\/components\/PricingCard\.tsx, src\/components\/Header\.tsx\n$/);
});

test("without a hint: Others, last. Resolved by hand: the comment alone. Without changes: no list of files", () => {
  const text = renderPrSummary([
    note(1, "Sans composant", "Resolved by hand.", { by: USER, priority: "blocker" }),
    note(2, "Deux", "ok", { file: "a/index.tsx" }),
    note(3, "Trois", "ok", { file: "b/index.tsx", priority: "blocker" }),
  ]);
  assert.equal(text, "## Visual fixes (3 notes)\n\n### index.tsx\n- [blocker] Trois: ok\n- Deux: ok\n\n### Others\n- [blocker] Sans composant\n");
});

test("open notes, questions, requests to undo and undone fixes are left out", () => {
  const undone = note(1, "Annulée ensuite", "fait");
  const refused = note(2, "Annulation refusée", "fait");
  const asked = note(3, "Annulation demandée", "fait");
  const notes = [
    undone,
    refused,
    asked,
    note(4, "Annule la 1", "annulé", { undoes: undone.annotation, paths: ["a.ts"], file: null }),
    note(5, "Annule la 2", "un fichier a changé", { undoes: refused.annotation }),
    note(6, "Annule la 3", null, { undoes: asked.annotation }),
    note(7, "? pourquoi 37 px", "à cause de la grille"),
    note(8, "Marge", "expliquée", { turns: ["corrigé", "? pourquoi"] }),
    note(9, "Ouverte", null),
  ];
  assert.deepEqual(notesToSum(notes).map((n) => n.annotation.seq), [2, 3]);
  assert.doesNotMatch(renderPrSummary(notes), /Files|Annule|pourquoi|Ouverte/);
});

test("a note stays on one line, its comment is cut after 90 characters, and no tag gets out", () => {
  assert.equal(lineOf("Un\n\n# Titre\n- [x] deux", "a\r\nb"), "- Un # Titre - [x] deux: a b");
  const cut = lineOf(`${"mot ".repeat(40)}`, "ok");
  assert.ok(cut.startsWith("- mot mot") && cut.endsWith("mot…: ok") && cut.length < 100, cut);
  assert.equal(lineOf("<!-- x", "le `<div>` et </details>"), "- &lt;!-- x: le `<div>` et &lt;/details>");
});

test("local addresses are hidden, public ones are not", () => {
  for (const local of [
    "http://localhost:3000/prix?x=1", "localhost", "LOCALHOST:8080", "app.localhost:3000/a", "127.0.0.1:9223", "http://127.1/x", "http://2130706433/", "0.0.0.0:80", "[::1]:3000", "::1", "http://[fd00::1]/x",
    "10.1.2.3", "172.20.0.4/x", "192.168.1.20:8080/admin", "169.254.1.1", "100.100.1.2", "poste.local", "https://nas.local:5001/x", "http://devbox/x", "devbox:3000", "devbox:3000/prix", "file:///home/jane/a.html",
    "ws://localhost:1234", "https://example.com/?next=http%3A%2F%2Flocalhost%3A3000%2Fx", "https://example.com/?next=http%253A%252F%252Flocalhost%253A3000", "https://example.com/go/http%3A%2F%2Flocalhost%3A3000%2Fx", "https://example.com/?f=%2Fhome%2Fjane%2Fa", "http://jane@localhost:3000/x", "http://localhost./x",
    "devbox:22/x", "devbox:22", "jane@devbox:22/x", "127.1", "127.1:3000/a", "127.0.1:3000", "0x7f.1:3000/a", "2130706433:3000/a", "10.1:8080/a", "0:3000/a", "http://10.1/a", "fe80::1", "nas.corp:22", "http://nas.corp/x",
    "file://host.example/share/path", "FILE://host.example/a", "file:/home/jane/a", "file:\\\\host.example\\a", "smb://nas.example.com/x", "//nas.corp", "http://nas.corp", "https://10.1.2.3",
    "https://example.com/?next=/home/demo/project/a.ts", "https://example.com/?a=1&next=/home/demo/project/a.ts", "https://example.com/#/home/demo/project/a.ts", "https://example.com/#x=~/site/a", "https://example.com/?next=C:/Users/jane",
    "127.2:9/x", "127.1:1/abc", "10.1:8/a", "file:report.html", "file:../private/report.html", "file:./a/b.html", "FILE:a.html", "file:~/a.html", "file:C:/a.html", "127.2:9/123", "127.2:9/", "127.2:9/.well-known", "127.2:9/?a=1", "127.2:9?a=1", "127.2:9#a", "10.1:8/", "https://example.com/a/127.2:9/123", "https://example.com/a/127.2:9/", "https://example.com/a/127.2:9/.well-known", "https://example.com/a/127.2:9/?a=1",
    "https://example.com/guide/part:2/devbox:3000/a", "https://example.com/guide/part:2/127.2:9/x", "https://example.com/guide/part:2/intro/localhost", "https://example.com/part:2/a?next=devbox:22/x", "https://example.com/a/devbox:22/part:2",
    "https://example.com/a/127.2:9/x", "https://example.com/a/file:report.html", "https://example.org/a/devbox:3/a", "https://example.com/go/devbox:3000", "https://example.com/go/devbox:3000/",
    "https://example.com/a/devbox%3A3000/a", "https://example.com/guide/part:2/localhost:3000",
    "https://example.com/?next=localhost:3000/x", "https://example.com/?next=devbox:22/x", "https://example.com/a/127.1:3000/a", "https://example.com/a/devbox:3000/a", "https://example.com/?u=file%3A%2F%2Fhost.example%2Fshare",
  ]) assert.equal(lineOf(`Voir ${local}, puis`), "- Voir …, puis: Fait.", local);
  for (const open of ["https://markspot.app", "https://example.com/", "(https://example.com)", "[docs](https://example.com)", "wss://api.example.com", "https://example.com?a=1", "http://example.com:8080", "//cdn.example.com", "https://example.com/a/b?c=d#e", "https://example.com/a%20b/c?q=%C3%A9t%C3%A9", "http://example.com:8080/a/b", "https://localhost.example.com/x", "8.8.8.8", "172.32.0.1", ".env.local", "z-index:1000", "width:300px", "9,1:1", "16:9", "Card.tsx:1200", "//cdn.example.com/a/b.js", "https://example.com/?a=1/2", "https://example.com/#/tarifs",
    "opacity:1", "aspect-ratio:16/9", "grid-area:1/2/3", "10.5:1", "10.1:1", "127.1 px", "127.1px", "10.1/2", "0:30", "12:30", "ligne:12", "Card.test.tsx:12", "nav.home", "@scope/pkg:12",
    "https://example.org/guide/part:2", "https://example.org/guide/part:2/", "https://example.org/guide/part:2/intro", "https://example.org/guide/part:2/intro/step:3/a?x=1", "https://example.org/guide/part:12/intro", "https://example.org/guide/page:1234/", "10.5:1 ?", "4.5:1/", "(10.5:1)", "https://example.org/wiki/item:1234?x=1", "https://example.org/a/urn:isbn:0451450523", "4.5:1/x", "9,1:1/x", "file: report.html", "profile:report.html", "le file:"])
    assert.equal(lineOf(`Voir ${open} puis`), `- Voir ${open} puis: Fait.`, open);
});

test("absolute paths are hidden down to the file name, relative ones are not", () => {
  for (const [path, shown] of [
    ["/home/jane/site/src/a.tsx", "a.tsx"], ["/home/jane/site/src/a.tsx:12:3", "a.tsx:12:3"], ["/home/jane", "…"], ["/home/jane.doe", "…"], ["/Users/jane/", "…"], ["~/site/a.tsx", "a.tsx"], ["~/a.tsx", "a.tsx"], ["C:\\a.tsx", "a.tsx"], ["\\\\nas.corp", "…"], ["~jane/site", "…"],
    ["C:\\Users\\jane\\a.tsx", "a.tsx"], ["c:/Users/jane", "…"], ["\\\\serveur\\partage\\a.tsx", "a.tsx"], ["\\\\serveur", "…"], ["`/Users/Jane Doe/mon site/a.tsx`", "`a.tsx`"], ["(/srv/app/a.tsx)", "(a.tsx)"],
    ["**/home/jane/a.tsx**", "**a.tsx**"], ["src=/home/jane/x", "src=…"], ["src/a.tsx,/home/jane/b.tsx", "src/a.tsx,b.tsx"],
    ["@/home/jane/a.tsx", "@a.tsx"], ["(ici)/home/jane/a.tsx", "(ici)a.tsx"], ["/home/jane/Mon Site/src/a.tsx", "a.tsx"], ["C:\\Users\\jane\\mes documents\\a.tsx", "a.tsx"], ["https://example.com/a C:\\Users\\jane\\a.tsx", "https://example.com/a a.tsx"], ["/prix Mon /home/jane/a.tsx", "/prix Mon a.tsx"], ["/home/jane/site. Page src/b.tsx", "…. Page src/b.tsx"],
  ] as const) assert.equal(lineOf(`Voir ${path} puis`), `- Voir ${shown} puis: Fait.`, path);
  for (const kept of ["src/a.tsx", "./a/b", "../a/b", "1/2", "et/ou/non", "/prix", "@/components/Card.tsx", "app/(shop)/[id]/page.tsx", "src/**/a.tsx", "a / b"]) assert.equal(lineOf(`Voir ${kept} puis`), `- Voir ${kept} puis: Fait.`, kept);
});

test("a value announced as a secret is hidden whole, before the cut, in the comment and in the reply", () => {
  for (const [secret, shown] of [
    ["Bearer abcdefghijklmnop", "Bearer …"], ["bearer: abcdefgh", "bearer: …"], ["Authorization: Bearer abcdefghij", "Authorization: …"], ["Authorization: Basic abcdefgh", "Authorization: …"], ['Bearer "abc def"', "Bearer …"],
    ['password="correct horse battery"', "password=…"], ["password = 'it\\'s my horse'", "password = …"], ['{"db_password":"a\\"b horse","x":1}', '{"db_password":…,"x":1}'], ['{\\"token\\":\\"a horse\\"}', '{\\"token\\":…}'],
    ["`password: a horse`", "`password: …`"], ["mot de passe : « a horse »", "mot de passe : …"], ["**password:** “a horse”", "**password:** …"], ["clé d'API : horse", "clé d'API : …"], ["DB_PASS=a,horse", "DB_PASS=…"], ["password=a{ho<rse", "password=…"],
    ['--password "a horse"', "--password …"], ["--token horse", "--token …"],
  ] as const) {
    const masked = shown.replace("…", "[masqué]");
    assert.equal(lineOf(`Voir ${secret} puis`), `- Voir ${masked} puis: Fait.`, secret);
    assert.equal(lineOf("Voir", `Mis ${secret} ici`), `- Voir: Mis ${masked} ici`, secret);
    // The cut of the comment falls inside the value.
    assert.doesNotMatch(lineOf(`${"mot ".repeat(18)}${secret} puis`), /horse|abcd/, secret);
  }
  // The whole header, whatever its scheme and however many parameters it has.
  for (const header of [
    "Authorization: Bot abcdefghij", "authorization: Token abcdefghij", "Authorization: AWS4-HMAC-SHA256 Credential=abcd/horse, SignedHeaders=horse, Signature=abcd", "Authorization = Bot abcdefghij", "**Authorization:** Bot abcdefghij",
    'Authorization: Digest username="abcd", realm="a horse", nonce="abcd", response="horse"', "Authorization: Digest username=abcd, response=horse", "Proxy-Authorization: Custom abcd horse=abcd", 'Authorization: Bot "abcd horse"',
    'Authorization: Digest username="x", response = "abcd horse"', 'Authorization: Digest username = "abcd", realm="horse", response="abcd"', "Authorization: Digest username = abcd, response = horse", "Authorization: My.Scheme abcdhorse", "Authorization: v1.Scheme-2 abcd.horse",
    'Authorization: Digest username="x" ; response="horse"', "Authorization: Digest username=x,\tresponse =\thorse", "Authorization: Custom abcd key: 'horse'", 'Authorization: Digest qop=auth, response="abcd horse', 'Authorization: Custom abcd "horse', "Authorization: Custom abcd “horse",
    "Authorization: Negotiate abcdhorse", "Authorization: abcdhorse", "Authorization: Custom+Scheme abcdhorse", "Authorization: 1Scheme abcdhorse", "Authorization: Sch:eme/2 abcdhorse", "Authorization: !#$%&^|~ abcdhorse", "Authorization: a'b abcdhorse", "Authorization: Schéma abcdhorse", "-H 'Authorization: Bot abcd.horse'", '"Authorization": "Bot abcd horse"',
  ]) {
    for (const text of [lineOf(`Voir ${header}\nensuite`), lineOf("Voir", `Mis ${header}\nensuite`), lineOf(`${"mot ".repeat(15)}${header}`)]) assert.doesNotMatch(text, /horse|abcd/, header);
    assert.match(lineOf("Voir", `Mis ${header}\nensuite`), /\[masqué\].*ensuite$/, header);
  }
  assert.equal(lineOf("Voir Authorization: Bot abcdefghij, c'est faux"), "- Voir Authorization: [masqué], c'est faux: Fait.");
  assert.equal(lineOf("Voir Authorization: Bot abcdefghij puis"), "- Voir Authorization: [masqué] puis: Fait.");
  assert.equal(lineOf("Voir", 'Mis Authorization: Digest username="a b", response="c d" puis'), "- Voir: Mis Authorization: [masqué] puis");
  assert.equal(lineOf('Mis password="correct horse', "battery"), "- Mis password=[masqué]: battery", "a quote that never closes: up to the end of the line");
  for (const kept of ["Le mot de passe est trop petit", "le champ password déborde", "le bearer token manque"]) assert.equal(lineOf(kept), `- ${kept}: Fait.`);
});

test("a cookie, the password of curl and a value between backticks are hidden, the words around them are not", () => {
  for (const [secret, shown] of [
    ["Cookie: session=horse", "Cookie: …"], ["Cookie: a=horse; b=horse;c=horse", "Cookie: …"], ["Set-Cookie: sid=horse; HttpOnly", "Set-Cookie: …; HttpOnly"], ["curl -H 'Cookie: a=horse; b=horse' x", "curl -H 'Cookie: …' x"],
    ['{"cookie":"a=horse; b=a horse","x":1}', '{"cookie":…,"x":1}'], ['document.cookie = "a=horse"', "document.cookie = …"], ['Cookie: p={"t":"horse"}; b=horse', "Cookie: …"], ["**Cookie:** a=horse", "**Cookie:** …"],
    ["STRIPE_KEY=horse", "STRIPE_KEY=…"], ["STRIPE_KEY='a horse' npm start", "STRIPE_KEY=… npm start"], ["`STRIPE_KEY=horse`", "`STRIPE_KEY=…`"], ['{"STRIPE_KEY": "horse"}', '{"STRIPE_KEY": …}'],
    ["curl -u nom:horse", "curl -u …"], ["`curl -s -u nom:horse https://example.com`", "`curl -s -u … https://example.com`"], ["curl -su 'nom:a horse'", "curl -su …"], ["curl --user=nom:horse", "curl --user=…"], ["curl https://example.com \\\n  -u nom:horse", "curl https://example.com \\ -u …"], ["curl -unom:horse", "curl -u…"], ["curl -u horse:", "curl -u …"],
    ["the password is `horse`", "the password is …"], ["the API key is now `a horse`", "the API key is now …"], ["le mot de passe est : `horse`", "le mot de passe est : …"], ["the access token is ``horse``", "the access token is …"],
  ] as const) {
    const masked = shown.replace("…", "[masqué]");
    assert.equal(lineOf("Voir", `Mis ${secret} ici`), `- Voir: Mis ${masked} ici`, secret);
    assert.equal(lineOf("Voir", `Mis ${masked} ici`), `- Voir: Mis ${masked} ici`, "cleaning twice changes nothing");
  }
  for (const kept of [
    "the password is too short", "password reset", "the password is `required`", "le mot de passe est `null`", "the token is `--space-4`", "the token is `var(--ink-900)`", "the secret is out", "the password field is `<input>`",
    "Cookie: le bandeau déborde", "cookie: SameSite=Lax manque", "the cookie banner", "docker run -u 1000:1000 app", "docker run --user app:app x", "curl -u nom", "curl puis z-index:1000", "PRIMARY_KEY=id", "CACHE_KEY=menu", "STRIPE_KEY manque",
  ]) assert.equal(lineOf("Voir", kept), `- Voir: ${kept}`);
});

test("a machine named after ssh, a home folder with a space and a path stuck to an option are hidden", () => {
  for (const [text, shown] of [
    ["ssh root@vps4", "ssh …"], ["ssh -p 22 -i key root@vps4", "ssh -p 22 -i key …"], ["`ssh root@vps4`", "`ssh …`"], ["sftp jane@nas", "sftp …"], ["ssh-copy-id root@vps4", "ssh-copy-id …"],
    ["/Users/Jane Doe", "…"], ["/Users/Jane Van Doe", "…"], ["C:\\Users\\Jane Doe", "…"], ["(/home/Jane Doe)", "(…)"], ["/Users/Jane Doe/site/a.tsx", "a.tsx"], ["/Users/Jane Doe. Page", "…. Page"], ["/Users/Jane. Page", "…. Page"],
    ["-I/home/jane/include", "-I…"], ["-L/usr/local/lib", "-L…"], ["gcc -isystem/home/jane/a.h", "gcc -isystema.h"],
    ["jane@config.local", "…"], ["config.local:3000", "…"], ["http://config.local", "…"], ["config.local/admin", "…"], ["nas.internal", "…"], ["my-config.local", "…"],
  ] as const) {
    assert.equal(lineOf(`Voir ${text} puis`), `- Voir ${shown} puis: Fait.`, text);
    assert.equal(lineOf(`Voir ${shown} puis`), `- Voir ${shown} puis: Fait.`, "cleaning twice changes nothing");
  }
  for (const kept of ["config.local", "self.internal", "this.state.local", "config.local: true", "config.local.ts", "ssh root@vps4.example.com", "react@next", "ssh puis react@next", "icon@2x", "app-I/home/a", "text-sm/var/a", "/Users Jane Doe"])
    assert.equal(lineOf(`Voir ${kept} puis`), `- Voir ${kept} puis: Fait.`, kept);
  assert.equal(lineOf("Voir", "Dans /Users/jane Header déborde"), "- Voir: Dans … Header déborde");
});

test("whatever surrounds them, no local address, absolute path nor secret gets out", () => {
  const seed = Number(process.env.MARKSPOT_FUZZ_SEED ?? 143);
  let state = seed;
  // mulberry32
  const int = (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n);
  };
  const pick = <T>(all: readonly T[]): T => all[int(all.length)]!;
  // Each leak, and the part of it that must never be read.
  const leaks: Array<() => [string, string]> = [
    () => [`${pick(["http://", "https://", "ws://", ""])}${pick(["localhost", "zurg.localhost", "127.0.0.1", "0.0.0.0", "[::1]", "10.20.30.40", "192.168.7.9", "zurg.local"])}${pick(["", ":3000", ":8080/zurg/x?y=1", "/zurg"])}`, "zurg|localhost|127\\.0|0\\.0\\.0|::1|10\\.20|192\\.168"],
    () => [`${pick(["http://zurg", "file:///zurg/zurg", "http://zurg:3000/x", "file://zurg.example/zurg", "file:/zurg/zurg", "zurg:22/zurg", "me@zurg:22/zurg"])}`, "zurg"],
    () => [`${pick(["127.1", "127.0.1", "0x7f.1", "2130706433", "10.1"])}${pick([":3000", ":80/zurg", ":8080/a", ":9/zurg", ":9/", ":9/123", ":9/.zurg", ":9/?zurg=1"])}`, "zurg|127\\.|0x7f|2130706433|10\\.1"],
    () => [`https://example.com/${pick(["?next=", "?a=1&next=", "#", "#x="])}${pick(["/home/zurg/a.ts", "~/zurg/a", "C:/zurg/a", "127.1:3000/zurg", "zurg:22/x", "file://zurg.example/a", "%2Fhome%2Fzurg%2Fa", "%252Fhome%252Fzurg"])}`, "zurg"],
    () => [`file:${pick(["zurg.html", "../zurg/a.html", "./zurg", "zurg/zurg.html"])}`, "zurg"],
    () => [`Authorization: ${pick(["Bot", "Digest", "Token", "Custom-Scheme", "My.Scheme", "Custom+Scheme", "1Scheme", "a|b~c", "x/y:z"])} ${pick(["zurgzurg", "username=\"zurg\", response=\"a zurg\"", "a=zurg, b=zurg", "username = \"zurg\", response = \"a zurg\"", "a = zurg, b = zurg", "x=1 ; b=\"a zurg\""])}`, "zurg"],
    () => [`${pick(["Cookie: ", "Set-Cookie: ", "cookie = "])}${pick(["a=zurg", "a=zurg; b=zurg", "a.b-c=zurg;d=zurg"])}`, "zurg"],
    () => [`curl ${pick(["", "-s ", "https://example.com/a "])}${pick(["-u ", "--user ", "--user=", "-su "])}${pick(["me:zurg", "'me:a zurg'", "\"me:zurg\"", "zurg:"])}`, "zurg"],
    () => [`${pick(["ssh ", "ssh -p 22 ", "sftp "])}me@zurg`, "zurg"],
    () => [`-${pick(["I", "L", "isystem"])}/home/zurg/include`, "zurg"],
    () => [`${pick(["/Users/", "/home/", "C:\\Users\\"])}Jane Zurg`, "zurg"],
    // In double quotes the secret can hold spaces, letters only.
    () => [`${pick(["password=", "password: ", "api_key = ", "Bearer ", "\"token\": ", "--secret ", "Authorization: Bearer "])}${pick(["\"abc zurg zurg\"", "“abc zurg”", "zurgzurgzurg", "zurg,zurg", "zurg{zurg"])}`, "zurg"],
    () => [`${pick(["/home/zurg", "/Users/zurg", "/var/zurg/zurg", "~/zurg", "C:\\Users\\zurg", "d:/zurg", "\\\\zurg\\part"])}${pick(["", "/src/a.tsx", "/src/", "/b.css:12"])}`, "zurg"],
    () => pick([
      [`ghp_${"Zz9".repeat(12)}`, "ghp_|Zz9Z"],
      [`sk-ant-${"Zz9".repeat(12)}`, "Zz9Z"],
      [`AKIA${"Z9".repeat(8)}`, "AKIA"],
      ["password=Zz9Zz9Zz9", "Zz9Z"],
      ["Bearer Zz9Zz9Zz9Zz9", "Zz9Z"],
      ["https://example.com/cb?token=Zz9Zz9Zz9", "Zz9Z"],
    ] as Array<[string, string]>),
  ];
  const before = ["", " ", "\n", "(", "« ", "\"", "'", "`", ", ", ": ", "=", "**", "<", "\t", "\u2028"];
  const after = ["", " ", "\n", ")", " »", "\"", "'", "`", ", ", ".", ". ", "**", ">", "…"];
  const words = ["le bouton", "déborde", "src/a.tsx", "à 90 px", "var(--x)", "<b>", "c'est", "`code`", "3/4", "https://example.com/a"];
  for (let run = 0; run < 5_000; run++) {
    const [leak, never] = pick(leaks)();
    // Up to the cut of the comment, at 90 characters, and past it.
    let text = "";
    while (text.length < int(130)) text += `${pick(words)} `;
    text += `${pick(before)}${leak}${pick(after)}${int(2) ? ` ${pick(words)}` : ""}`;
    for (const summary of [renderPrSummary([note(1, `x ${text}`, "ok")]), renderPrSummary([note(1, "x", text)])]) {
      assert.doesNotMatch(summary, new RegExp(never, "i"), `seed ${seed}, run ${run}: ${JSON.stringify(text)}`);
    }
  }
});

test("a long hostile text is read quickly", () => {
  for (const piece of ["https://a.b/?x=", "https://a.b/#%25", "password=\"a", "Bearer ", "'token", "/a A/", "C:\\a b", "'file:/", "fe80:", "127.1.", "a@", "(a", "Authorization: a ", "Authorization: a=", "Authorization: a = ", "Authorization: a ' ", "authorization: a; b=\"", "1.1:1/1 ", "https://a.b/c:1/d:22/", "authorization: a, ", "file:", "'file:a ", "1.1:1/", "cookie: a=", "cookie: \"a=", "a=b;", "cookie:", "curl ", "curl -u ", "-u a", "A_KEY", "A_KEY=", "A_KEY='a ", "password is `", "ssh ", "ssh -a ", "-a a ", "ssh a@", "/Users/Jane Doe ", "/Users/J", " Doe", "-I/home/", "self.", "self.local.", "a.internal/"]) {
    const start = performance.now();
    lineOf(piece.repeat(4000 / piece.length), piece.repeat(4000 / piece.length));
    const ms = performance.now() - start;
    assert.ok(ms < 2000, `${piece}: ${ms} ms`);
  }
});

test("the names of the components and of the files are cleaned too", () => {
  const text = renderPrSummary([note(1, "x", "y", { file: "/home/jane/10.0.0.1", paths: [`src/ghp_${"a1B".repeat(12)}.ts`, "app/(shop)/[id]/page.tsx"] })]);
  assert.doesNotMatch(text, /10\.0|ghp_|jane/);
  assert.match(text, /, app\/\(shop\)\/\[id\]\/page\.tsx\n$/);
});

test("a long run of the same sign in a text does not hold the page up", () => {
  // Quadratic or worse before: over 5 s for some of them. The limit is wide for a busy computer.
  for (const piece of [" ", "\t", "\n", " \n", ".", ":", ")", "`", "a` ", "-", "ssh ", "ssh -a ", "authorization: a ", "authorization: ", "\"", "'", "/a ", "curl -u "]) {
    const { user, system } = process.cpuUsage();
    const summary = lineOf("Marge", `x${piece.repeat(32_000 / piece.length)}x`);
    const used = process.cpuUsage({ user, system });
    assert.ok(summary.length > 0);
    assert.ok((used.user + used.system) / 1000 < 2000, `${JSON.stringify(piece)}: ${Math.round((used.user + used.system) / 1000)} ms`);
  }
});

test("a line break and an indentation do not show the secret that follows, nor a backslash a tag", () => {
  assert.doesNotMatch(lineOf("a", '"bearer\n    token abc123XYZ987"'), /abc123/);
  assert.doesNotMatch(lineOf("a", "`--token\n   -Zx81kd9`"), /Zx81/);
  assert.doesNotMatch(lineOf("a", "127.1\n\n\npx"), /127/);
  for (const text of ["\\``a`<b>`", "\\`<b>`", "``<b>`"]) assert.doesNotMatch(lineOf("a", text), /<b>/, text);
  assert.match(lineOf("a", "`<b>` ``<i>``"), /`<b>` ``<i>``/);
});
