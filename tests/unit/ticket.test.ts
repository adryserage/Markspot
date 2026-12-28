import assert from "node:assert/strict";
import { test } from "node:test";
import { marked } from "marked";
import { MASK } from "../../src/core/secrets.ts";
import { parseTicket, ticketComment } from "../../src/core/ticket.ts";

const claude = { kind: "agent", name: "Claude" } as const;

test("the address of an issue is read, and written again without what surrounds it", () => {
  for (const extra of ["", "/", "#issuecomment-1", "?a=b#c", "/?x=https://evil.test"]) {
    assert.deepEqual(parseTicket(` https://github.com/Ada-L/site.web/issues/42${extra} `), {
      service: "github", owner: "Ada-L", repo: "site.web", number: 42, url: "https://github.com/Ada-L/site.web/issues/42", label: "Ada-L/site.web#42",
    });
  }
  for (const extra of ["", "/", "/un-titre", "/un-titre?x=1#comment-2"]) {
    assert.deepEqual(parseTicket(`https://linear.app/ada/issue/web-7${extra}`), {
      service: "linear", workspace: "ada", key: "WEB-7", url: "https://linear.app/ada/issue/WEB-7", label: "WEB-7",
    });
  }
});

test("anything else than an issue on these two sites is refused", () => {
  for (const address of [
    "", "42", "ada/site#42", "http://github.com/a/b/issues/1", "https://github.com/a/b/pull/1", "https://github.com/a/b/issues", "https://github.com/a/b/issues/0", "https://github.com/a/b/issues/1/x",
    "https://github.com/a/../issues/1", "https://github.com/../b/issues/1", "https://github.com/a/./issues/1", "https://github.com/a/b/../../c/d/issues/1", "https://github.com/a/b%2f/issues/1",
    "https://github.com.evil.test/a/b/issues/1", "https://evil.test/github.com/a/b/issues/1", "https://user:pw@github.com/a/b/issues/1", "https://github.com:444/a/b/issues/1", "https://github.com@evil.test/a/b/issues/1",
    "javascript:alert(1)//https://github.com/a/b/issues/1", "https://github.com/a/b/issues/1 https://x.test", "https://github.com/a/b/issues/1\nhttps://x.test", "https://github.com/-a/b/issues/1", `https://github.com/a/b/issues/${"9".repeat(30)}`,
    "https://linear.app/ada/issue/WEB", "https://linear.app/ada/project/WEB-7", "https://linear.app/ada/issue/WEB-7/a/b", "https://evil.linear.app/ada/issue/WEB-7", "https://linear.app/../issue/WEB-7",
  ]) assert.equal(parseTicket(address), null, address);
});

test("nothing of the answer works outside of its block: mention, link, image, HTML, backticks", () => {
  for (const hostile of ["@ada", "[x](https://evil.test)", "![x](https://evil.test/x.png)", "<img src=x>", "```\n@ada\n```", "a\r```\r@ada", "~~~\n@ada", "`````` @ada", "<!-- markspot:00 -->", "\n\n    @ada", "#12"]) {
    for (const author of [claude, { kind: "agent", name: `x\n${hostile}` }, { kind: "user", name: "local" }] as const) {
      const tokens = marked.lexer(ticketComment(author, `avant\n${hostile}\naprès`));
      assert.deepEqual(tokens.map(({ type }) => type), ["code"], hostile);
      assert.match((tokens[0] as { text: string }).text, /après$/);
    }
  }
  assert.equal(ticketComment(claude, "Couleur changée."), "```text\nClaude: Couleur changée.\n```");
  assert.equal(ticketComment({ kind: "user", name: "local" }, "Fait."), "```text\nFait.\n```", "the person's name on this computer stays there");
});

test("the secrets of the answer are masked, up to its last character", () => {
  const secret = `ghp_${"a1B2".repeat(9)}`;
  for (const reply of [`clé ${secret} retirée`, `${"x ".repeat((4000 - secret.length) / 2)}${secret}`.slice(-4000), `password=${"hunter22"}`, `https://a.test/?token=${secret}`]) {
    const comment = ticketComment(claude, reply);
    assert.ok(!comment.includes(secret.slice(0, 12)) && !comment.includes("hunter22"), comment);
    assert.ok(comment.includes(MASK) || comment.includes(encodeURIComponent(MASK)));
  }
  assert.ok(!ticketComment({ kind: "agent", name: secret }, "x").includes(secret), "the name too");
});

test("an answer too long for GitHub is cut with a word about it", () => {
  const comment = ticketComment({ kind: "agent", name: "Claude Code" }, "word ".repeat(20_000));
  assert.ok(comment.length < 65_536 - 200);
  assert.match(comment, /the rest is in the note\.\n```$/);
});
