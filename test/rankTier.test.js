// Tests that a rating number gives the right rank name.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { rankTierForRating } = require("../server/lib/rankTier");

test("rankTierForRating returns Star at and above 3000", () => {
  assert.equal(rankTierForRating(3000), "Star");
  assert.equal(rankTierForRating(5000), "Star");
});

test("rankTierForRating returns the top tier just under the Star cutoff", () => {
  assert.equal(rankTierForRating(2999), "A1");
});

test("rankTierForRating returns the bottom tier at and below 0", () => {
  assert.equal(rankTierForRating(0), "E3");
  assert.equal(rankTierForRating(-500), "E3");
});

test("rankTierForRating never returns undefined across the full rating range", () => {
  // Locks in current behavior across every tier boundary - a future change
  // to the band math shouldn't silently start returning `undefined` (an
  // out-of-range TIERS index) for some rating.
  for (let rating = -100; rating <= 3100; rating += 25) {
    assert.notEqual(rankTierForRating(rating), undefined, `rating ${rating} produced no tier`);
  }
});
