// Tests that a float number gives the right wear name.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { wearForFloat } = require("../server/lib/wear");

test("wearForFloat maps known float values to the right band", () => {
  assert.equal(wearForFloat(0.01).abbr, "FN");
  assert.equal(wearForFloat(0.07).abbr, "MW"); // boundary is exclusive (< 0.07)
  assert.equal(wearForFloat(0.2).abbr, "FT");
  assert.equal(wearForFloat(0.4).abbr, "WW");
  assert.equal(wearForFloat(0.9).abbr, "BS");
});

test("wearForFloat returns null for non-numeric input", () => {
  assert.equal(wearForFloat(null), null);
  assert.equal(wearForFloat(undefined), null);
  assert.equal(wearForFloat("0.5"), null);
  assert.equal(wearForFloat(NaN), null);
});
