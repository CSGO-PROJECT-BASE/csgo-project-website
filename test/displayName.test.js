"use strict";

// Pure-logic coverage for the double-UTF-8-encoding repair (see
// server/lib/displayName.js's header for why this exists) - no DB needed,
// same pattern as wear.js/priceRules.js's own tests.

const test = require("node:test");
const assert = require("node:assert/strict");
const { repairMojibakeName } = require("../server/lib/displayName");

test("repairMojibakeName fixes a real double-encoded Latin name", () => {
  assert.equal(repairMojibakeName("AUG | Flame JÃ¶rmungandr"), "AUG | Flame Jörmungandr");
  assert.equal(repairMojibakeName("Negev | MjÃ¶lnir"), "Negev | Mjölnir");
});

test("repairMojibakeName fixes a real double-encoded CJK name", () => {
  assert.equal(repairMojibakeName("Desert Eagle | Sunset Storm å£±"), "Desert Eagle | Sunset Storm 壱");
});

test("repairMojibakeName leaves a plain ASCII name untouched", () => {
  assert.equal(repairMojibakeName("AK-47 | Redline"), "AK-47 | Redline");
});

test("repairMojibakeName never mangles a name that already has real Unicode above U+00FF", () => {
  // ♥ (U+2665) and ™ (U+2122) sit outside the U+0080-U+00FF range a genuine
  // double-encoding can ever mis-decode into - a naive latin1->utf8 round
  // trip would truncate them to garbage ('e', '"') instead of leaving them
  // alone. This is the exact regression caught while building the fix.
  assert.equal(repairMojibakeName("Sawed-Off | Kiss♥Love"), "Sawed-Off | Kiss♥Love");
  assert.equal(repairMojibakeName("StatTrak™ NIGHTMODE Music Kit Box"), "StatTrak™ NIGHTMODE Music Kit Box");
});

test("repairMojibakeName handles null/empty input", () => {
  assert.equal(repairMojibakeName(null), null);
  assert.equal(repairMojibakeName(""), "");
});
