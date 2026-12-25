// The demo video, from start to finish: builds the extension, films the takes, edits.
//   node scripts/video/make.ts <en|fr> [--trial] [--zoom] | <en|fr> --review
// Writes store/video/markspot-demo-<lang>.mp4. By default, the local program must be installed
// (markspot install): its notes go to a throwaway folder, the real ones are not touched.
// --trial: trial extension, without the local program; the scene where Claude replies stays a
// placeholder card and the pins are "Pending".
// --zoom: same story and same texts, but the image moves closer to the action (about 2x) and
// follows it, for a small player. Writes store/video/markspot-demo-<lang>-zoom.mp4.
// --review: the second video, about the review of a page by Claude Desktop. Needs the local program.
// Writes store/video/markspot-review-<lang>.mp4.
// Work folder: MARKSPOT_VIDEO_WORK, else <tmp>/markspot-video/<lang>. ffmpeg: FFMPEG.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { film, filmReview } from "./film.ts";
import { render } from "./render.ts";
import { REVIEW_SCRIPTS } from "./storyboard.ts";

const [lang] = process.argv.slice(2);
assert.ok(lang === "en" || lang === "fr", "usage: node scripts/video/make.ts <en|fr> [--trial] [--zoom] | <en|fr> --review");
const zoom = process.argv.includes("--zoom");
const trial = process.argv.includes("--trial");
const review = process.argv.includes("--review");
assert.ok(!review || (!zoom && !trial), "--review goes alone");
const work = process.env.MARKSPOT_VIDEO_WORK ?? join(tmpdir(), "markspot-video", `${lang}${zoom ? "-zoom" : review ? "-review" : ""}`);

// Outside the repository: a browser does not load an extension from a network share.
const extensionDir = join(work, "extension");
const built = spawnSync(process.execPath, ["build.mjs", trial ? "--trial" : "--out", extensionDir], { stdio: "inherit" });
assert.equal(built.status, 0, "the extension build failed");

await rm(join(work, "footage"), { recursive: true, force: true });
if (review) {
  await filmReview(extensionDir, lang, join(work, "footage"));
  await render(lang, work, join("store", "video", `markspot-review-${lang}.mp4`), false, REVIEW_SCRIPTS[lang]);
} else {
  await film(extensionDir, lang, join(work, "footage"), !trial, zoom);
  await render(lang, work, join("store", "video", `markspot-demo-${lang}${zoom ? "-zoom" : ""}.mp4`), zoom);
}
