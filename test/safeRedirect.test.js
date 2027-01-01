// Only our own addresses.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isSafeRedirect } = require("../server/lib/safeRedirect");

test("isSafeRedirect accepts a plain in-app path", () => {
  assert.equal(isSafeRedirect("/pages/app.html"), true);
  assert.equal(isSafeRedirect("/pages/app.html?foo=bar"), true);
});

test("isSafeRedirect rejects protocol-relative URLs (//evil.com)", () => {
  assert.equal(isSafeRedirect("//evil.com"), false);
  assert.equal(isSafeRedirect("//evil.com/pages/app.html"), false);
});

test("isSafeRedirect rejects backslash tricks (\\evil.com, /\\evil.com)", () => {
  assert.equal(isSafeRedirect("/\\evil.com"), false);
  assert.equal(isSafeRedirect("\\evil.com"), false);
  assert.equal(isSafeRedirect("/pages/app.html\\..\\evil"), false);
});

test("isSafeRedirect rejects absolute URLs and anything not starting with /", () => {
  assert.equal(isSafeRedirect("https://evil.com"), false);
  assert.equal(isSafeRedirect("evil.com"), false);
  assert.equal(isSafeRedirect(""), false);
});

test("isSafeRedirect rejects tabs and line breaks (browsers drop them, so /<tab>/evil.com becomes //evil.com)", () => {
  assert.equal(isSafeRedirect("/\t/evil.com"), false);
  assert.equal(isSafeRedirect("/\n/evil.com"), false);
  assert.equal(isSafeRedirect("/\r/evil.com"), false);
  assert.equal(isSafeRedirect("/pages/app.html\u007f"), false);
  assert.equal(isSafeRedirect("/pages/player.html?steamId=76561198000000001#matches"), true);
});

test("isSafeRedirect rejects non-string input", () => {
  assert.equal(isSafeRedirect(undefined), false);
  assert.equal(isSafeRedirect(null), false);
  assert.equal(isSafeRedirect(42), false);
  assert.equal(isSafeRedirect(["/pages/app.html"]), false);
});
