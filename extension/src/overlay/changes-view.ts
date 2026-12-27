// What the card of a resolved note adds to the reply: the element before and after the fix, and the changed files.

import { fromBase64 } from "../../../src/core/base64.ts";
import { diffStats, shownDiff, type FileChange } from "../../../src/core/changes.ts";
import { t } from "../../../src/core/i18n.ts";
import { el } from "./menu.ts";

/** Inside of the card, without the border of the image. */
const MAX_WIDTH = 312;
const MAX_HEIGHT = 200;

const decode = (png: string) => createImageBitmap(new Blob([fromBase64(png)], { type: "image/png" }));

/** The image, at scale CSS px per image pixel. */
function canvasOf(image: ImageBitmap, scale: number): HTMLCanvasElement {
  const canvas = el("canvas", "");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.style.width = `${image.width * scale}px`;
  canvas.style.height = `${image.height * scale}px`;
  canvas.getContext("2d")?.drawImage(image, 0, 0);
  image.close();
  return canvas;
}

function compareSlider(label: string, move: (value: string) => void): HTMLInputElement {
  const slider = el("input", "compare-slider");
  slider.type = "range";
  slider.value = "50";
  slider.setAttribute("aria-label", label);
  slider.addEventListener("input", () => move(slider.value));
  move(slider.value);
  return slider;
}

/** The two images on top of each other, at the same scale, and a slider to go from one to the other. */
export async function compareView(before: string, after: string): Promise<HTMLElement> {
  const images = await Promise.all([decode(before), decode(after)]);
  const width = Math.max(...images.map((image) => image.width));
  const height = Math.max(...images.map((image) => image.height));
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  const [below, above] = images.map((image) => canvasOf(image, scale)) as [HTMLCanvasElement, HTMLCanvasElement];
  const stage = el("div", "compare-stage");
  stage.style.width = `${width * scale}px`;
  stage.style.height = `${height * scale}px`;
  const top = el("div", "compare-after");
  top.append(above);
  stage.append(below, top);
  const slider = compareSlider(t("overlay.compare"), (value) => (top.style.clipPath = `inset(0 0 0 ${value}%)`));
  const names = el("div", "compare-names");
  names.append(el("span", "", t("overlay.before")), el("span", "", t("overlay.after")));
  const view = el("div", "compare");
  view.append(names, stage, slider);
  return view;
}

/**
 * The image "before" at its real size, to put over the page, and the bar that sets how much of it shows:
 * 100 is the image alone, 0 is the page. ratio: image pixels per CSS px when the note was taken.
 */
export async function pageCompare(before: string, ratio: number, close: () => void) {
  const image = canvasOf(await decode(before), 1 / ratio);
  image.className = "page-before";
  let fade = false;
  const show = (value: string) => {
    image.style.clipPath = fade ? "" : `inset(0 ${100 - Number(value)}% 0 0)`;
    image.style.opacity = fade ? `${value}%` : "";
  };
  const slider = compareSlider(t("overlay.compareAmount"), show);
  const modes = el("div", "page-compare-modes");
  const mode = (label: string, fades: boolean) => {
    const button = el("button", "ghost", label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(fades === fade));
    button.addEventListener("click", () => {
      fade = fades;
      for (const other of modes.children) other.setAttribute("aria-pressed", String(other === button));
      show(slider.value);
      slider.focus();
    });
    return button;
  };
  modes.append(mode(t("overlay.compareSlider"), false), mode(t("overlay.compareFade"), true));
  const closeButton = el("button", "ghost", t("common.close"));
  closeButton.type = "button";
  closeButton.addEventListener("click", close);
  const warning = el("p", "hint warning");
  warning.setAttribute("role", "status");
  const bar = el("div", "page-compare");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", t("overlay.comparePage"));
  bar.append(modes, slider, closeButton, warning);
  return { image, bar, slider, warning };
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
