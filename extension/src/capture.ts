// One capture of the tab gives two images: the close-up of the area, and the whole visible
// screen scaled down, with the area framed. Runs in the service worker.

import { fromBase64, toBase64 } from "../../src/core/base64.ts";
import { drawStrokes, type Stroke } from "../../src/core/drawing.ts";
import { t } from "../../src/core/i18n.ts";
import { contextSize, cropBox, visiblePart } from "../../src/core/geometry.ts";
import type { CaptureKind, CaptureMeta, PageRect, Rect, Redaction, Viewport, ViewportRect } from "../../src/core/model.ts";
import type { MaskBox } from "./messages.ts";

export interface CaptureResult {
  png: Record<CaptureKind, string>;
  meta: Record<CaptureKind, CaptureMeta>;
}

const INK = "#151821";
const MARKER = "#F2FF3A";

async function encode(canvas: OffscreenCanvas): Promise<string> {
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

function context2d(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  return ctx;
}

/** Burns the strokes into a PNG (base64) and returns the new PNG. */
export async function burnStrokes(png: string, strokes: Stroke[]): Promise<string> {
  const image = await createImageBitmap(new Blob([fromBase64(png)], { type: "image/png" }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = context2d(canvas);
  ctx.drawImage(image, 0, 0);
  drawStrokes(ctx, strokes, image.width, image.height);
  image.close();
  return encode(canvas);
}

interface TabRef { id: number; windowId: number }

/**
 * Chrome captures the active tab of a window, whichever it is. If it is no longer the one that asks, the masks are
 * not made for it: no image is kept. Chrome also allows two captures per second: a refused one is tried again.
 */
export async function visibleTab({ id, windowId }: TabRef): Promise<string> {
  const check = async () => {
    const [active] = await chrome.tabs.query({ active: true, windowId });
    if (active?.id !== id) throw new Error(t("worker.noTab"));
  };
  for (let left = 1; ; left--) {
    await check();
    try {
      const image = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      await check();
      return image;
    } catch (error) {
      if (left === 0 || !/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test((error as Error).message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** The visible tab with the masks painted on it. */
async function maskedTab(tab: TabRef, viewport: Viewport, masks: MaskBox[]) {
  const dataUrl = await visibleTab(tab);
  const shot = await createImageBitmap(new Blob([fromBase64(dataUrl.slice(dataUrl.indexOf(",") + 1))]));
  const image = { width: shot.width, height: shot.height };

  // Covered on the full capture, before cropping and scaling down: no pixel gets out.
  const source = new OffscreenCanvas(image.width, image.height);
  const paint = context2d(source);
  paint.drawImage(shot, 0, 0);
  shot.close();
  paint.fillStyle = INK;
  const painted = masks.map(({ rect, reason }) => ({ rect: cropBox(rect, viewport, image), reason }));
  for (const { rect } of painted) paint.fillRect(rect.x, rect.y, rect.width, rect.height);
  return { source, image, painted };
}

function crop(source: OffscreenCanvas, box: Rect): Promise<string> {
  const canvas = new OffscreenCanvas(box.width, box.height);
  context2d(canvas).drawImage(source, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  return encode(canvas);
}

/** Several parts of the window, from a single capture. */
export async function captureZones(tab: TabRef, zones: ViewportRect[], viewport: Viewport, masks: MaskBox[]): Promise<string[]> {
  const { source, image } = await maskedTab(tab, viewport, masks);
  return Promise.all(zones.map((zone) => crop(source, cropBox(zone, viewport, image))));
}

export async function captureTab(
  tab: TabRef,
  zone: ViewportRect,
  pageZone: PageRect,
  viewport: Viewport,
  masks: MaskBox[],
): Promise<CaptureResult> {
  const { source, image, painted } = await maskedTab(tab, viewport, masks);
  const box = cropBox(zone, viewport, image);

  const size = contextSize(image);
  const whole = new OffscreenCanvas(size.width, size.height);
  const ctx = context2d(whole);
  ctx.drawImage(source, 0, 0, size.width, size.height);
  const frame = { x: box.x * size.scale, y: box.y * size.scale, w: box.width * size.scale, h: box.height * size.scale };
  ctx.lineWidth = 6;
  ctx.strokeStyle = INK;
  ctx.strokeRect(frame.x - 3, frame.y - 3, frame.w + 6, frame.h + 6);
  ctx.lineWidth = 3;
  ctx.strokeStyle = MARKER;
  ctx.strokeRect(frame.x - 3, frame.y - 3, frame.w + 6, frame.h + 6);

  const viewportRect = {
    x: viewport.scrollX,
    y: viewport.scrollY,
    width: viewport.width,
    height: viewport.height,
  } as PageRect;
  /** The rectangles of an image cropped to part, then scaled down. */
  const redactions = (part: Rect, scale: number): { redactions?: Redaction[] } => {
    const kept = painted.flatMap(({ rect, reason }) => {
      const seen = visiblePart({ ...rect, x: rect.x - part.x, y: rect.y - part.y }, part.width, part.height);
      if (!seen) return [];
      const [x, y, width, height] = [seen.x, seen.y, seen.width, seen.height].map((n) => Math.round(n * scale)) as [number, number, number, number];
      return [{ rect: { x, y, width, height }, reason }];
    });
    return kept.length > 0 ? { redactions: kept } : {};
  };
  return {
    png: { zone: await crop(source, box), context: await encode(whole) },
    meta: {
      zone: { rect: pageZone, width: box.width, height: box.height, ...redactions(box, 1) },
      context: { rect: viewportRect, width: size.width, height: size.height, ...redactions({ x: 0, y: 0, ...image }, size.scale) },
    },
  };
}
