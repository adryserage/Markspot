import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { marked } from "marked";
import { setLang, t } from "../../src/core/i18n.ts";
import { MAX_URL, issueUrl, parseTracker, siteKey, trackerText, type Tracker } from "../../src/core/issue.ts";
import { CLAUDE_CODE, UNSIGNED_ID, type Annotation, type Author } from "../../src/core/model.ts";
import type { StyleOrigin } from "../../src/core/style-origin.ts";
import { sampleNote } from "../fixtures/note.ts";

afterEach(() => setLang("en"));

const GITHUB: Tracker = { kind: "github", repo: "acme/site" };
const LINEAR: Tracker = { kind: "linear", team: "ENG" };
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const UNSIGNED: Author = { kind: "agent", id: UNSIGNED_ID, name: "unknown" };

function note(change: (note: Annotation) => void = () => {}): Annotation {
  const made = { ...sampleNote("01ARZ3NDEKTSV4RRFFQ69G5FAV"), schemaVersion: 1, seq: 1 } as Annotation;
  made.page.url = "https://staging.example.com/pricing" as Annotation["page"]["url"];
  made.comment = "Unreadable text on the button";
  made.mark.anchor.selector = ".pricing-card > button.cta";
  Object.assign(made.mark.anchor.styles, { color: "#9ab", "background-color": "#cde" });
  made.mark.anchor.sourceHint = { framework: "react", component: "PricingCard", file: "src/components/PricingCard.tsx", line: 12, column: 3 };
  change(made);
  return made;
}
const origin = (over: Partial<StyleOrigin> = {}): StyleOrigin => ({ property: "color", name: "color", value: "var(--muted)", selector: ".cta", file: "src/cta.css", chain: ["--muted → #9ab"], ...over });

function read(annotation: Annotation, { tracker = GITHUB, image = false } = {}) {
  const url = new URL(issueUrl(tracker, annotation, { image }));
  return { title: url.searchParams.get("title")!, body: url.searchParams.get(tracker.kind === "github" ? "body" : "description")! };
}
/** The Markdown outside the code, as rendered: where a mention, a link or an image would work. */
const outsideCode = (body: string) => (marked.parse(body) as string).replace(/<code>[^]*?<\/code>/g, "");

test("a note becomes a filled GitHub issue", () => {
  const url = new URL(issueUrl(GITHUB, note((n) => (n.mark.anchor.styleOrigins = [origin()])), { image: true }));
  assert.equal(url.origin + url.pathname, "https://github.com/acme/site/issues/new");
  assert.deepEqual([...url.searchParams.keys()], ["title", "body"]);
  assert.equal(url.searchParams.get("title"), "Unreadable text on the button");
  assert.equal(
    url.searchParams.get("body"),
    [
      "Unreadable text on the button",
      "",
      "- Page: `https://staging.example.com/pricing`",
      "- Element: `.pricing-card > button.cta`",
      "- Component: `PricingCard` (`src/components/PricingCard.tsx:12`)",
      "- Styles: `color: #9ab; background-color: #cde`",
      `- ${t("copy.styleOrigins")}`,
      '  - `color: written "color: var(--muted)", class "cta", file "src/cta.css", chain "--muted → #9ab"`',
      "",
      "[Paste the screenshot here: it is in your clipboard]",
    ].join("\n"),
  );
});

test("the same note becomes a filled Linear ticket, in French", () => {
  setLang("fr");
  const url = new URL(issueUrl(LINEAR, note(), { image: true }));
  assert.equal(url.origin + url.pathname, "https://linear.app/team/ENG/new");
  assert.deepEqual([...url.searchParams.keys()], ["title", "description"]);
  const body = url.searchParams.get("description")!;
  assert.match(body, /^- Page : `https:\/\/staging\.example\.com\/pricing`$/m);
  assert.match(body, /^\[Colle ici la capture : elle est dans ton presse-papiers\]$/m);
});

test("the paste line is there only with an image in the clipboard", () => {
  assert.ok(read(note(), { image: true }).body.includes(t("issue.paste")));
  assert.ok(!read(note()).body.includes(t("issue.paste")));
});

test("parseTracker reads a repository or a Linear team, and trackerText gives it back", () => {
  const good: Array<[string, Tracker]> = [
    ["acme/site", GITHUB],
    ["  acme/site ", GITHUB],
    ["https://github.com/acme/site", GITHUB],
    ["https://github.com/acme/site.git", GITHUB],
    ["https://github.com/acme/site/issues?q=is%3Aopen#top", GITHUB],
    ["acme/.github", { kind: "github", repo: "acme/.github" }],
    ["https://linear.app/acme/team/ENG/active", LINEAR],
    ["https://linear.app/team/ENG/new", LINEAR],
    ["https://linear.app/team/ENG", LINEAR],
  ];
  for (const [text, tracker] of good) {
    assert.deepEqual(parseTracker(text), tracker, text);
    assert.deepEqual(parseTracker(trackerText(tracker)), tracker);
  }
});

test("parseTracker refuses any other destination", () => {
  const bad = [
    "", " ", "acme", "acme/", "/site", "acme/..", "acme/.", "../site", "acme/.git", "acme/site/issues", "acme/si te", "acme/site?x=1", "acme/site#x", "acme/site\nx",
    "javascript:alert(1)", "javascript:a/b", "data:text/html,x", "//evil.test/a", "http://github.com/acme/site", "https://github.com/acme", "https://github.com/acme/..",
    "https://github.com.evil.test/acme/site", "https://evil.test/acme/site", "https://user:pw@github.com/acme/site", "https://github.com@evil.test/acme/site", "https://github.com/acme/site x",
    "https://linear.app/acme", "https://linear.app/acme/team/", "https://linear.app/acme/team/../x", "https://linear.app.evil.test/acme/team/ENG", "https://u:p@linear.app/acme/team/ENG",
    null, undefined, 3, {}, ["acme/site"],
  ];
  for (const text of bad) assert.equal(parseTracker(text), null, String(text));
});

/** Every field that the page writes. */
const PAGE_FIELDS: Record<string, (n: Annotation, text: string) => void> = {
  url: (n, text) => (n.page.url = text as Annotation["page"]["url"]),
  selector: (n, text) => (n.mark.anchor.selector = text),
  component: (n, text) => (n.mark.anchor.sourceHint!.component = text),
  file: (n, text) => (n.mark.anchor.sourceHint!.file = text),
  style: (n, text) => (n.mark.anchor.styles.color = text),
  "origin name": (n, text) => (n.mark.anchor.styleOrigins = [origin({ name: text })]),
  "origin value": (n, text) => (n.mark.anchor.styleOrigins = [origin({ value: text })]),
  "origin selector": (n, text) => (n.mark.anchor.styleOrigins = [origin({ selector: text })]),
  "origin file": (n, text) => (n.mark.anchor.styleOrigins = [origin({ file: text })]),
  "origin chain": (n, text) => (n.mark.anchor.styleOrigins = [origin({ chain: [text] })]),
};
const ATTACKS = ["@octocat", "[x](https://evil.test)", "![x](https://evil.test/a.png)", "<img src=//evil.test>", "`@octocat`", "``` @octocat", "a\n\n@octocat\n# T", "a\r\n![x](//evil.test)", "a\u2028@octocat", "https://evil.test", "--> </pre> @octocat", "\u202e@octocat"];
const ACTIVE = /@octocat|evil\.test|<img|<a |\u202e/;

test("the check of what works outside the code sees each attack left bare", () => {
  for (const attack of ["@octocat", "[x](https://evil.test)", "![x](https://evil.test/a.png)", "<img src=//evil.test>"]) assert.match(outsideCode(attack), ACTIVE);
});

test("nothing the page writes can mention, link or show an image, whatever the field", () => {
  for (const [field, set] of Object.entries(PAGE_FIELDS)) {
    for (const attack of ATTACKS) {
      const plain = outsideCode(read(note((n) => set(n, "x"))).body);
      const { title, body } = read(note((n) => set(n, attack)));
      assert.equal(outsideCode(body), plain, `${field}: ${attack}\n${body}`);
      assert.ok(/octocat|evil/.test(body), `${field}: ${attack} is in the body`);
      assert.equal(title, "Unreadable text on the button");
    }
  }
});

test("an HTML tag or comment left open by the person does not free what the page wrote", () => {
  for (const open of ["see <pre>", "see <!--", "<details><summary>", "<pre>\n", "a\n<!--", "```", "~~~", "a `b"]) {
    const { body } = read(note((n) => { n.comment = open; n.mark.anchor.selector = "@octocat ![x](https://evil.test)"; }));
    assert.doesNotMatch(outsideCode(body), ACTIVE, `${open}\n${body}`);
    assert.ok(!body.includes("<pre>") && !body.includes("<!--"));
  }
});

test("the comment of an agent, or of an unsigned note, stays in its code and says who wrote it", () => {
  for (const author of [CLAUDE_CODE, UNSIGNED, { ...CLAUDE_CODE, name: "@octocat ![x](https://evil.test)" }]) {
    for (const attack of ATTACKS) {
      const { title, body } = read(note((n) => { n.author = author; n.comment = attack; }));
      assert.doesNotMatch(outsideCode(body), ACTIVE, body);
      assert.doesNotMatch(title, /@\w|[\n`]/);
    }
  }
  assert.match(read(note((n) => (n.author = CLAUDE_CODE))).body, /^From `Claude Code`\n\n`Unreadable text on the button`\n/);
});

test("the title of an agent's note is its first line only", () => {
  for (const line of ["\n", "\r\n", "\u2028"]) {
    const { title, body } = read(note((n) => { n.author = UNSIGNED; n.comment = `${line}Ask @octocat${line}Second line`; }));
    assert.equal(title, "Ask @\u200boctocat");
    assert.ok(body.includes("`Ask @octocat Second line`"));
  }
});

test("the person's own comment keeps its lines, and its first line is the title", () => {
  const { title, body } = read(note((n) => (n.comment = "\n  Too   pale\n\n- see @marie\n")));
  assert.equal(title, "Too pale");
  assert.ok(body.startsWith("Too   pale\n\n- see @marie\n\n- Page:"), body);
});

test("a secret is masked in the title, the comment and every field of the page", () => {
  for (const author of [note().author, CLAUDE_CODE]) {
    const { title, body } = read(note((n) => { n.author = author; n.comment = `Key ${TOKEN} shown`; }));
    assert.equal(title, "Key [masqué] shown");
    assert.ok(body.includes("Key [masqué] shown"));
  }
  for (const [field, set] of Object.entries(PAGE_FIELDS)) {
    const { body } = read(note((n) => set(n, `x ${TOKEN}`)));
    assert.ok(!body.includes("ghp_") && body.includes("[masqué]"), field);
  }
});

test("a cut never leaves the start of a secret", () => {
  for (let before = 0; before < 6000; before += 7) {
    const url = decodeURIComponent(issueUrl(GITHUB, note((n) => { n.comment = `${"x".repeat(before)} ${TOKEN}`; n.mark.anchor.selector = `${"y".repeat(before)} ${TOKEN}`; }), { image: true }));
    assert.ok(!url.includes("ghp_"), `after ${before} characters`);
  }
});

test("the personal folder of a path does not leave, a folder of the site does", () => {
  const paths = [
    ["/home/marie/site/a.tsx", "~/site/a.tsx"],
    ["/Users/marie/site/a.tsx", "~/site/a.tsx"],
    ["C:\\Users\\marie\\site\\a.tsx", "~/site\\a.tsx"],
    ["C:/Users/marie/site/a.tsx", "~/site/a.tsx"],
    ["file:///home/marie/a.html", "~/a.html"],
    ["file:///C:/Users/marie/a.html", "~/a.html"],
    ["/@fs/home/marie/a.css", "~/a.css"],
    ["/@fs/C:/Users/marie/a.css", "~/a.css"],
    ["http://localhost:5173/@fs/Users/marie/a.css", "~/a.css"],
    ["/mnt/c/Users/marie/a.css", "~/a.css"],
    ["\\\\wsl$\\Ubuntu\\home\\marie\\a.css", "~/a.css"],
    ["C:\\USERS\\marie\\a.tsx", "~/a.tsx"],
    ["c:/users/Marie Curie/a.tsx", "~/a.tsx"],
    ["file:///C:/USERS/marie/a.html", "~/a.html"],
    ["file://localhost/home/marie/a.html", "~/a.html"],
    ["file://localhost/C:/Users/marie/a.html", "~/a.html"],
    ["file://127.0.0.1/Users/marie/a.html", "~/a.html"],
    ["file:/home/marie/a.html", "~/a.html"],
    ["file://wsl.localhost/Ubuntu/home/marie/a.html", "~/a.html"],
    ["file://nas/Users/marie/a.html", "~/a.html"],
    ["\\\\nas\\Users\\marie\\a.css", "~/a.css"],
    ["//wsl$/Ubuntu/home/marie/a.css", "~/a.css"],
    ["/mnt/c/USERS/marie/a.css", "~/a.css"],
    ["/var/home/marie/a.css", "~/a.css"],
    ["/c/Users/marie/a.css", "~/a.css"],
    ["/Users/O'Neil/project/a.tsx", "~/project/a.tsx"],
    ["/home/O'Neil/a.tsx", "~/a.tsx"],
    ["C:\\Users\\O'Neil\\a.tsx", "~/a.tsx"],
    ["file:///Users/O'Neil/a.html", "~/a.html"],
    ["file:///C:/Users/O'Neil/a.html", "~/a.html"],
    ["/@fs/Users/O'Neil/a.css", "~/a.css"],
    ["/Users/O'Neil", "~/"],
    ["C:\\Users\\Marie O'Neil", "~/"],
    [`/home/${"n".repeat(300)}/a.tsx`, "~/a.tsx"],
    [`C:\\Users\\${"n".repeat(300)}\\a.tsx`, "~/a.tsx"],
    [`file:///Users/${"n".repeat(300)}/a.html`, "~/a.html"],
    ['/Users/a"b`c<d>e|f:g/a.tsx', "~/a.tsx"],
    ["https://example.com/users/marie/a", "https://example.com/users/marie/a"],
    ["https://home/users/marie/a", "https://home/users/marie/a"],
    ["https://example.com/mnt/c/users/a/b", "https://example.com/mnt/c/users/a/b"],
    ["src/home/hero/a.tsx", "src/home/hero/a.tsx"],
    ["https://example.com/home/offers/a", "https://example.com/home/offers/a"],
  ] as const;
  for (const [path, expected] of paths) {
    for (const field of ["url", "file"]) {
      const { body } = read(note((n) => PAGE_FIELDS[field]!(n, path)));
      assert.ok(body.includes(`\`${expected}${field === "file" ? ":12" : ""}\``), `${field}: ${path}\n${body}`);
    }
    assert.ok(read(note((n) => PAGE_FIELDS["origin file"]!(n, path))).body.includes(`file ${JSON.stringify(expected)}`), path);
  }
});

test("the personal folder does not leave in another text of the page, nor in an agent's comment", () => {
  for (const path of ["file:///home/marie/a.png", "C:\\USERS\\marie\\a.png", "file://localhost/home/marie", "file:///Users/O'Marie/a.png", "C:\\Users\\O'Marie\\a.png", `C:\\Users\\${"marie".repeat(40)}\\a.png`]) {
    for (const set of [...Object.entries(PAGE_FIELDS).filter(([name]) => name !== "url").map(([, set]) => set), (n: Annotation, text: string) => { n.author = CLAUDE_CODE; n.comment = text; }]) {
      const { title, body } = read(note((n) => set(n, `url("${path}")`)));
      assert.ok(!/marie/i.test(title + body), `${path}\n${body}`);
    }
  }
});

test("the personal folder of a path alone does not leave in an agent's comment nor in its name", () => {
  const texts = [
    ["/home/bob/proj/App.tsx", "~/proj/App.tsx"],
    ["see /Users/alice/x", "see ~/x"],
    ["from /home/bob/a to /Users/alice/b", "from ~/a to ~/b"],
    ["from /home/bob to /Users/alice/b", "from ~/ ~/b"],
    ["/home/bob,/home/alice/b", "~/,~/b"],
    ["/home/bob (/home/alice/b)", "~/ (~/b)"],
    ["/home/bob -I/home/alice/b", "~/ -I~/b"],
    ["C:\\Users\\bob, /home/alice/b", "~/, ~/b"],
    ["C:\\Users\\bob,/home/alice/b", "~/,~/b"],
    ["C:\\Users\\bob and /mnt/c/Users/alice/b", "~/ ~/b"],
    ["/home/bob/home/a", "~/home/a"],
    ["(/home/bob)", "(~/)"],
    ["src=/home/bob/a", "src=~/a"],
    ["-I/home/bob/i", "-I~/i"],
    ["h:/home/bob/a", "~/a"],
    ["host:/home/bob/a", "host:~/a"],
    ["/home/bob/proj:/home/alice/b", "~/proj:~/b"],
    ["vscode://file/home/bob/a.tsx:3", "vscode://file~/a.tsx:3"],
    ["/var/home/bob/a", "~/a"],
    ["//home//bob//a", "~/a"],
    ["/Users/Bob Doe/a", "~/a"],
    ["file:///home/bob/a", "~/a"],
    ["/Users/Bob Doe", "~/"],
    ["/home/Bob Doe is broken", "~/"],
    ["see /Users/Bob J. Doe, then the header", "see ~/, then the header"],
    ["/Users/Bob van der Doe", "~/"],
    ["/Users/Bob d'Oe.", "~/."],
    ["C:\\Users\\Bob Doe", "~/"],
    ["file:///Users/Bob Doe", "~/"],
    ["open '/home/bob doe' first", "open '~/' first"],
    ['src="/Users/bob doe" is wrong', 'src="~/" is wrong'],
    ["/home/bob is broken", "~/"],
    ["/home/bob doe", "~/"],
    ["/Users/bob doe smith", "~/"],
    ["C:\\Users\\bob doe", "~/"],
    ["file:///home/bob doe", "~/"],
    ["see /home/bob doe, then the header", "see ~/, then the header"],
    ["/home/bob j. doe. Then the header", "~/. Then the header"],
    ["/Users/bob\\ doe/a", "~/a"],
    ["cd /home/bob\\ van\\ doe/a", "cd ~/a"],
    ["/Users/bob\\ doe", "~/"],
    ["/Users/bob\\ d\\'oe/a", "~/a"],
    ["/home/bob\\ \\(doe\\)/a", "~/a"],
    ["file:///Users/bob\\ doe/a", "~/a"],
    ["docker run -v /home/bob\\ doe:/app img", "docker run -v ~/:/app img"],
    ['"/home/bob doe:/app"', '"~/:/app"'],
    ["/home/bob doe,/home/alice/b", "~/,~/b"],
    ["C:\\Users\\bob doe;C:\\Windows", "~/;C:\\Windows"],
    ["/home/bob doe</code>", "~/</code>"],
    ["/home/bob C:\\Windows", "~/ C:\\Windows"],
    ["/home/bob https://a.test/x", "~/ https://a.test/x"],
    ["/home/bob j.r. doe", "~/"],
    ["C:\\Users\\bob\\.ssh\\a", "~/.ssh\\a"],
    ["cp a\\ b src/c", "cp a\\ b src/c"],
    ["ls ~/ Documents", "ls ~/ Documents"],
    ["~/ README.md", "~/ README.md"],
    ["open '~/ My Files' first", "open '~/ My Files' first"],
    ["/home/bob. Then the header", "~/. Then the header"],
  ] as const;
  for (const [text, expected] of texts) {
    const { title, body } = read(note((n) => { n.author = CLAUDE_CODE; n.comment = text; }));
    assert.equal(title, expected);
    assert.ok(body.includes(`\n\n\`${expected}\`\n`), body);
    assert.ok(read(note((n) => (n.author = { ...CLAUDE_CODE, name: text }))).body.startsWith(`From \`${expected}\`\n`), text);
  }
  const { title, body } = read(note((n) => { n.author = UNSIGNED; n.comment = "Look at `/home/bob/a`\nand /home/bob/b, `/home/bob doe`"; }));
  assert.ok(title.includes("~/a") && body.includes("~/b") && !/bob|doe/.test(title + body), body);
  for (const space of ["\u00a0", "\u2003", "\u3000", "\u202f", " \u00a0", "\t"]) {
    for (const [text, expected] of [[`/Users/Bob${space}Doe`, "~/"], [`see /home/bob${space}doe, then`, "see ~/, then"], [`open '/home/bob${space}doe' first`, "open '~/' first"], [`src="/Users/Bob${space}Doe" is wrong`, 'src="~/" is wrong'], [`C:\\Users\\Bob${space}Doe`, "~/"]] as const) {
      const { title, body } = read(note((n) => { n.author = CLAUDE_CODE; n.comment = `${text}\n${text}`; }));
      assert.equal(title, expected, JSON.stringify(text));
      assert.ok(body.includes(`\`${expected} ${expected}\``) && !/bob|doe/i.test(body), body);
      assert.ok(!/bob|doe/i.test(read(note((n) => (n.author = { ...CLAUDE_CODE, name: text }))).body), text);
    }
  }
  const lines = read(note((n) => { n.author = CLAUDE_CODE; n.comment = "see /home/bob doe\nthen the header"; }));
  assert.equal(lines.title, "see ~/");
  assert.ok(lines.body.includes("`see ~/ then the header`"), lines.body);
});

test("a folder of the site stays in an agent's comment, and the person's comment stays as written", () => {
  for (const text of ["https://example.com/home/offers/a", "https://home/users/x", "http://localhost:5173/home/offers/a", "src/home/hero/a.tsx", "./home/hero/a", "../home/hero/a", "/users/42/x"]) {
    const { title, body } = read(note((n) => { n.author = CLAUDE_CODE; n.comment = `see ${text}`; }));
    assert.equal(title, `see ${text}`);
    assert.ok(body.includes(`\`see ${text}\``), body);
  }
  const { title, body } = read(note((n) => (n.comment = "see /home/bob/a")));
  assert.equal(title, "see /home/bob/a");
  assert.ok(body.startsWith("see /home/bob/a\n"));
  assert.ok(read(note((n) => (n.mark.anchor.styles.color = "url(/home/hero/a.png)"))).body.includes("url(/home/hero/a.png)"), "an address of the site in a style");
  const selector = 'a[href="/users/x"] .w-\\(1\\)';
  assert.ok(read(note((n) => (n.mark.anchor.selector = selector))).body.includes(selector), "a selector keeps its backslashes");
});

test("a choice is kept per origin, and per page for local files, without their path", async () => {
  const key = (url: string) => siteKey("tracker", url);
  assert.equal(await key("https://a.test/x?y"), "tracker:https://a.test");
  assert.equal(await key("https://a.test/x"), await key("https://a.test/z"));
  const [one, two] = await Promise.all(["file:///home/marie/one/index.html", "file:///home/marie/two/index.html"].map(key));
  assert.notEqual(one, two);
  assert.equal(await key("file:///home/marie/one/index.html?a#b"), one, "the same page, as in sameSite");
  assert.match(one!, /^tracker:file:[\da-f]{64}$/);
});

test("page errors, attributes, texts of the page and its title stay in Markspot", () => {
  const url = issueUrl(GITHUB, note((n) => {
    n.events = [{ kind: "console", text: "LEAKevent" } as NonNullable<Annotation["events"]>[number]];
    n.mark.anchor.text = "LEAKtext";
    n.mark.anchor.attributes = { "data-x": "LEAKattribute" };
    n.page.title = "LEAKtitle";
  }), { image: true });
  assert.ok(!url.includes("LEAK"), url);
});

test("a long note loses the origins first, then the styles, then the end of its comment", () => {
  const long = (comment: number, origins: number) => read(note((n) => {
    n.comment = "x".repeat(comment);
    n.mark.anchor.styleOrigins = Array.from({ length: origins }, () => origin({ value: "v".repeat(200) }));
  })).body;
  const mention = t("issue.shortened");
  assert.ok(!long(3000, 1).includes(mention));
  const noOrigins = long(3000, 20);
  assert.ok(noOrigins.includes(mention) && noOrigins.includes("- Styles:") && !noOrigins.includes(t("copy.styleOrigins")) && noOrigins.includes("x".repeat(3000)));
  const cut = long(9000, 1);
  assert.ok(cut.includes(mention) && !cut.includes("- Styles:") && /x{3000,}…\n/.test(cut) && cut.includes("- Element:"));
});

test("whatever the note, the address fits, stays readable, and says it is shortened only when it is", () => {
  let state = 20261227;
  const int = (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * max);
  };
  const units = ["a", "word ", "é", "💥", "👩‍👩‍👧", "\ud83d", "\udca5", "<", "&lt;", "\n", "`", "@x", "字", "%", "+", "\u0000"];
  const text = () => {
    const mostly = units[int(units.length)]!;
    return Array.from({ length: int(4) === 0 ? int(4000) : int(120) }, () => (int(3) ? mostly : units[int(units.length)]!)).join("");
  };
  const seen = { whole: 0, cut: 0 };
  for (let i = 0; i < 600; i++) {
    setLang(int(2) ? "fr" : "en");
    const tracker = int(2) ? GITHUB : ({ kind: "linear", team: "ENG" } as const);
    const made = note((n) => {
      for (const set of Object.values(PAGE_FIELDS)) if (int(2)) set(n, text());
      if (int(3) === 0) n.mark.anchor.styleOrigins = Array.from({ length: int(24) }, () => origin({ value: text() }));
      if (int(2)) n.author = { ...CLAUDE_CODE, name: text() };
      n.comment = text();
    });
    const url = issueUrl(tracker, made, { image: int(2) === 0 });
    assert.ok(url.length <= MAX_URL, `${i}: ${url.length}`);
    assert.equal(new URL(url).href, url);
    assert.doesNotThrow(() => decodeURIComponent(url));
    const { body } = read(made, { tracker });
    const cut = body.includes(t("issue.shortened"));
    seen[cut ? "cut" : "whole"]++;
    // Nothing of these notes has an ellipsis of its own.
    const { sourceHint, styleOrigins = [], styles } = made.mark.anchor;
    const lost = body.includes("…")
      || (styleOrigins.length > 0 && !body.includes(t("copy.styleOrigins")))
      || (Object.values(styles).some((value) => value !== "") && !body.includes(`- ${t("copy.styles")}`));
    assert.equal(cut, lost, `${i}: ${JSON.stringify({ sourceHint })}\n${body}`);
  }
  assert.ok(seen.whole > 50 && seen.cut > 50, JSON.stringify(seen));
});

test("the extension asks for no new permission", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as Record<string, unknown>;
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage", "unlimitedStorage", "contextMenus", "nativeMessaging"]);
  assert.deepEqual([manifest.host_permissions, manifest.optional_permissions, manifest.optional_host_permissions], [undefined, undefined, undefined]);
});
