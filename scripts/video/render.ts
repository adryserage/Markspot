// Edits the video for one language: each scene is rendered frame by frame in scenes.html
// (animated cards, or a filmed take with cursor and text), encoded, then the scenes are
// joined with crossfades.
//   node scripts/video/render.ts <en|fr> <work dir> <out.mp4> [--zoom | --review]
// If the "resolved" take is missing (no local program), its scene becomes a placeholder card.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { findChromium, type Lang } from "../demo-browser.ts";
import type { Take } from "./film.ts";
import { FADE, FPS, REVIEW_SCRIPTS, SCRIPTS, type Scene, type Storyboard } from "./storyboard.ts";

const SCREEN_WIDTH = 1440;
/** The click circle fades out in 10 frames. */
const RING_FRAMES = 10;

export function ffmpeg(args: string[]): void {
  const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  assert.equal(result.status, 0, `ffmpeg failed: ${args.join(" ")}`);
}

/** The length of a video file in seconds, as ffprobe measures it. ffprobe: FFPROBE. */
export function videoSeconds(file: string): number {
  const result = spawnSync(process.env.FFPROBE ?? "ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  assert.equal(result.status, 0, `ffprobe failed on ${file}: ${result.stderr ?? result.error}`);
  return Number(result.stdout.trim());
}

/** The frame of the zoomed video: its center in CSS px of the take, and the magnification. */
export interface Camera { x: number; y: number; z: number }
interface FootageFrame { src: string; x: number; y: number; sinceClick: number | null; camera?: Camera }

/** The comment box (600 px) just fits whole in the frame. */
const ZOOM = 1.75;
/** The frame starts and stops smoothly: average over 0.5 s on each side, twice. */
const PAN_FRAMES = 15;

function smooth(values: number[]): number[] {
  return values.map((_, i) => {
    let sum = 0;
    for (let j = i - PAN_FRAMES; j <= i + PAN_FRAMES; j++) sum += values[Math.min(values.length - 1, Math.max(0, j))]!;
    return sum / (2 * PAN_FRAMES + 1);
  });
}

/**
 * One camera view per video frame. wide: the take starts whole, then the image moves closer at the
 * pointer's first move. The view never leaves the take.
 */
export function cameras(take: Take, wide: boolean): Camera[] {
  const still = wide ? take.shots.findIndex((s) => s.x !== take.shots[0]!.x || s.y !== take.shots[0]!.y) : 0;
  const targets = take.shots.flatMap((shot, i) => {
    const z = i < still ? 1 : ZOOM;
    return Array.from({ length: shot.hold }, () => ({ ...(shot.look ?? { x: shot.x, y: shot.y }), z }));
  });
  const track = (key: keyof Camera) => smooth(smooth(targets.map((c) => c[key])));
  const [xs, ys, zs] = [track("x"), track("y"), track("z")];
  const inside = (center: number, size: number, z: number) => Math.min(size - size / z / 2, Math.max(size / z / 2, center));
  return zs.map((z, i) => ({ x: inside(xs[i]!, take.width, z), y: inside(ys[i]!, take.height, z), z }));
}

/** One entry per video frame: the held capture, the cursor, and the time since the last click. */
function expand(take: Take): FootageFrame[] {
  const frames: FootageFrame[] = [];
  let clickAt: number | null = null;
  for (const shot of take.shots) {
    if (shot.click) clickAt = frames.length;
    const src = pathToFileURL(shot.file).href;
    for (let i = 0; i < shot.hold; i++) {
      const since = clickAt === null ? null : frames.length - clickAt;
      frames.push({ src, x: shot.x, y: shot.y, sinceClick: since !== null && since < RING_FRAMES ? since : null });
    }
  }
  return frames;
}

export async function render(lang: Lang, work: string, out: string, zoom = false, text: Storyboard = SCRIPTS[lang]): Promise<void> {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const segments: { file: string; frames: number }[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.goto(pathToFileURL(join(import.meta.dirname, "scenes.html")).href);

    for (const [index, scene] of text.scenes.entries()) {
      const name = `${index}-${scene.kind === "card" ? scene.card : scene.take}`;
      const dir = join(work, "render", name);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });

      const takeFile = scene.kind === "footage" ? join(work, "footage", `${scene.take}.json`) : null;
      const take = takeFile && existsSync(takeFile) ? (JSON.parse(await readFile(takeFile, "utf8")) as Take) : null;
      const footage = take ? expand(take) : [];
      if (take && zoom) for (const [i, camera] of cameras(take, scene.kind === "footage" && scene.take === "hover").entries()) footage[i]!.camera = camera;
      const fade = index < text.scenes.length - 1 ? FADE : 0;
      const frames = Math.max(Math.round((scene.seconds + fade) * FPS), footage.length + Math.round(fade * FPS));

      await page.evaluate((spec) => (window as unknown as { setup(s: unknown): Promise<void> }).setup(spec), {
        ...sceneSpec(scene),
        lang,
        text,
        pending: scene.kind === "footage" && !take,
        scale: take ? SCREEN_WIDTH / take.width : 1,
        size: take ? { width: take.width, height: take.height } : null,
        // The text comes in after the opening crossfade and goes out before the closing one.
        captionIn: (index > 0 ? FADE : 0) + 0.1,
        captionOut: frames / FPS - fade - 0.35,
      });

      // An image identical to the previous one is not captured again: it lasts longer.
      const unique: { file: string; count: number }[] = [];
      let last = "";
      for (let i = 0; i < frames; i++) {
        const shot = footage.length > 0 ? footage[Math.min(i, footage.length - 1)] : null;
        const signature = await page.evaluate(
          ([t, s]) => (window as unknown as { frame(t: number, s: unknown): Promise<string> }).frame(t, s),
          [i / FPS, shot] as const,
        );
        if (signature === last) {
          unique.at(-1)!.count++;
          continue;
        }
        last = signature;
        const file = join(dir, `${String(unique.length).padStart(4, "0")}.png`);
        await page.screenshot({ path: file });
        unique.push({ file, count: 1 });
      }

      const list = unique.map((u) => `file '${u.file.replaceAll("\\", "/")}'\nduration ${u.count / FPS}`);
      list.push(`file '${unique.at(-1)!.file.replaceAll("\\", "/")}'`);
      await writeFile(join(dir, "list.txt"), `${list.join("\n")}\n`);
      const file = join(work, "render", `${name}.mp4`);
      ffmpeg(["-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"), "-fps_mode", "cfr", "-r", String(FPS), "-frames:v", String(frames), "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", file]);
      segments.push({ file, frames });
      console.log(`${name}: ${frames} frames, ${unique.length} rendered`);
    }
  } finally {
    await browser.close();
  }

  // Crossfades: each scene starts FADE seconds before the end of the previous one.
  const filters: string[] = [];
  let offset = 0;
  let label = "0:v";
  for (let i = 1; i < segments.length; i++) {
    offset += segments[i - 1]!.frames / FPS - FADE;
    const next = i === segments.length - 1 ? "out" : `v${i}`;
    filters.push(`[${label}][${i}:v]xfade=transition=fade:duration=${FADE}:offset=${offset.toFixed(4)}[${next}]`);
    label = next;
  }
  await mkdir(dirname(resolve(out)), { recursive: true });
  ffmpeg([
    ...segments.flatMap((s) => ["-i", s.file]),
    "-filter_complex", filters.join(";"),
    "-map", "[out]",
    "-r", String(FPS),
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    out,
  ]);
  console.log(out);
}

function sceneSpec(scene: Scene): { kind: string; card?: string; caption?: string | undefined } {
  return scene.kind === "card" ? { kind: "card", card: scene.card, caption: scene.caption } : { kind: "footage", caption: scene.caption };
}

if (import.meta.main) {
  const [lang, work, out] = process.argv.slice(2);
  assert.ok((lang === "en" || lang === "fr") && work && out, "usage: node scripts/video/render.ts <en|fr> <work dir> <out.mp4> [--zoom | --review]");
  await render(lang, work, out, process.argv.includes("--zoom"), process.argv.includes("--review") ? REVIEW_SCRIPTS[lang] : undefined);
}
