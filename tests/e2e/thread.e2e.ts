// Test on the dedicated Chrome (CDP 127.0.0.1:9223): the person answers Claude in the card of a resolved
// note. Resolved, answered with a new masked screenshot, sent back to the session that listens, resolved
// again: the whole thread stays in the card, after a reload, in the copies and in the exported file, even past 1 MB.
// Run: npm run build && node tests/e2e/thread.e2e.ts

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import type { Thread } from "../../src/core/model.ts";
import { loadConfig, openAgentStore, openHostStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { inExtension, loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { useFrench } from "./french.ts";
import { assertModal, assertTyping, button, classes, click, flat, textOf, until, type FlatNode } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const SESSION = `essai-fil-${process.pid}`;
const ARTIFACTS = resolve(process.env.MARKSPOT_ARTIFACTS ?? "tests/e2e/artifacts");
const CLAUDE = { kind: "agent", id: "claude-code", name: "Claude" } as const;

const { url, server } = await serveFixtures();
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
const agent = await openAgentStore(await loadConfig());
let listener: ChildProcess | undefined;
let page: Page | undefined;
let restoreLang: (() => Promise<void>) | undefined;

try {
  await loadExtension(cdp, CDP_URL);
  restoreLang = await useFrench(CDP_URL, EXTENSION_ID);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
  await mkdir(ARTIFACTS, { recursive: true });
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await startAnnotating(cdp, page);
  const dom: CDPSession = await context.newCDPSession(page);
  await dom.send("DOM.enable");

  const current = async (): Promise<Thread> => (await agent.list({ urlPrefix: url }))[0]!;
  const isPin = (n: FlatNode) => n.nodeName === "BUTTON" && classes(n).includes("pin");
  const openCard = () => click(page!, dom, isPin, "pin");
  const shows = async (text: string) => (await flat(dom)).some((n) => textOf(n).includes(text));
  /** The messages of the open card, in order: the comment, the thread, the last answer. */
  const messages = async (): Promise<string[]> => {
    const nodes = await flat(dom);
    const replies = new Set(nodes.filter((n) => classes(n).includes("card-reply")).map((n) => n.nodeId));
    return nodes.filter((n) => classes(n).includes("card-comment") || (n.nodeName === "P" && replies.has(n.parentId ?? -1))).map(textOf);
  };
  const drafts = () => inExtension<string[]>(CDP_URL, `chrome.storage.local.getKeys().then((k) => k.filter((x) => x.startsWith("draft:")))`);
  const fieldReady = async () => {
    await assertModal(page!, true, "the field is open");
    await assertTyping(page!, "the field is ready");
  };
  const afterKeys = () => inExtension<string[]>(CDP_URL, `chrome.storage.local.getKeys().then((k) => k.filter((x) => x.startsWith("after:")))`);
  const resolveWith = async (reply: string) => {
    assert.equal((await agent.resolve((await current()).annotation.id, reply, CLAUDE)).kind, "resolved");
    await until(async () => (await flat(dom)).some((n) => isPin(n) && classes(n).includes("resolved")));
  };

  const box = (await page.locator("#acheter").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await fieldReady();
  await page.keyboard.type("Le texte est illisible");
  await page.keyboard.press("Enter");
  await until(async () => (await agent.list({ urlPrefix: url })).length === 1);
  const { id } = (await current()).annotation;
  type Held = { id: string; seq: number; turns: { text: string }[]; resolution: { reply: string } | null; omittedTurns?: number; incompleteTurns?: true; warning?: string };
  /** The note as the "Download" page of the extension writes it. */
  const downloaded = async (): Promise<Held> => {
    const downloads = await mkdtemp(join(tmpdir(), "markspot-export-"));
    try {
      await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
      const { targetId } = await cdp.send("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/dist/export.html` });
      const finished = async () => (await readdir(downloads)).filter((name) => /^markspot-notes-.*\.json$/.test(name));
      await until(async () => (await finished()).length === 1);
      const file = JSON.parse(await readFile(join(downloads, (await finished())[0]!), "utf8")) as { format: string; annotations: Held[] };
      await cdp.send("Target.closeTarget", { targetId });
      assert.equal(file.format, "markspot-export");
      const held = file.annotations.filter((a) => a.id === id);
      assert.equal(held.length, 1, "the note is in the downloaded file, once");
      return held[0]!;
    } finally {
      await rm(downloads, { recursive: true, force: true });
    }
  };
  await page.waitForTimeout(300);
  await openCard();
  assert.equal(await shows("Répondre"), false, "an open note has no answer to reply to");
  await click(page, dom, button("Fermer"), "Fermer");

  // First round. The fix changes the button: the screenshot of the reply must show it.
  await resolveWith("Couleur du texte changée");
  // Two messages already, before the person has replied: the downloaded file holds the conversation.
  const first = await downloaded();
  assert.deepEqual([first.turns, first.resolution?.reply], [[], "Couleur du texte changée"]);
  await page.bringToFront();
  await page.evaluate(() => Object.assign(document.getElementById("acheter")!.style, { width: "200px", background: "#1d3557" }));
  await openCard();
  for (const leave of ["Escape", "Annuler", "Escape again"]) {
    await click(page, dom, button("Répondre"), "Répondre");
    await until(async () => (await drafts()).length === 1);
    assert.equal((await drafts()).length, 1, "a new screenshot is taken before the reply is written");
    if (leave === "Annuler") await click(page, dom, button("Annuler"), "Annuler");
    else await page.keyboard.press("Escape");
    await until(async () => (await drafts()).length === 0);
    assert.deepEqual(await drafts(), [], `${leave} throws the screenshot away`);
    assert.ok(await shows("Fermer"), `${leave} keeps the card`);
  }
  assert.equal((await current()).resolution?.reply, "Couleur du texte changée", "nothing changed so far");

  listener = spawn(process.execPath, [resolve("dist/cli.js"), "listen", "--name", SESSION, "--timeout", "60"], { stdio: ["ignore", "pipe", "inherit"] });
  let received = "";
  listener.stdout!.on("data", (chunk: Buffer) => (received += chunk.toString()));
  await until(async () => (await agent.listeners(url)).some((l) => l.name === SESSION));

  await click(page, dom, button("Répondre"), "Répondre");
  await fieldReady();
  await page.keyboard.type("Mieux, mais garde le bleu");
  await page.screenshot({ path: join(ARTIFACTS, "thread-1-reply.png") });
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await current()).resolution === null);
  const open = await current();
  assert.equal(open.resolution, null, "the note is open again");
  assert.deepEqual([open.annotation.comment, ...open.turns!.map((t) => t.text)], ["Le texte est illisible", "Couleur du texte changée", "Mieux, mais garde le bleu"]);
  assert.ok(open.turns!.every((t) => t.verified), "every message is signed");
  const reply = open.turns![1]!;
  assert.ok(reply.captures!.zone!.width < open.annotation.captures.zone!.width, "the close-up shows the button at its size of today");
  const [before, after] = [await agent.capture(id, "zone", true), await agent.capture(id, "zone", true, reply)];
  assert.ok(before?.length && after?.length && !Buffer.from(before).equals(Buffer.from(after)), "a new image, next to the first one");
  assert.ok((await agent.capture(id, "context", true, reply))?.length, "the whole screen too");
  const reasons = (redactions: { reason: string }[] | undefined) => redactions?.map((r) => r.reason);
  assert.deepEqual(reasons(reply.captures!.context!.redactions), reasons(open.annotation.captures.context!.redactions), "the same masks as the first screenshot");
  assert.ok(reasons(reply.captures!.context!.redactions)?.includes("password"), "the password field is covered");
  await until(async () => (await drafts()).length === 0);
  assert.deepEqual(await drafts(), [], "no screenshot stays in the browser");
  await until(async () => received.includes("Mieux, mais garde le bleu"));
  assert.match(received, /Couleur du texte changée[\s\S]*Mieux, mais garde le bleu/, "the session receives the thread");
  await until(() => shows(`envoyée à ${SESSION}`));
  await page.waitForTimeout(700); // the local program pushes the note again just after
  assert.ok(await shows(`envoyée à ${SESSION}`), "the page says where the note went");
  await page.screenshot({ path: join(ARTIFACTS, "thread-2-sent.png") });
  console.log("ok: replied from the card with a new screenshot, and sent back");

  // The JSON copy holds the thread.
  await click(page, dom, button("JSON"), "JSON");
  const clipboard = () => page!.evaluate(() => navigator.clipboard.readText());
  await until(async () => (await clipboard()).startsWith("{"));
  const { annotations } = JSON.parse(await clipboard()) as { annotations: { turns: { text: string }[] }[] };
  assert.deepEqual(annotations[0]?.turns.map((t) => t.text), ["Couleur du texte changée", "Mieux, mais garde le bleu"]);

  // Second round, then a reload.
  await resolveWith("Fond remis au bleu");
  const whole = ["Le texte est illisible", "Couleur du texte changée", "Mieux, mais garde le bleu", "Fond remis au bleu"];
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await openCard();
  assert.deepEqual(await messages(), whole, "the card shows the whole thread");
  await page.screenshot({ path: join(ARTIFACTS, "thread-3-resolved-again.png") });
  await page.reload();
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await openCard();
  assert.deepEqual(await messages(), whole, "and after a reload");
  await until(async () => (await afterKeys()).length === 1);
  assert.equal((await afterKeys()).length, 1, "the capture after the fix is there");
  console.log("ok: resolved again, the thread survives a reload and the copy");

  // The element is gone, or only invisible: what takes its place is never photographed for it.
  for (const hide of ["removed", "opacity: 0", "visibility: hidden", "display: none"]) {
    await page.evaluate((how) => {
      const element = document.getElementById("acheter")!;
      if (how !== "removed") return element.setAttribute("style", how);
      const other = Object.assign(document.createElement("div"), { id: "autre", textContent: "Autre chose" });
      other.style.cssText = `height: ${element.offsetHeight}px; background: #a00`;
      (window as unknown as { gone: Element }).gone = element;
      element.replaceWith(other);
    }, hide);
    await click(page, dom, button("Répondre"), "Répondre");
    assert.ok(await shows("ta réponse part sans capture"), `${hide}: the card says there is no screenshot`);
    assert.deepEqual(await drafts(), [], `${hide}: and none is taken`);
    if (hide === "display: none") break;
    await click(page, dom, button("Annuler"), "Annuler");
    await page.evaluate(() => document.getElementById("autre")?.replaceWith((window as unknown as { gone: Element }).gone));
  }
  // The reply goes without a screenshot, and is kept.
  await fieldReady();
  await page.keyboard.type("? pourquoi 37 px");
  await page.keyboard.press("Enter");
  await until(async () => (await current()).turns!.length === 4);
  const asked = await current();
  assert.deepEqual([asked.resolution, asked.turns!.at(-1)!.text, asked.turns!.at(-1)!.captures], [null, "? pourquoi 37 px", undefined]);
  await until(async () => (await afterKeys()).length === 0);
  assert.deepEqual(await afterKeys(), [], "the capture after the fix goes with the answer it showed");
  console.log("ok: a question without a screenshot is kept");

  // Past 1 MB, the local program cannot give the thread in one piece: the copies and the export still hold all of it.
  const turnsDir = join(dirname(agent.capturePath(id, "zone")), "turns");
  const long = Array.from({ length: 200 }, (_, i) => ({ n: i + 5, text: `message ${i + 5} ${"é".repeat(3980)}` }));
  await Promise.all(long.map(({ n, text }) => writeFile(join(turnsDir, `${n}.json`), JSON.stringify({ ...asked.turns![0], id: `01JD9${String(n).padStart(21, "0")}`, n, text, verified: undefined }))));
  const texts = [...asked.turns!.map((t) => t.text), ...long.map((t) => t.text)];
  assert.deepEqual((await current()).turns!.map((t) => t.text), texts);
  const known = () => inExtension<{ kept: number; omitted: number }>(CDP_URL, `((t) => ({ kept: t.turns.length, omitted: t.omittedTurns ?? 0 }))(markspot.threads().find((t) => t.annotation.id === "${id}"))`);
  await until(async () => (await known()).kept + (await known()).omitted === texts.length);
  assert.ok((await known()).omitted > 0, "the extension does not have it all");
  await page.reload();
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await click(page, dom, button("JSON"), "JSON");
  await until(async () => (await clipboard()).startsWith("{"));
  const copy = (JSON.parse(await clipboard()) as { annotations: Held[] }).annotations.find((a) => a.id === id)!;
  assert.deepEqual([copy.turns.map((t) => t.text), copy.omittedTurns], [texts, undefined], "the JSON copy");
  await click(page, dom, (_n, text) => text.startsWith("Copier toutes les notes ouvertes"), "Copier toutes les notes ouvertes");
  await until(async () => (await clipboard()).startsWith("Notes prises"));
  const markdown = await clipboard();
  const places = texts.map((text) => markdown.indexOf(text));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? 0)), "the Markdown copy, in order");
  assert.doesNotMatch(markdown, /Il manque ici/);

  const held = await downloaded();
  assert.deepEqual([held.turns.map((t) => t.text), held.omittedTurns, held.incompleteTurns], [texts, undefined, undefined], "with its whole thread");
  console.log("ok: a thread over 1 MB is whole in both copies and in the downloaded file");

  // The last message can no longer be read: the file says so, since what is left may not be the last word.
  const lastFile = join(turnsDir, `${texts.length}.json`);
  const lastMessage = await readFile(lastFile, "utf8");
  await writeFile(lastFile, "{");
  await until(() => inExtension<boolean>(CDP_URL, `markspot.threads().some((t) => t.annotation.id === "${id}" && t.incompleteTurns === true)`));
  const cut = await downloaded();
  assert.deepEqual([cut.turns.length, cut.incompleteTurns], [texts.length - 1, true]);
  assert.match(cut.warning ?? "", /ask before you change anything/);
  console.log("ok: a thread with an unreadable message is downloaded with its warning");

  // Copied here, then answered from another computer: the copied text is no longer the whole note.
  await writeFile(lastFile, lastMessage);
  await until(async () => (await known()).kept + (await known()).omitted === texts.length);
  await page.bringToFront();
  const states = async () => (await flat(dom)).filter((n) => classes(n).includes("menu-item") || classes(n).includes("state")).map(textOf).filter(Boolean);
  await click(page, dom, button("JSON"), "JSON");
  await until(async () => (await states()).includes("Copiée"));
  assert.ok((await states()).includes("Copiée"), (await states()).join("|"));
  await resolveWith("Encore une réponse");
  const elsewhere = await openHostStore(await loadConfig());
  const seen = (await current()).resolution!.resolvedAt;
  assert.equal((await elsewhere.reply(id, { turnId: "01JD8000000000000000000009", resolvedAt: seen, text: "Depuis un autre poste" })).kind, "replied");
  await until(async () => (await states()).includes("Ouverte"));
  assert.ok((await states()).includes("Ouverte") && !(await states()).includes("Copiée"), (await states()).join("|"));
  await click(page, dom, button("JSON"), "JSON");
  await until(async () => (await states()).includes("Copiée"));
  await page.reload();
  await page.bringToFront();
  await startAnnotating(cdp, page);
  await click(page, dom, (n) => classes(n).includes("menu-toggle"), "menu toggle");
  await until(async () => (await states()).includes("Copiée"));
  assert.ok((await states()).includes("Copiée"), "the same message, sent again, leaves the note copied");
  console.log("ok: a reply from another computer opens a copied note again");

  // Claude answers while the reply is written. Before the message is saved: the card says it is not, and nothing is
  // written. Once it is saved: the card says it is, and does not send it again.
  const said = async () => (await flat(dom)).map(textOf).filter((text) => /^(Non enregistré|Ta réponse est enregistrée)/.test(text));
  const answerAgain = async (reply: string) => {
    const open = await current();
    if (open.resolution) assert.equal((await elsewhere.reopen(id, open.resolution.resolvedAt)).kind, "reopened");
    await page!.waitForTimeout(5); // another time than the answer the card shows
    assert.equal((await agent.resolve(id, reply, CLAUDE)).kind, "resolved");
  };
  const replyOpen = async () => {
    if (!(await current()).resolution) await resolveWith("Encore une autre");
    await openCard();
    await click(page!, dom, button("Répondre"), "Répondre");
    await until(async () => (await drafts()).length === 1);
    await fieldReady();
    return { shown: (await current()).resolution!.resolvedAt, draft: (await drafts())[0]!.slice("draft:".length) };
  };
  const threadTexts = async () => (await current()).turns!.map((t) => t.text);

  await replyOpen();
  await answerAgain("Entre-temps");
  const untouched = await threadTexts();
  await page.keyboard.type("Refusée");
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await said()).length > 0);
  assert.deepEqual(await said(), ["Non enregistré : une réponse vient d'arriver : relis la note"]);
  assert.deepEqual(await threadTexts(), untouched, "nothing was written");
  await page.screenshot({ path: join(ARTIFACTS, "thread-4-not-saved.png") });
  await click(page, dom, button("Annuler"), "Annuler");
  await until(async () => (await messages()).at(-1) === "Entre-temps");
  await click(page, dom, button("Fermer"), "Fermer");

  const { shown, draft } = await replyOpen();
  // The message of this form reaches the notes, then Claude answers, before the page hears of either.
  assert.equal((await elsewhere.reply(id, { turnId: draft, resolvedAt: shown, text: "Gardée" })).kind, "replied");
  await answerAgain("Juste après");
  await page.keyboard.type("Gardée");
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await said()).length > 0);
  assert.deepEqual(await said(), ["Ta réponse est enregistrée dans le fil, mais une réponse est arrivée entre-temps : elle n'est pas partie. Relis la note."]);
  assert.equal((await threadTexts()).filter((text) => text === "Gardée").length, 1, "the reply is in the thread, once");
  assert.equal((await current()).resolution?.reply, "Juste après", "and the new answer stays: the reply is not sent again");
  await page.screenshot({ path: join(ARTIFACTS, "thread-5-kept.png") });
  console.log("ok: a reply crossed by a new answer says whether it was saved");

  // The first text was written although the card says it was not saved: the corrected one still comes last.
  const { draft: lost } = await replyOpen();
  await answerAgain("Encore entre-temps");
  await page.keyboard.type("Supprime");
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await said()).some((text) => text.startsWith("Non enregistré")));
  assert.equal((await elsewhere.reply(id, { turnId: lost, resolvedAt: (await current()).resolution!.resolvedAt, text: "Supprime" })).kind, "replied");
  await click(page, dom, (n) => classes(n).includes("comment-frame"), "the field");
  await fieldReady();
  await page.keyboard.press("End");
  await page.keyboard.type(" juste la couleur");
  await click(page, dom, button("Renvoyer à Claude"), "Renvoyer à Claude");
  await until(async () => (await threadTexts()).at(-1) === "Supprime juste la couleur");
  assert.deepEqual((await threadTexts()).slice(-2), ["Supprime", "Supprime juste la couleur"], "the correction is the last word");
  assert.ok((await current()).turns!.at(-1)!.captures?.zone, "with its screenshot");
  await until(async () => (await drafts()).length === 0);
  assert.deepEqual(await drafts(), [], "which leaves the browser");
  console.log("ok: a corrected reply is not mistaken for the first one");
  console.log("thread test passed");
} finally {
  listener?.kill();
  await restoreLang?.().catch((error: Error) => console.error(`warning: language not restored (${error.message})`));
  await agent.clear({ state: "all", urlPrefix: url }).catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
  await page?.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
}
