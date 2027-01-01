"use strict";

// Pure-logic coverage for the CSGO Exchange server-side query layer - no DB
// needed, same pattern as skinsQuery.test.js. Covers the additions from
// this feature pass: the Knife/Glove item-type split, the tournament
// event id->name mapping, and pagination clamping (kept in step with
// skinsQuery.test.js's identical coverage of skinsDb.js's own clamps).

const test = require("node:test");
const assert = require("node:assert/strict");
const exchangeDb = require("../server/lib/exchangeDb");
const tournamentEvents = require("../server/lib/tournamentEvents");
const wear = require("../server/lib/wear");

test("clampPerPage keeps a normal value as-is", () => {
  assert.equal(exchangeDb.clampPerPage(24), 24);
  assert.equal(exchangeDb.clampPerPage("36"), 36);
});

test("clampPerPage falls back to 36 for missing/invalid input", () => {
  assert.equal(exchangeDb.clampPerPage(undefined), 36);
  assert.equal(exchangeDb.clampPerPage("not-a-number"), 36);
});

test("clampPerPage refuses to go below 1 or above MAX_PER_PAGE", () => {
  assert.equal(exchangeDb.clampPerPage(-5), 1);
  assert.equal(exchangeDb.clampPerPage(999999), exchangeDb.MAX_PER_PAGE);
});

test("clampPage refuses an absurdly large page number", () => {
  assert.equal(exchangeDb.clampPage(999999999), exchangeDb.MAX_PAGE);
  assert.equal(exchangeDb.clampPage(0), 1);
});

test("GLOVE_WEAPON_NAMES only lists real glove weapon names, not knives", () => {
  // Every name here must be a glove, not a knife - a knife accidentally
  // added to this list would misclassify it as a Glove in the Item Type
  // filter (see exchangeDb.js's listItems() glove/knife split).
  for (const name of exchangeDb.GLOVE_WEAPON_NAMES) {
    assert.ok(/glove|wraps/i.test(name), `expected "${name}" to look like a glove weapon name`);
  }
  assert.ok(exchangeDb.GLOVE_WEAPON_NAMES.includes("Driver Gloves"));
  assert.ok(exchangeDb.GLOVE_WEAPON_NAMES.includes("Hand Wraps"));
  assert.ok(!exchangeDb.GLOVE_WEAPON_NAMES.includes("Karambit"));
});

test("tournamentEvents.nameForTournament resolves real historical events", () => {
  assert.equal(tournamentEvents.nameForTournament(1), "DreamHack 2013");
  assert.equal(tournamentEvents.nameForTournament(18), "PGL Stockholm 2021");
});

test("tournamentEvents.nameForTournament returns null for an unknown/no event", () => {
  assert.equal(tournamentEvents.nameForTournament(0), null);
  assert.equal(tournamentEvents.nameForTournament(9999), null);
});

test("wear.BANDS stays in ascending order with a final Infinity ceiling", () => {
  // exchangeDb.js's Condition filter derives each band's min from the
  // previous band's max - this only produces correct, non-overlapping
  // ranges if BANDS is sorted ascending, which this guards.
  let prevMax = -1;
  for (const band of wear.BANDS) {
    assert.ok(band.max > prevMax, `expected ${band.abbr}'s max to exceed the previous band's`);
    prevMax = band.max;
  }
  assert.equal(wear.BANDS[wear.BANDS.length - 1].max, Infinity);
});
