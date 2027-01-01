import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFor, exitCodeOf, opensSession, promptText, startFor, terminalLocale } from "../../src/cli/launch.ts";

test("only o or y starts the listening session; Enter and other keys say no", () => {
  for (const key of ["o", "O", "y", "Y", "oui", "yes"]) assert.equal(answerFor(key), true, key);
  for (const key of ["\r", "\n", " ", "n", "N", "x", "\u001b"]) assert.equal(answerFor(key), false, JSON.stringify(key));
  assert.equal(answerFor("\u0003"), null, "Ctrl+C");
});

test("only an interactive session can ask or listen", () => {
  assert.equal(opensSession([], {}, true), true);
  assert.equal(opensSession(["--dangerously-skip-permissions", "corrige le bouton"], {}, true), true);
  assert.equal(opensSession([], {}, false), false, "not a terminal");
  for (const args of [["-p", "salut"], ["--print"], ["--version"], ["-h"], ["mcp", "list"], ["update"], ["doctor"], ["logs", "1a2b"], ["rm", "1a2b"], ["agents"], ["plugins"], ["upgrade"]]) {
    assert.equal(opensSession(args, {}, true), false, args.join(" "));
  }
  assert.equal(opensSession([], { MARKSPOT_CHANNEL: "1" }, true), false, "nested call");
});

test("the folder's wake-up choice decides how claude starts", () => {
  assert.equal(startFor("ask", false), "ask");
  assert.equal(startFor("on", false), "channel");
  assert.equal(startFor("off", false), "plain");
});

test("when a session already listens to this project here, claude starts without Markspot and without asking", () => {
  for (const wakeUp of ["ask", "on", "off"] as const) assert.equal(startFor(wakeUp, true), "plain", wakeUp);
});

test("exit code: claude's own, or 128 + signal", () => {
  assert.equal(exitCodeOf(0, null), 0);
  assert.equal(exitCodeOf(3, null), 3);
  assert.equal(exitCodeOf(null, "SIGTERM"), 143);
  assert.equal(exitCodeOf(null, null), 1);
});

test("the question is in English by default, in French for a fr locale", () => {
  assert.deepEqual(promptText("en_US.UTF-8"), {
    question: "Should Markspot listen to this session? [y/N] (no in 5 s) ",
    yes: "yes",
    no: "no",
  });
  assert.deepEqual(promptText("fr_CA.UTF-8"), { question: "Markspot écoute cette session ? [o/N] (non dans 5 s) ", yes: "oui", no: "non" });
  assert.equal(promptText("fr-FR").yes, "oui");
  assert.equal(promptText("FR").yes, "oui");
  for (const locale of ["C", "C.UTF-8", "POSIX", "de_DE", ""]) assert.equal(promptText(locale).yes, "yes", locale);
});

test("the locale comes from LC_ALL, LC_MESSAGES, LANG (first non-empty), else Intl", () => {
  assert.equal(terminalLocale({ LC_ALL: "fr_FR.UTF-8", LC_MESSAGES: "en_US", LANG: "en_US" }, "en"), "fr_FR.UTF-8");
  assert.equal(terminalLocale({ LC_ALL: "", LC_MESSAGES: "fr_CA", LANG: "en_US" }, "en"), "fr_CA");
  assert.equal(terminalLocale({ LANG: "fr_BE.UTF-8" }, "en"), "fr_BE.UTF-8");
  assert.equal(terminalLocale({}, "fr-CA"), "fr-CA");
});

test("a session that acts without asking never listens without an answer, and the question says why", () => {
  assert.equal(startFor("on", false, true), "ask");
  assert.equal(startFor("ask", false, true), "ask");
  assert.equal(startFor("off", false, true), "plain");
  assert.equal(startFor("on", true, true), "plain");
  assert.match(promptText("en", true).question, /^This session acts without asking: .*\nShould Markspot/);
  assert.match(promptText("fr", true).question, /^Cette session agit sans demander : .*\nMarkspot écoute/);
});
