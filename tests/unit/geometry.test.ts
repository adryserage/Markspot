import assert from "node:assert/strict";
import { test } from "node:test";
import { clampToViewport, contains, contextSize, coversMost, cropBox, visiblePart } from "../../src/core/geometry.ts";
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
  // Panneau plus grand que la fenêtre : collé à la marge haut-gauche.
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
