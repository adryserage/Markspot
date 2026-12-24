// Essai sur le Chrome dédié (CDP 127.0.0.1:9223) : rien de sensible n'arrive dans les deux captures.
// Tout ce qui doit être couvert a un fond magenta : un seul pixel magenta dans une image est une fuite.
// Ce qui doit rester visible a un fond vert. Demande le programme local.
// Lancer : npm run build && node tests/e2e/masks.e2e.ts

import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { connectCdp, evaluateInExtension } from "../../src/cli/cdp.ts";
import { loadConfig, openAgentStore } from "../../src/store/store.ts";
import { serveFixtures } from "../fixtures/serve.ts";
import { EXTENSION_ID } from "./extension-id.ts";
import { loadExtension, startAnnotating, WINDOW } from "./extension.ts";
import { button, click, flat, textOf, until } from "./ui.ts";

const CDP_URL = process.env.MARKSPOT_CDP ?? "http://127.0.0.1:9223";
const TOKEN = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".");
const { url: site, server } = await serveFixtures();
const url = `${site}reset/3f9a8b7c6d5e4f3a2b1c`;
const browser = await chromium.connectOverCDP(CDP_URL);
const cdp = await browser.newBrowserCDPSession();
const context = browser.contexts()[0]!;
let page: Page | undefined;

async function inWorker<T>(expression: string): Promise<T> {
  const direct = await connectCdp(CDP_URL);
  try {
    return (await evaluateInExtension(direct, EXTENSION_ID, expression)) as T;
  } finally {
    direct.close();
  }
}

/** Les pixels de chaque couleur dans les deux images du brouillon ouvert. */
const countPixels = `(async () => {
  const key = (await chrome.storage.local.getKeys()).find((k) => k.startsWith("draft:"));
  if (!key) return null;
  const { png } = Object.values(await chrome.storage.local.get(key))[0];
  const result = {};
  for (const kind of ["zone", "context"]) {
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png[kind])).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let leaked = 0, kept = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] > 180) leaked++;
      if (data[i] < 90 && data[i + 1] > 180 && data[i + 2] < 90) kept++;
    }
    result[kind] = { leaked, kept };
  }
  return result;
})()`;

try {
  await loadExtension(cdp, CDP_URL);
  const opened = context.waitForEvent("page", (p) => p.url().startsWith(url));
  await cdp.send("Target.createTarget", { url, ...WINDOW });
  page = await opened;
  await page.waitForLoadState("load");
  await page.bringToFront();
  await page.evaluate((token) => {
    const hide = "background:#f0f;color:#000";
    const show = "background:#0f0;color:#000";
    document.querySelector("main")!.innerHTML = `
      <div id="zone" data-config='{"apiToken":"abc-123-def"}' style="padding:12px;border:1px solid #ccc">
        <p><input name="email" value="ada@site.test" style="${show}"> <input type="password" value="hunter2" style="${hide}"></p>
        <p><label>Mot de passe affiché <input value="hunter2" style="${hide}"></label></p>
        <p><input autocomplete="one-time-code" value="123456" style="${hide}"> <input autocomplete="cc-number" value="4242424242424242" style="${hide}"></p>
        <p><textarea name="client_secret" style="${hide}">abc</textarea> <input name="note" value="${token}" style="${hide}"></p>
        <p>Jeton : <span style="${hide}">${token}</span></p>
        <p><strong>Key</strong><code>${token.split(".").map((part) => `<span style="${hide}">${part}</span>`).join(`<span style="${hide}">.</span>`)}</code></p>
        <p id="label">Enter OTP</p><p><input aria-labelledby="label" value="123456" style="${hide}"></p>
        <button id="copy" aria-label="Copy ${token}">Token<code style="${hide}">${token}</code></button>
        <p id="closed"></p>
        <iframe id="same" style="padding:7px;border:3px solid #999;width:360px;height:60px;transform:scale(.8);transform-origin:0 0"></iframe>
        <iframe src="data:text/html,<body style='background:%23f0f'>" style="border:3px solid #999;width:200px;height:60px"></iframe>
      </div>`;
    document.getElementById("closed")!.attachShadow({ mode: "closed" }).innerHTML = `<input type="password" value="x" style="${hide}">`;
    (document.getElementById("same") as HTMLIFrameElement).srcdoc = `<body style="margin:4px"><input type="password" value="x" style="${hide}">`;
  }, TOKEN);
  await page.waitForTimeout(500);
  // Sans masque, l'essai verrait bien une fuite : la page montre du magenta.
  await startAnnotating(cdp, page);
  const dom = await context.newCDPSession(page);
  await dom.send("DOM.enable");
  const zone = (await page.locator("#zone").boundingBox())!;
  await page.mouse.move(zone.x - 8, zone.y - 8);
  await page.mouse.down();
  await page.mouse.move(zone.x + zone.width, zone.y + zone.height, { steps: 5 });
  await page.mouse.up();
  await until(async () => (await flat(dom)).some((n) => button("Save note")(n, textOf(n)) || button("Enregistrer la note")(n, textOf(n))));
  const seen = await inWorker<Record<string, { leaked: number; kept: number }> | null>(countPixels);
  assert.ok(seen, "no draft");
  for (const kind of ["zone", "context"]) {
    assert.equal(seen[kind]!.leaked, 0, `${kind}.png shows ${seen[kind]!.leaked} px of a sensitive part`);
    assert.ok(seen[kind]!.kept > 500, `${kind}.png hides an ordinary field`);
  }
  console.log("ok: every sensitive part is covered in both screenshots, the e-mail field stays");

  await page.keyboard.type("Champs mal alignés");
  await page.keyboard.press("Enter");
  const store = await openAgentStore(await loadConfig());
  const mine = async () => (await store.list()).find((t) => t.annotation.page.url.startsWith(site));
  await until(async () => (await mine()) !== undefined);
  const note = (await mine())?.annotation;
  assert.ok(note, "the note did not reach the local program");
  const reasons = (note.captures.context?.redactions ?? []).map((r) => r.reason);
  for (const reason of ["password", "code", "card", "secret", "frame"] as const) assert.ok(reasons.includes(reason), `no ${reason} in ${reasons}`);
  const saved = JSON.stringify(note);
  for (const secret of [TOKEN, "3f9a8b7c6d5e4f3a2b1c", "abc-123-def", "hunter2"]) assert.ok(!saved.includes(secret), `the note holds ${secret.slice(0, 8)}…`);
  // Le texte d'un élément : clé collée au mot d'avant, puis un autre bloc, et des majuscules mises par le style.
  await page.evaluate((token) => {
    document.querySelector("#zone")!.insertAdjacentHTML("afterbegin", `<div id="text" style="text-transform:uppercase;padding:9px"><span>Token</span><code>${token}</code><div>Copy</div></div>`);
  }, TOKEN);
  const text = (await page.locator("#text").boundingBox())!;
  await page.mouse.click(text.x + 4, text.y + 4);
  await until(async () => (await inWorker(countPixels)) !== null);
  await page.waitForTimeout(400);
  await page.keyboard.type("Texte");
  await page.keyboard.press("Enter");
  const second = async () => (await store.list()).find((t) => t.annotation.comment === "Texte" && t.annotation.page.url.startsWith(site));
  await until(async () => (await second()) !== undefined);
  assert.match((await second())?.annotation.mark.anchor.text ?? "", /^TOKEN\[masqué\] COPY$/i);
  console.log("ok: the note lists the covered parts and holds no secret");
  // Un secret qui bouge pendant la capture : le trajet est couvert, ou aucune image n'est gardée.
  await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>("#zone")!;
    let x = 0;
    setInterval(() => (box.style.transform = `translateX(${(x = (x + 3) % 300)}px)`), 16);
  });
  await page.mouse.click(400, 40);
  const settled = async () => (await flat(dom)).some((n) => /^(Save note|Enregistrer la note)$|^Capture failed|^Capture impossible/.test(textOf(n)));
  await until(settled);
  const moving = await inWorker<Record<string, { leaked: number }> | null>(countPixels);
  assert.equal(moving?.context?.leaked ?? 0, 0, "a moving field shows in the screenshot");
  console.log(`ok: a moving secret never shows (${moving ? "path covered" : "no image kept"})`);
  await page.keyboard.press("Escape");
  await until(async () => (await flat(dom)).some((n) => n.attributes?.some((a) => a.split(" ").includes("pin")) ?? false));
  assert.ok((await flat(dom)).some((n) => n.attributes?.some((a) => a.split(" ").includes("pin"))), "no pin on the page with a one-time address");
  console.log("masks test passed");
} finally {
  if (page) {
    const dom = await context.newCDPSession(page);
    await dom.send("DOM.enable");
    const either = (en: string, fr: string) => (n: Parameters<ReturnType<typeof button>>[0], text: string) => button(en)(n, text) || button(fr)(n, text);
    await click(page, dom, either("Clear all", "Tout effacer"), "Clear all")
      .then(() => click(page!, dom, either("Yes, clear", "Oui, effacer"), "Yes, clear"))
      .catch((error: Error) => console.error(`warning: clear ${url} by hand (${error.message})`));
    await page.close().catch(() => undefined);
  }
  await browser.close().catch(() => undefined);
  server.close();
}
