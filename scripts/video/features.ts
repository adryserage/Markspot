// Les courtes animations des fonctions, pour les README et les guides, sur la page de démo.
//   node build.mjs --out <dir> && node scripts/video/features.ts <dir> <en|fr> [clip…]
// Écrit docs/clips/<clip>.gif (anglais) et docs/clips/<clip>.fr.gif. Des GIF : npm n'affiche pas
// de vidéo dans un README. Notes jetables (voir openDemo), fausse commande claude, nom de poste
// remplacé : rien de l'ordinateur qui filme n'apparaît. Linux et macOS. ffmpeg : FFMPEG.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { capture, openDemo, overlayBox, type Box, type Demo, type Lang } from "../demo-browser.ts";
import { SCRIPTS } from "./storyboard.ts";

const VIEW = { width: 1100, height: 688, scale: 1 };
const FPS = 12;
type Point = { x: number; y: number };
const center = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const seconds = (n: number) => new Promise((r) => setTimeout(r, n * 1000));

const TEXT = {
  en: {
    draftTitle: "Spring offer · Fieldnote", draftNote: "Say when the offer ends.", save: "Save note", copy: "Copy for Claude", site: /^Whole site/,
    send: /^Send \d+ notes from/, agent: "Your coding agent", form: ["Payment", "Email", "Password", "Card number", "API token"], formNote: "Line up these fields.",
    fixed: ["Done: the button fits its card.", "Done: the end date is under the title."], connected: "Other computer connected",
  },
  fr: {
    draftTitle: "Offre du printemps · Fieldnote", draftNote: "Dis quand l'offre se termine.", save: "Enregistrer la note", copy: "Copier pour Claude", site: /^Tout le site/,
    send: /^Envoyer \d+ notes de/, agent: "Ton agent de code", form: ["Paiement", "Courriel", "Mot de passe", "Numéro de carte", "Jeton d'API"], formNote: "Aligne ces champs.",
    fixed: ["C'est fait : le bouton tient dans sa carte.", "C'est fait : la date de fin est sous le titre."], connected: "Autre ordinateur relié",
  },
};

/** Une suite d'images tenues un temps choisi : la durée ne dépend pas de la vitesse du navigateur. */
class Clip {
  readonly shots: { png: Buffer; at: Point; click: boolean; hold: number }[] = [];
  at: Point = { x: 620, y: 600 };
  readonly demo: Demo;
  constructor(demo: Demo) {
    this.demo = demo;
  }

  async shot(hold: number, click = false): Promise<void> {
    await this.demo.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    this.shots.push({ png: await capture(this.demo), at: { ...this.at }, click, hold });
  }

  async moveTo(to: Point, frames = 9): Promise<void> {
    const from = this.at;
    for (let i = 1; i <= frames; i++) {
      const k = i / frames;
      const eased = k * k * (3 - 2 * k);
      this.at = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
      await this.demo.page.mouse.move(this.at.x, this.at.y);
      await this.shot(1);
    }
  }

  async click(to: Point, hold: number, wait = 900): Promise<void> {
    await this.moveTo(to);
    await this.shot(3, true);
    await this.demo.page.mouse.click(to.x, to.y);
    await this.demo.page.waitForTimeout(wait);
    await this.shot(hold);
  }

  async type(text: string): Promise<void> {
    for (let i = 0; i < text.length; i += 3) {
      await this.demo.page.keyboard.type(text.slice(i, i + 3));
      await this.shot(1);
    }
  }

  /** Dessine le pointeur (absent d'une capture sans fenêtre), puis assemble le GIF. */
  async save(out: string): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "markspot-clip-"));
    try {
      const page = await this.demo.browser.contexts()[0]!.newPage();
      const list: string[] = [];
      for (const [i, s] of this.shots.entries()) {
        const data = await page.evaluate(async ({ png, at, click }) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
          const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
          const g = canvas.getContext("2d")!;
          g.drawImage(image, 0, 0);
          if (click) {
            g.beginPath();
            g.arc(at.x, at.y, 18, 0, 7);
            g.fillStyle = "rgba(240,255,60,.65)";
            g.fill();
          }
          g.translate(at.x - 2, at.y - 2);
          g.scale(0.65, 0.65);
          const arrow = new Path2D("M3 3 L3 37 L12 29 L18 43 L24 40 L18 27 L30 27 Z");
          g.fillStyle = "#151821";
          g.fill(arrow);
          g.strokeStyle = "#fff";
          g.lineWidth = 2.5;
          g.stroke(arrow);
          return canvas.toDataURL("image/png").split(",")[1]!;
        }, { png: s.png.toString("base64"), at: s.at, click: s.click });
        const file = join(dir, `${String(i).padStart(4, "0")}.png`);
        await writeFile(file, Buffer.from(data, "base64"));
        list.push(`file '${file}'\nduration ${s.hold / FPS}`);
      }
      // Le format concat ignore la durée de la dernière image si elle n'est pas répétée.
      list.push(list.at(-1)!.split("\n")[0]!);
      await writeFile(join(dir, "list.txt"), list.join("\n"));
      await mkdir("docs/clips", { recursive: true });
      execFileSync(process.env.FFMPEG ?? "ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"), "-vf",
        `fps=${FPS},split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`, out]);
      console.log(out, `${(this.shots.reduce((n, s) => n + s.hold, 0) / FPS).toFixed(1)} s`);
      await page.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** Une fausse commande claude : elle garde l'enregistrement du serveur MCP, comme la vraie. */
async function fakeClaude(home: string): Promise<void> {
  const bin = join(home, ".local", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "claude"), `#!/bin/sh
f="$HOME/.claude/mcp"
case "$2" in
  get) [ -f "$f" ] && cat "$f" ;;
  add) mkdir -p "$HOME/.claude"; printf '  Command: %s\\n  Args: %s %s\\n' "$7" "$8" "$9" > "$f" ;;
  remove) rm -f "$f" ;;
esac
`);
  await chmod(join(bin, "claude"), 0o755);
}

const HIDE_HOST = `--import=data:text/javascript,${encodeURIComponent("import os from 'node:os';import {syncBuiltinESMExports as s} from 'node:module';os.hostname=()=>'my-laptop';s();")}`;

/** Lance une commande markspot dans l'environnement jetable, depuis un dossier de projet au nom choisi. */
async function markspot(env: NodeJS.ProcessEnv, ...args: string[]): Promise<{ child: ChildProcess; output: () => string }> {
  const cwd = join(env.HOME!, "my-site");
  await mkdir(cwd, { recursive: true });
  const child = spawn(process.execPath, [resolve("dist/cli.js"), ...args], { cwd, env: { ...env, NODE_OPTIONS: HIDE_HOST, MARKSPOT_BYPASS: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output };
}

/** Le bouton de l'overlay dont le texte correspond ; plusieurs portent le même, dont des cachés. */
async function button(demo: Demo, text: string | RegExp, cls?: string): Promise<Point> {
  return center(await overlayBox(demo, { tag: "button", text, ...(cls ? { cls } : {}) }));
}
const toggle = (demo: Demo) => overlayBox(demo, { tag: "button", cls: "menu-toggle" }).then(center);

/** Une note écrite hors champ. */
async function note(page: Page, at: Point, comment: string): Promise<void> {
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(1200);
  await page.keyboard.type(comment);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
}

const boxOf = async (page: Page, selector: string): Promise<Box> => {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box, `${selector} not visible`);
  return box;
};

async function setupPage(demo: Demo): Promise<void> {
  await demo.page.goto(`chrome-extension://${demo.extensionId}/dist/setup.html`);
  // Toutes les étapes dans l'image.
  await demo.page.addStyleTag({ content: "main { zoom: .8; padding-top: 28px !important }" });
  await demo.page.waitForTimeout(1500);
}

type Film = (extensionDir: string, lang: Lang, out: string) => Promise<void>;

/** Un clip : le navigateur, les processus lancés et leur arrêt. */
async function filming(options: Omit<Parameters<typeof openDemo>[0], "width" | "height" | "scale">, act: (demo: Demo, clip: Clip, own: (child: ChildProcess) => void) => Promise<void>, out: string): Promise<void> {
  const demo = await openDemo({ ...options, ...VIEW });
  const children: ChildProcess[] = [];
  try {
    // La page d'installation s'ouvre à l'ajout de l'extension et passe devant : la démo ne se capture que visible.
    await demo.page.waitForTimeout(1500);
    await demo.page.bringToFront();
    const clip = new Clip(demo);
    await act(demo, clip, (child) => children.push(child));
    await clip.save(out);
  } finally {
    for (const child of children) child.kill();
    await demo.close();
  }
}

const CLIPS: Record<string, Film> = {
  // Les notes de deux pages du site, envoyées ensemble, puis réglées.
  "whole-site": (extensionDir, lang, out) =>
    filming({ extensionDir, lang, native: true }, async (demo, clip, own) => {
      const { page } = demo;
      const text = TEXT[lang];
      own((await markspot(demo.env, "listen", "--name", "my-site", "--timeout", "60")).child);
      const home = await page.evaluate(() => [location.pathname, document.title]);
      const visit = (path: string, title: string) => page.evaluate(([p, t]) => (history.pushState(null, "", p), void (document.title = t!)), [path, title]);
      await visit("/offers/spring", text.draftTitle);
      await demo.toggleAnnotate();
      const intro = await boxOf(page, "main > p");
      await note(page, { x: intro.x + 120, y: intro.y + intro.height / 2 }, text.draftNote);
      await visit(home[0]!, home[1]!);
      await page.waitForTimeout(500);
      const buy = await boxOf(page, "#buy-starter");
      await note(page, { x: buy.x + 40, y: buy.y + buy.height / 2 }, SCRIPTS[lang].comment);
      await page.mouse.move(buy.x + 60, buy.y + buy.height / 2);
      clip.at = { x: buy.x + 60, y: buy.y + buy.height / 2 };
      await clip.shot(10);
      await clip.click(await toggle(demo), 18, 1500);
      await clip.click(await button(demo, text.site), 26);
      await clip.click(await button(demo, text.send), 26, 1200);
      const store = await demo.notes();
      for (const { annotation } of await store.list({ urlPrefix: new URL(demo.url).origin })) {
        await store.resolve(annotation.id, text.fixed[annotation.comment === text.draftNote ? 1 : 0]!, { kind: "agent", id: "claude-code", name: "Claude" });
      }
      await page.addStyleTag({ content: ".buy { width: 100% !important; }" });
      await page.waitForTimeout(1800);
      await clip.shot(36);
    }, out),

  // Sans programme local : la note se copie, puis se colle dans un agent.
  copy: (extensionDir, lang, out) =>
    filming({ extensionDir, lang }, async (demo, clip) => {
      const { page } = demo;
      const buy = await boxOf(page, "#buy-starter");
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await demo.toggleAnnotate();
      // Sans programme local, le premier Alt+C attend 3 secondes avant de prendre les clics.
      for (let i = 0; i < 40 && !(await overlayBox(demo, { tag: "div", cls: "active" }).catch(() => null)); i++) await page.waitForTimeout(200);
      await clip.shot(8);
      await clip.click({ x: buy.x + buy.width - 16, y: buy.y + buy.height / 2 }, 8, 1300);
      await clip.type(SCRIPTS[lang].comment);
      await clip.shot(8);
      const form = await overlayBox(demo, { tag: "form", cls: "panel" });
      const copies = await overlayBox(demo, { tag: "button", text: TEXT[lang].copy, within: form });
      await clip.click(center(copies), 22, 1200);
      await page.goto("about:blank");
      await page.setContent(`<style>body{margin:0;background:#151821;color:#e8eaf0;font:15px/1.45 ui-monospace,"DejaVu Sans Mono",monospace;padding:28px 36px}h1{font:600 15px sans-serif;color:#9aa3b5;margin:0 0 12px}textarea{width:100%;height:600px;box-sizing:border-box;background:none;color:inherit;font:inherit;border:0;border-left:3px solid #f0ff3c;padding:0 0 0 16px;outline:0;resize:none;overflow:hidden}</style><h1>${TEXT[lang].agent}</h1><textarea autofocus></textarea>`);
      await page.locator("textarea").focus();
      await clip.shot(10);
      await page.keyboard.press("Control+V");
      await page.waitForTimeout(400);
      assert.ok((await page.locator("textarea").inputValue()).includes("#buy-starter"), "the copied note was not pasted");
      await page.locator("textarea").evaluate((t) => (t.scrollTop = 0));
      await clip.shot(48);
    }, out),

  // L'extension d'abord, puis markspot install, puis une session qui écoute.
  setup: (extensionDir, lang, out) =>
    filming({ extensionDir, lang, native: "later", prepareHome: fakeClaude }, async (demo, clip, own) => {
      const { page } = demo;
      await setupPage(demo);
      clip.at = { x: 700, y: 640 };
      await clip.shot(20);
      await clip.click(center(await boxOf(page, '[data-step="host"] button')), 16, 500);
      demo.install();
      await page.locator('[data-step="claude"].ok').waitFor({ timeout: 40_000 });
      await clip.shot(24);
      own((await markspot(demo.env, "listen", "--name", "my-site", "--timeout", "60")).child);
      await page.locator('[data-step="session"].ok').waitFor({ timeout: 20_000 });
      await clip.shot(36);
    }, out),

  // Les parties sensibles d'un formulaire, couvertes dans la capture.
  masks: (extensionDir, lang, out) =>
    filming({ extensionDir, lang, native: true }, async (demo, clip) => {
      const { page } = demo;
      const [title, ...labels] = TEXT[lang].form;
      await page.evaluate(({ title, labels }) => {
        document.querySelector("h1")!.textContent = title!;
        const row = (label: string, field: string) => `<label style="display:grid;grid-template-columns:150px 260px;align-items:center;margin:8px 0">${label}${field}</label>`;
        const input = (attrs: string) => `<input ${attrs} style="font:15px monospace;padding:6px">`;
        document.querySelector("main")!.innerHTML = `<section class="plan" id="form" style="width:440px;padding:14px 24px">${
          row(labels[0]!, input('value="sam@example.com"')) + row(labels[1]!, input('type="password" value="not-a-real-one"')) +
          row(labels[2]!, input('autocomplete="cc-number" value="4242 4242 4242 4242"')) + row(labels[3]!, `<code style="font-size:12px">${"ghp" + "_" + "EXAMPLE0".repeat(4) + "0000"}</code>`)
        }</section>`;
      }, { title, labels });
      const form = await boxOf(page, "#form");
      clip.at = { x: form.x - 30, y: form.y - 26 };
      await demo.toggleAnnotate();
      await clip.shot(16);
      await clip.moveTo({ x: form.x - 8, y: form.y - 8 }, 4);
      await page.mouse.down();
      await clip.moveTo({ x: form.x + form.width + 8, y: form.y + form.height + 8 }, 12);
      await page.mouse.up();
      await page.waitForTimeout(1400);
      await clip.shot(24);
      await clip.type(TEXT[lang].formNote);
      await clip.shot(40);
    }, out),

  // Le lien de markspot link, collé dans la page d'installation.
  link: async (extensionDir, lang, out) => {
    const away = await mkdtemp(join(tmpdir(), "markspot-away-"));
    const { CLAUDE_CONFIG_DIR: _config, ...inherited } = process.env;
    const env = { ...inherited, HOME: away, XDG_CONFIG_HOME: join(away, ".config"), XDG_DATA_HOME: join(away, "share"), PATH: `${join(away, ".local", "bin")}:/usr/bin:/bin` };
    try {
      await fakeClaude(away);
      spawnSync(process.execPath, [resolve("dist/cli.js"), "install", "--browser", "chrome", "--chrome-profile", join(away, "chrome"), "--no-shell"], { env, stdio: "ignore" });
      // Cet ordinateur a déjà vu l'extension dans son propre navigateur : sans cela, la page compte une étape de trop (#102).
      await mkdir(join(away, "share", "markspot"), { recursive: true });
      await writeFile(join(away, "share", "markspot", "host-status.json"), "{}");
      await filming({ extensionDir, lang }, async (demo, clip, own) => {
        const { page } = demo;
        const remote = await markspot(env, "link", "--port", "8737");
        own(remote.child);
        own((await markspot(env, "listen", "--name", "my-site", "--timeout", "60")).child);
        let url: string | undefined;
        for (let i = 0; i < 40 && !(url = /http:\S+#[\w-]{43}/.exec(remote.output())?.[0]); i++) await seconds(0.25);
        assert.ok(url, `markspot link printed no link: ${remote.output()}`);
        await setupPage(demo);
        await page.locator("#remote").evaluate((e) => e.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        clip.at = { x: 760, y: 560 };
        await clip.shot(20);
        await clip.click(center(await boxOf(page, "#remote-link")), 6, 200);
        // Le lien ne sert qu'une fois : celui de l'image ne vaut plus rien.
        await page.keyboard.insertText(url);
        await clip.shot(18);
        await clip.click(center(await boxOf(page, "#remote-form button")), 1, 100);
        await page.getByText(TEXT[lang].connected).waitFor({ timeout: 20_000 });
        await page.locator('[data-step="session"].ok').waitFor({ timeout: 20_000 });
        await clip.shot(16);
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForTimeout(300);
        await clip.shot(44);
      }, out);
    } finally {
      await rm(away, { recursive: true, force: true }).catch(() => undefined);
    }
  },
};

const [extensionDir, lang, ...only] = process.argv.slice(2);
assert.ok(extensionDir && (lang === "en" || lang === "fr") && only.every((c) => CLIPS[c]), `usage: node scripts/video/features.ts <built extension dir> <en|fr> [${Object.keys(CLIPS).join("|")}]`);
for (const name of only.length > 0 ? only : Object.keys(CLIPS)) await CLIPS[name]!(extensionDir, lang, `docs/clips/${name}${lang === "fr" ? ".fr" : ""}.gif`);
