"use strict";

// Pure-logic coverage for the Skins Database server-side pagination
// migration - no DB needed, same pattern as rankTier.js/wear.js/
// safeRedirect.js's own tests. Covers task 11 of the audit this came out
// of ("pagination values should have sensible maximum limits so a user
// cannot request an absurdly large dataset").

const test = require("node:test");
const assert = require("node:assert/strict");
const skinsDb = require("../server/lib/skinsDb");
const itemCatalog = require("../server/lib/itemCatalog");

test("clampPerPage keeps a normal value as-is", () => {
  assert.equal(skinsDb.clampPerPage(25), 25);
  assert.equal(skinsDb.clampPerPage("50"), 50);
});

test("clampPerPage falls back to 50 for missing/invalid input", () => {
  assert.equal(skinsDb.clampPerPage(undefined), 50);
  assert.equal(skinsDb.clampPerPage("not-a-number"), 50);
  assert.equal(skinsDb.clampPerPage(NaN), 50);
});

test("clampPerPage refuses to go below 1 or above MAX_PER_PAGE", () => {
  // 0 is falsy, so it takes the same "not specified" default-to-50 path as
  // undefined (matching the pre-existing `Number(x) || 50` pattern this was
  // lifted from) - a negative value has no such special case and clamps to
  // the floor instead.
  assert.equal(skinsDb.clampPerPage(0), 50);
  assert.equal(skinsDb.clampPerPage(-100), 1);
  assert.equal(skinsDb.clampPerPage(999999), skinsDb.MAX_PER_PAGE);
  // The exact scenario this exists for - a crafted request trying to get
  // the old load-everything behavior back.
  assert.equal(skinsDb.clampPerPage(20000), skinsDb.MAX_PER_PAGE);
});

test("clampPage keeps a normal page number as-is", () => {
  assert.equal(skinsDb.clampPage(1), 1);
  assert.equal(skinsDb.clampPage("12"), 12);
});

test("clampPage falls back to 1 for missing/invalid input", () => {
  assert.equal(skinsDb.clampPage(undefined), 1);
  assert.equal(skinsDb.clampPage("nope"), 1);
  assert.equal(skinsDb.clampPage(0), 1);
  assert.equal(skinsDb.clampPage(-5), 1);
});

test("clampPage refuses an absurdly large page number", () => {
  // Forcing MySQL to compute (and discard) a many-million-row OFFSET is
  // exactly the DoS-shaped request this caps.
  assert.equal(skinsDb.clampPage(999999999), skinsDb.MAX_PAGE);
});

test("resolveStickerDefsByName finds every def for a real catalog name", () => {
  // Every name in the catalog must resolve back to at least the def(s) it
  // came from - this walks the real sticker-catalog.json data rather than a
  // fabricated fixture, so it also catches the map ever coming back empty.
  const stickerCatalog = require("../server/data/sticker-catalog.json");
  const [sampleDef, sampleEntry] = Object.entries(stickerCatalog)[0];
  const defs = itemCatalog.resolveStickerDefsByName(sampleEntry.name);
  assert.ok(defs.includes(Number(sampleDef)), `expected defs for "${sampleEntry.name}" to include ${sampleDef}`);
});

test("resolveStickerDefsByName returns an empty array for an unknown name", () => {
  assert.deepEqual(itemCatalog.resolveStickerDefsByName("Definitely Not A Real Sticker Name"), []);
});
