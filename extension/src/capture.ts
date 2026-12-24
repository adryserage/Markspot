// Une capture de l'onglet donne deux images : le gros plan de la zone, et l'écran
// visible entier réduit, avec la zone encadrée. Tourne dans le service worker.

import { fromBase64, toBase64 } from "../../src/core/base64.ts";
import { drawStrokes, type Stroke } from "../../src/core/drawing.ts";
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

/** Incruste les traits dans un PNG (base64) et rend le nouveau PNG. */
export async function burnStrokes(png: string, strokes: Stroke[]): Promise<string> {
  const image = await createImageBitmap(new Blob([fromBase64(png)], { type: "image/png" }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = context2d(canvas);
  ctx.drawImage(image, 0, 0);
  drawStrokes(ctx, strokes, image.width, image.height);
  image.close();
  return encode(canvas);
}

export async function captureTab(
  windowId: number,
  zone: ViewportRect,
  pageZone: PageRect,
  viewport: Viewport,
  masks: MaskBox[],
): Promise<CaptureResult> {
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  const shot = await createImageBitmap(new Blob([fromBase64(dataUrl.slice(dataUrl.indexOf(",") + 1))]));
  const image = { width: shot.width, height: shot.height };

  // Couvert sur la capture entière, avant la découpe et la réduction : aucun pixel n'en sort.
  const source = new OffscreenCanvas(image.width, image.height);
  const paint = context2d(source);
  paint.drawImage(shot, 0, 0);
  shot.close();
  paint.fillStyle = INK;
  const painted = masks.map(({ rect, reason }) => ({ rect: cropBox(rect, viewport, image), reason }));
  for (const { rect } of painted) paint.fillRect(rect.x, rect.y, rect.width, rect.height);

  const box = cropBox(zone, viewport, image);
  const crop = new OffscreenCanvas(box.width, box.height);
  context2d(crop).drawImage(source, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);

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
  /** Les rectangles d'une image découpée en part, puis réduite. */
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
    png: { zone: await encode(crop), context: await encode(whole) },
    meta: {
      zone: { rect: pageZone, width: box.width, height: box.height, ...redactions(box, 1) },
      context: { rect: viewportRect, width: size.width, height: size.height, ...redactions({ x: 0, y: 0, ...image }, size.scale) },
    },
  };
}
