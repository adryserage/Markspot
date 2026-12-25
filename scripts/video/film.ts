// Films the real scenes of the video: the trial extension on the demo page.
//   node scripts/video/film.ts <extension dir> <en|fr> <work dir> [--native] [--zoom]
// Each take is a series of images, each held for a number of video frames: the video's
// timing does not depend on the browser's speed. The cursor is recorded separately (a
// headless capture does not draw it) and added during editing.
// --zoom: images twice as fine, for the edit that moves closer to the action.
// --native: the full extension (node build.mjs --out <local folder>) and the installed local
// program, with throwaway notes (see openDemo). The pins are then "open" and the
// "resolved" scene, where Claude replies, is filmed too.

import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { capture, openDemo, overlayBox, type Box, type Demo, type Lang } from "../demo-browser.ts";
import { applyFixes, prepareNotes, resolveNotes } from "../review-demo.ts";
import { SCRIPTS, type TakeId } from "./storyboard.ts";

// Below ~1850 px wide in French, the notes menu (top right corner) pushes the help bar off
// center. So the window is very wide and the image keeps only its center, where the demo
// page puts its content: the bar is in it, the menu is not.
export const FILM = { width: 2400, height: 1000, scale: 1.5 };
export const CROP = { x: (FILM.width - 1088) / 2, y: 0, width: 1088, height: 680 };

/** x, y: the pointer, in CSS px of the image (0..width, 0..height). look: what the zoomed video frames, else the pointer. */
export interface Shot { file: string; x: number; y: number; click: boolean; hold: number; look?: { x: number; y: number } }
export interface Take { width: number; height: number; shots: Shot[] }

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

class Reel {
  readonly shots: Shot[] = [];
  readonly demo: Demo;
  readonly dir: string;
  x: number;
  y: number;
  /** The center of the zoomed frame, in CSS px of the page; null: it follows the pointer. */
  look: { x: number; y: number } | null = null;
  constructor(demo: Demo, dir: string, at: { x: number; y: number }) {
    this.demo = demo;
    this.dir = dir;
    this.x = at.x;
    this.y = at.y;
  }

  async shot(hold = 1, click = false): Promise<void> {
    // Two animation frames: the highlight follows the pointer on the next refresh.
    await this.demo.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const file = join(this.dir, `${String(this.shots.length).padStart(4, "0")}.png`);
    await writeFile(file, await capture(this.demo, CROP));
    this.shots.push({ file, x: this.x - CROP.x, y: this.y - CROP.y, click, hold, ...(this.look ? { look: { x: this.look.x - CROP.x, y: this.look.y - CROP.y } } : {}) });
  }

  hold(frames: number): void {
    const last = this.shots.at(-1);
    assert.ok(last);
    last.hold += frames;
  }

  async moveTo(to: { x: number; y: number }, frames: number): Promise<void> {
    const from = { x: this.x, y: this.y };
    for (let i = 1; i <= frames; i++) {
      const k = ease(i / frames);
      this.x = from.x + (to.x - from.x) * k;
      this.y = from.y + (to.y - from.y) * k;
      await this.demo.page.mouse.move(this.x, this.y);
      await this.shot();
    }
  }

  /** opens: the panel this click opens; the zoomed video frames it until the next click. */
  async click(wait: number, hold: number, opens?: { tag: string; cls: string }): Promise<void> {
    await this.demo.page.mouse.down();
    await this.demo.page.mouse.up();
    await this.demo.page.waitForTimeout(wait);
    this.look = null;
    for (let left = 10; opens && !this.look; left--) {
      const box = await overlayBox(this.demo, opens).catch((error: Error) => (left > 0 ? null : Promise.reject(error)));
      if (box) this.look = center(box);
      else await this.demo.page.waitForTimeout(300);
    }
    await this.shot(hold, true);
  }

  async type(text: string, framesPerChar: number): Promise<void> {
    for (const char of text) {
      await this.demo.page.keyboard.type(char);
      await this.shot(framesPerChar);
    }
  }
}

/** A note's card, and the comment box. */
const PANEL = { tag: "div", cls: "panel" };
const COMPOSER = { tag: "form", cls: "panel" };

// Below <main>: the resting pointer highlights nothing there (on <main>, the whole page turns yellow).
const START = { x: CROP.x + 800, y: 600 };
let pointer = START;
let look: Reel["look"] = null;

async function take(demo: Demo, work: string, id: TakeId, act: (reel: Reel) => Promise<void>): Promise<void> {
  const dir = join(work, id);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  // The pointer and the frame start again where the previous take left them.
  const reel = new Reel(demo, dir, pointer);
  reel.look = look;
  await act(reel);
  pointer = { x: reel.x, y: reel.y };
  look = reel.look;
  const result: Take = { width: CROP.width, height: CROP.height, shots: reel.shots };
  await writeFile(join(work, `${id}.json`), JSON.stringify(result, null, 1));
  console.log(`${id}: ${reel.shots.length} images, ${reel.shots.reduce((n, s) => n + s.hold, 0)} frames`);
}

export async function film(extensionDir: string, lang: Lang, work: string, native: boolean, zoom = false): Promise<void> {
  const text = SCRIPTS[lang];
  const labels = lang === "fr" ? { save: "Enregistrer la note" } : { save: "Save note" };
  const demo = await openDemo({ extensionDir, lang, native, ...FILM, scale: zoom ? FILM.scale * 2 : FILM.scale });
  try {
    const { page } = demo;
    const button = await page.locator("#buy-starter").boundingBox();
    const heading = await page.locator(".plan h2").first().boundingBox();
    assert.ok(button && heading);
    pointer = START;
    look = null;
    await page.mouse.move(pointer.x, pointer.y);

    await take(demo, work, "hover", async (reel) => {
      await reel.shot(18);
      await demo.toggleAnnotate();
      await reel.shot(20);
      await reel.moveTo({ x: heading.x + 40, y: heading.y + heading.height / 2 }, 22);
      reel.hold(14);
      reel.look = center(button);
      await reel.moveTo({ x: button.x + button.width - 16, y: button.y + button.height / 2 }, 22);
      reel.hold(20);
    });

    await take(demo, work, "comment", async (reel) => {
      await reel.click(1200, 22, COMPOSER);
      const canvas = await overlayBox(demo, { tag: "canvas", cls: "drawable" });
      await reel.moveTo({ x: canvas.x + canvas.width * 0.56, y: canvas.y + canvas.height * 0.92 }, 16);
      await page.mouse.down();
      await reel.shot(2);
      await reel.moveTo({ x: canvas.x + canvas.width * 0.94, y: canvas.y + canvas.height * 0.5 }, 16);
      await page.mouse.up();
      await reel.shot(10);
      await reel.moveTo(center(await overlayBox(demo, { tag: "iframe", cls: "comment-frame" })), 12);
      await reel.click(150, 6, COMPOSER);
      await reel.type(text.comment, 2);
      reel.hold(30);
    });

    await take(demo, work, "save", async (reel) => {
      await reel.moveTo(center(await overlayBox(demo, { tag: "button", cls: "primary", text: labels.save })), 14);
      await reel.click(900, 30);
      // Through the button: the highlight stays on it, not on <main>, which would turn the whole page yellow.
      await reel.moveTo({ x: button.x + 60, y: button.y + button.height / 2 }, 12);
      await reel.moveTo(center(await overlayBox(demo, { tag: "button", cls: "pin" })), 6);
      await reel.click(1200, 30, PANEL);
    });

    if (native) {
      // Claude resolves the note through the local program, as the skill does.
      const store = await demo.notes();
      // Escape closes the card and leaves the mode; the mode comes back to show the pins.
      await page.keyboard.press("Escape");
      look = null;
      await page.waitForTimeout(400);
      await demo.toggleAnnotate();
      const [note] = await store.list({ urlPrefix: demo.url });
      assert.ok(note, "the note did not reach the local program");
      await take(demo, work, "resolved", async (reel) => {
        await reel.shot(20);
        // The fix itself: the demo page has no source code to change.
        await page.addStyleTag({ content: ".buy { width: 100% !important; }" });
        await store.resolve(note.annotation.id, text.reply, { kind: "agent", id: "claude-code", name: "Claude" });
        await page.waitForTimeout(1500);
        await reel.shot(24);
        await reel.moveTo(center(await overlayBox(demo, { tag: "button", cls: "pin" })), 16);
        await reel.click(1200, 30, PANEL);
      });
    }
  } finally {
    await demo.close();
  }
}

/** The review video: three notes prepared through the real MCP server, then resolved. */
export async function filmReview(extensionDir: string, lang: Lang, work: string): Promise<void> {
  const demo = await openDemo({ extensionDir, lang, native: true, ...FILM });
  try {
    const { page } = demo;
    await prepareNotes(demo, lang);
    pointer = START;
    look = null;
    await page.mouse.move(pointer.x, pointer.y);
    const openNote1 = async (reel: Reel) => {
      // Through the button: the highlight stays on it (see "save").
      const button = await page.locator("#buy-starter").boundingBox();
      assert.ok(button);
      await reel.moveTo({ x: button.x + 60, y: button.y + button.height / 2 }, 18);
      await reel.moveTo(center(await overlayBox(demo, { tag: "button", cls: "pin", text: "1" })), 8);
      await reel.click(1200, 30, PANEL);
    };

    await take(demo, work, "found", async (reel) => {
      await reel.shot(18);
      await demo.toggleAnnotate();
      await reel.shot(36);
      await openNote1(reel);
    });

    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    pointer = START;
    await page.mouse.move(pointer.x, pointer.y);
    await demo.toggleAnnotate();
    await take(demo, work, "fixed", async (reel) => {
      await reel.shot(24);
      await applyFixes(demo, lang);
      await resolveNotes(demo, lang);
      await page.waitForTimeout(1500);
      await reel.shot(48);
      await openNote1(reel);
    });
  } finally {
    await demo.close();
  }
}

if (import.meta.main) {
  const [extensionDir, lang, work] = process.argv.slice(2);
  assert.ok(extensionDir && (lang === "en" || lang === "fr") && work, "usage: node scripts/video/film.ts <extension dir> <en|fr> <work dir> [--native] [--zoom]");
  await film(extensionDir, lang, work, process.argv.includes("--native"), process.argv.includes("--zoom"));
}
