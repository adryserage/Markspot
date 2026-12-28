import assert from "node:assert/strict";
import { test } from "node:test";
import { beforeOffset, captureRatio, clampToViewport, contains, contextSize, coversMost, cropBox, visiblePart } from "../../src/core/geometry.ts";
import type { PageRect, Rect } from "../../src/core/model.ts";
import { pageKeyOf, redactAttribute, redactUrl, sameSite, underUrl } from "../../src/core/model.ts";

const viewport = { width: 1000, height: 800 };

test("cropBox follows the real image scale, including fractional ones", () => {
  const zone = { x: 10.3, y: 20.6, width: 100.2, height: 50.1 };
  for (const scale of [1, 1.25, 1.5, 2]) {
    const image = { width: viewport.width * scale, height: viewport.height * scale };
    const box = cropBox(zone, viewport, image);
    assert.equal(box.x, Math.floor(10.3 * scale));
    assert.equal(box.y, Math.floor(20.6 * scale));
    assert.equal(box.x + box.width, Math.ceil(110.5 * scale));
    assert.equal(box.y + box.height, Math.ceil(70.7 * scale));
  }
});

test("cropBox stays inside the image at the edges", () => {
  const image = { width: 1250, height: 1000 };
  const box = cropBox({ x: 990, y: 790, width: 50, height: 50 }, viewport, image);
  assert.equal(box.x + box.width, 1250);
  assert.equal(box.y + box.height, 1000);
});

test("visiblePart clips to the viewport and returns null when fully outside", () => {
  assert.deepEqual(visiblePart({ x: -10, y: 700, width: 50, height: 200 }, 1000, 800), {
    x: 0,
    y: 700,
    width: 40,
    height: 100,
  });
  assert.equal(visiblePart({ x: 0, y: 900, width: 50, height: 50 }, 1000, 800), null);
});

/** What #compose keeps of an area of the window, and the capture that cropBox makes of it. */
function captured(zone: Rect, ratio: number, scroll: { x: number; y: number }) {
  const shown = visiblePart(zone, viewport.width, viewport.height)!;
  return {
    rect: { ...shown, x: shown.x + scroll.x, y: shown.y + scroll.y },
    window: { ...viewport, devicePixelRatio: ratio, scrollX: scroll.x, scrollY: scroll.y },
    box: cropBox(shown, viewport, { width: viewport.width * ratio, height: viewport.height * ratio }),
    page: { ...zone, x: zone.x + scroll.x, y: zone.y + scroll.y },
  };
}

test("beforeOffset finds the start of the capture: whole area, cut on one side, cut on both", () => {
  const at = (zone: Rect, ratio = 1) => {
    const { rect, window, page } = captured(zone, ratio, { x: 0, y: 2000 });
    return beforeOffset(rect, zone, window, page);
  };
  assert.deepEqual(at({ x: 10, y: 20, width: 100, height: 50 }), { x: 0, y: 0 });
  assert.deepEqual(at({ x: 0, y: 0, width: 100, height: 50 }), { x: 0, y: 0 });
  assert.deepEqual(at({ x: -30, y: -40, width: 100, height: 50 }), { x: 30, y: 40 }, "top and left");
  assert.deepEqual(at({ x: 950, y: 790, width: 100, height: 50 }), { x: 0, y: 0 }, "bottom and right");
  assert.deepEqual(at({ x: -30, y: -40, width: 2000, height: 3000 }), { x: 30, y: 40 }, "both sides");
  assert.deepEqual(at({ x: 10.75, y: 20.25, width: 100, height: 50 }, 2), { x: -0.25, y: -0.25 });
});

test("beforeOffset never puts the capture outside an area that moved in the page", () => {
  const zone = { x: -30, y: -40, width: 2000, height: 3000 };
  const { rect, window, page } = captured(zone, 1, { x: 0, y: 2000 });
  assert.deepEqual(beforeOffset(rect, zone, window, { ...page, x: page.x - 5000, y: page.y + 5000 }), { x: 1000, y: 0 });
});

test("beforeOffset does not take the growth of an area for a hidden part, when its size then is not known", () => {
  const { rect, window, page } = captured({ x: 0, y: 0, width: 100, height: 100 }, 1, { x: 0, y: 0 });
  assert.deepEqual(beforeOffset(rect, null, window, { ...page, width: 100, height: 150 }), { x: 0, y: 0 }, "at the top");
  assert.deepEqual(beforeOffset(rect, null, window, { ...page, width: 150, height: 100 }), { x: 0, y: 0 }, "at the left");
  const cut = captured({ x: -30, y: -40, width: 100, height: 100 }, 1, { x: 200, y: 300 });
  assert.deepEqual(beforeOffset(cut.rect, null, cut.window, { ...cut.page, width: 150, height: 150 }), { x: 30, y: 40 }, "really cut");
  assert.deepEqual(beforeOffset(cut.rect, null, cut.window, { ...cut.page, width: 80, height: 80 }), { x: 10, y: 20 }, "smaller since");
});

test("property: nothing moved, or only scrolled, the capture is on the pixels it was taken from", () => {
  let seed = 142;
  const random = (from: number, to: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return from + Math.floor((seed / 2 ** 31) * (to - from) * 64) / 64; // Chrome's layout counts in 1/64 px
  };
  for (let i = 0; i < 5000; i++) {
    const ratio = [1, 1.25, 1.5, 2][i % 4]!;
    const zone = { x: random(-1500, 990), y: random(-1500, 790), width: random(1, 3000), height: random(1, 3000) };
    if (!visiblePart(zone, viewport.width, viewport.height)) continue;
    const scroll = { x: Math.floor(random(0, 500)) / ratio, y: Math.floor(random(0, 9000)) / ratio };
    const { rect, window, box, page } = captured(zone, ratio, scroll);
    // The size then is not known for a reply: the position is enough as long as nothing moved.
    for (const [offset, moved] of [zone, null].flatMap((whole) => [0, 37].map((by) => [beforeOffset(rect, whole, window, page), by] as const))) { // image pixels scrolled since
      const seen = (corner: number, axis: "x" | "y") => Math.round((corner - moved / ratio + offset[axis]) * ratio);
      assert.deepEqual([seen(zone.x, "x"), seen(zone.y, "y")], [box.x - moved, box.y - moved], JSON.stringify({ zone, ratio, scroll }));
    }
  }
});

test("captureRatio finds the scale of a reply's screenshots, small or scaled down", () => {
  for (const ratio of [1, 1.25, 1.5, 2, 3]) {
    const { rect, box } = captured({ x: 10.3, y: 20.6, width: 300.2, height: 50.1 }, ratio, { x: 0, y: 100 });
    const { width, height } = contextSize({ width: viewport.width * ratio, height: viewport.height * ratio });
    const captures = {
      zone: { rect: rect as PageRect, width: box.width, height: box.height },
      context: { rect: { x: 0, y: 100, ...viewport } as PageRect, width, height },
    };
    assert.equal(captureRatio(captures, [ratio === 1 ? 2 : 1, ratio]), ratio, "among the likely ones");
    if (width < 1600) assert.equal(captureRatio(captures, []), ratio, "from the whole screen");
    else assert.ok(Math.abs(captureRatio(captures, []) - ratio) < 2 / 300, "measured");
  }
});

test("coversMost counts only the visible part", () => {
  assert.ok(coversMost({ x: 0, y: -500, width: 1000, height: 3000 }, 1000, 800));
  assert.ok(!coversMost({ x: 0, y: 700, width: 1000, height: 3000 }, 1000, 800));
  assert.ok(!coversMost({ x: 0, y: 0, width: 1000, height: 400 }, 1000, 800));
  assert.ok(!coversMost({ x: 0, y: 900, width: 1000, height: 800 }, 1000, 800));
});

test("contextSize caps the width at 1600 px and keeps the ratio", () => {
  assert.deepEqual(contextSize({ width: 3200, height: 1800 }), { width: 1600, height: 900, scale: 0.5 });
  assert.deepEqual(contextSize({ width: 1280, height: 720 }), { width: 1280, height: 720, scale: 1 });
});

test("clampToViewport keeps a dragged panel inside the window", () => {
  const vp = { width: 1000, height: 800 };
  const size = { width: 340, height: 300 };
  assert.deepEqual(clampToViewport(-50, -20, size, vp), { x: 6, y: 6 });
  assert.deepEqual(clampToViewport(900, 700, size, vp), { x: 654, y: 494 });
  assert.deepEqual(clampToViewport(100, 100, size, vp), { x: 100, y: 100 });
  // Panel larger than the window: held at the top left margin.
  assert.deepEqual(clampToViewport(300, 300, { width: 1200, height: 900 }, vp), { x: 6, y: 6 });
});

test("contains", () => {
  assert.ok(contains({ x: 0, y: 0, width: 10, height: 10 }, { x: 2, y: 2, width: 3, height: 3 }));
  assert.ok(!contains({ x: 0, y: 0, width: 10, height: 10 }, { x: 8, y: 2, width: 3, height: 3 }));
});

test("redactUrl masks secret-looking parameters in the query and the fragment", () => {
  const url = redactUrl("https://app.test/cb?code=abc&page=2#access_token=xyz&state=1");
  assert.equal(url, "https://app.test/cb?code=%5Bmasqu%C3%A9%5D&page=2#access_token=%5Bmasqu%C3%A9%5D&state=1");
  assert.equal(redactUrl("http://localhost:3000/prix"), "http://localhost:3000/prix");
  assert.equal(redactUrl("http://localhost:3000/?q=a%20b&token=x#/admin?key=5"), "http://localhost:3000/?q=a%20b&token=%5Bmasqu%C3%A9%5D#/admin?key=%5Bmasqu%C3%A9%5D", "the rest keeps its encoding");
  assert.equal(redactUrl("https://ada:motdepasse@app.test/prix"), "https://app.test/prix");
});

test("redactAttribute masks attributes named like a secret and keeps those that locate the element", () => {
  for (const name of ["data-csrf-token", "data-api-key", "data-session-id"]) assert.equal(redactAttribute(name, "abc"), "[masqué]");
  for (const name of ["id", "class", "data-testid", "data-key", "data-author", "aria-keyshortcuts"]) assert.equal(redactAttribute(name, "abc"), "abc");
});

test("pageKeyOf drops query, hash and trailing slash", () => {
  assert.equal(pageKeyOf("http://localhost:3000/prix/?a=1#b"), "http://localhost:3000/prix");
  assert.equal(pageKeyOf("https://site.test/"), "https://site.test/");
});

test("sameSite compares origins, and keeps pages without an origin apart", () => {
  assert.ok(sameSite("http://localhost:3000/draft/1", "http://localhost:3000/"));
  for (const other of ["http://localhost:3001/", "https://localhost:3000/", "http://127.0.0.1:3000/", "", undefined]) {
    assert.ok(!sameSite("http://localhost:3000/", other), String(other));
  }
  assert.ok(sameSite("file:///tmp/a.html#x", "file:///tmp/a.html"));
  assert.ok(!sameSite("file:///tmp/a.html", "file:///tmp/b.html"));
  assert.ok(!sameSite("about:blank", "file:///tmp/a.html"));
});

test("an address filter stops at the end of the site or folder name", () => {
  const yes: Array<[string, string]> = [
    ["https://site.test", "https://site.test/"],
    ["https://site.test/", "https://site.test/prix?x=1"],
    ["http://localhost:3000/app", "http://localhost:3000/app"],
    ["http://localhost:3000/app", "http://localhost:3000/app/x"],
    ["http://localhost:3000/app/", "http://localhost:3000/app?tab=1"],
    ["http://localhost:3000/?tab=1", "http://localhost:3000/?tab=1&page=2"],
    ["file:///tmp/site", "file:///tmp/site/a.html"],
  ];
  const no: Array<[string, string]> = [
    ["https://site.test", "https://site.test.autre.example/"],
    ["https://site.test", "https://site.test@autre.example/"],
    ["https://site.test", "https://site.test:8443/"],
    ["https://site.test", "http://site.test/"],
    ["http://localhost:3000", "http://localhost:30001/"],
    ["http://localhost:3000/app", "http://localhost:3000/application"],
    ["http://localhost:3000/?tab=1", "http://localhost:3000/?tab=12"],
    ["site.test", "https://site.test/"],
  ];
  for (const [prefix, url] of yes) assert.ok(underUrl(prefix, url), `${prefix} takes ${url}`);
  for (const [prefix, url] of no) assert.ok(!underUrl(prefix, url), `${prefix} refuses ${url}`);
});
