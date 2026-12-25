// What the card of a resolved note adds to the reply: the element before and after the fix, and the changed files.

import { fromBase64 } from "../../../src/core/base64.ts";
import { diffStats, shownDiff, type FileChange } from "../../../src/core/changes.ts";
import { t } from "../../../src/core/i18n.ts";
import { el } from "./menu.ts";

/** Inside of the card, without the border of the image. */
const MAX_WIDTH = 312;
const MAX_HEIGHT = 200;

const decode = (png: string) => createImageBitmap(new Blob([fromBase64(png)], { type: "image/png" }));

/** The two images on top of each other, at the same scale, and a slider to go from one to the other. */
export async function compareView(before: string, after: string): Promise<HTMLElement> {
  const images = await Promise.all([decode(before), decode(after)]);
  const width = Math.max(...images.map((image) => image.width));
  const height = Math.max(...images.map((image) => image.height));
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  const [below, above] = images.map((image) => {
    const canvas = el("canvas", "");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.style.width = `${image.width * scale}px`;
    canvas.style.height = `${image.height * scale}px`;
    canvas.getContext("2d")?.drawImage(image, 0, 0);
    image.close();
    return canvas;
  }) as [HTMLCanvasElement, HTMLCanvasElement];
  const stage = el("div", "compare-stage");
  stage.style.width = `${width * scale}px`;
  stage.style.height = `${height * scale}px`;
  const top = el("div", "compare-after");
  top.append(above);
  stage.append(below, top);
  const slider = el("input", "compare-slider");
  slider.type = "range";
  slider.value = "50";
  slider.setAttribute("aria-label", t("overlay.compare"));
  const move = () => (top.style.clipPath = `inset(0 0 0 ${slider.value}%)`);
  slider.addEventListener("input", move);
  move();
  const names = el("div", "compare-names");
  names.append(el("span", "", t("overlay.before")), el("span", "", t("overlay.after")));
  const view = el("div", "compare");
  view.append(names, stage, slider);
  return view;
}

/** One line per file, which unfolds its diff. Everything is written as text, never as HTML. */
export function changesView(changes: FileChange[]): HTMLElement {
  const view = el("div", "changes");
  view.append(el("strong", "", t("overlay.filesChanged", { count: changes.length })));
  for (const { path, diff } of changes) {
    const { added, removed } = diffStats(diff);
    const file = el("details", "change");
    file.open = changes.length === 1;
    const head = el("summary", "");
    head.append(el("code", "", path), el("span", "change-count", `+${added} −${removed}`));
    const { lines, hidden } = shownDiff(diff);
    const code = el("pre", "diff");
    code.tabIndex = 0; // a long line scrolls with the keyboard
    code.append(...lines.map((line) => el("span", line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "", `${line}\n`)));
    file.append(head, code);
    if (hidden > 0) file.append(el("p", "hint", t("overlay.linesHidden", { count: hidden })));
    view.append(file);
  }
  return view;
}
