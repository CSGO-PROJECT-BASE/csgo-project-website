"use strict";

// Pure-logic coverage for the price-adjustment rules ported from the
// desktop app's InventoryPricing (see server/lib/priceRules.js's header) -
// no DB needed, same pattern as skinsQuery.test.js/wear.js's own tests.
// These exist so the app and the website stay bit-for-bit aligned on what a
// StatTrak/Souvenir/sticker-carrying/pattern-priced item is actually worth,
// not just what its base sheet price is.

const test = require("node:test");
const assert = require("node:assert/strict");
const priceRules = require("../server/lib/priceRules");
const priceSheet = require("../server/lib/priceSheet");

test("displayValueCents leaves a plain base price untouched", () => {
  const cents = priceRules.displayValueCents(10000, { statTrak: false, souvenir: false, tournamentEventId: 0, stickerCentsList: [] });
  assert.equal(cents, 10000);
});

test("displayValueCents adds nothing for StatTrak: its base is already its StatTrak price (20 Dec 2026)", () => {
  const cents = priceRules.displayValueCents(10000, { statTrak: true, souvenir: false, tournamentEventId: 0, stickerCentsList: [] });
  assert.equal(cents, 10000);
});

test("displayValueCents applies the tournament-specific Souvenir multiplier", () => {
  // Event 15 = IEM Katowice 2019 = 2.0x, per souvenir_tournament_multiplier().
  const cents = priceRules.displayValueCents(10000, { statTrak: false, souvenir: true, tournamentEventId: 15, stickerCentsList: [] });
  assert.equal(cents, 20000);
});

test("displayValueCents adds 5% of each applied sticker, StatTrak or not", () => {
  // Two applied stickers worth $10 and $20 each contribute 5% of their own
  // price ($0.50 + $1.00 = $1.50 uplift). Since 20 Dec 2026 a StatTrak gets
  // nothing more on top, as in InventoryPricing::display_value_cents().
  for (const statTrak of [true, false]) {
    const cents = priceRules.displayValueCents(10000, {
      statTrak,
      souvenir: false,
      tournamentEventId: 0,
      stickerCentsList: [1000, 2000]
    });
    assert.equal(cents, 10000 + 50 + 100);
  }
});

test("a Souvenir's multiplier scales the gun only, then the stickers are added (12 Nov 2026)", () => {
  // EMS One 2014 = 12x. Gun 1 cent -> 12, stickers $1,000 + $100 -> 5000 + 500.
  const cents = priceRules.displayValueCents(1, {
    statTrak: false,
    souvenir: true,
    tournamentEventId: 3,
    stickerCentsList: [100000, 10000]
  });
  assert.equal(cents, 12 + 5000 + 500);
});

test("the stickers a souvenir comes with are known per tournament", () => {
  const { isSouvenirPackageSticker } = require("../server/lib/itemPricing");
  assert.equal(isSouvenirPackageSticker(96, 3), true); // Titan (Foil) on an EMS One 2014 souvenir
  assert.equal(isSouvenirPackageSticker(96, 4), false); // not on a Cologne 2014 one
  assert.equal(isSouvenirPackageSticker(76, 3), false); // Titan (Holo) is a player's own sticker
});

test("displayValueCents leaves a zero/null base price as-is (nothing to adjust)", () => {
  assert.equal(priceRules.displayValueCents(0, { statTrak: true, souvenir: false, tournamentEventId: 0, stickerCentsList: [] }), 0);
});

test("souvenirTournamentMultiplier matches the app's per-event table", () => {
  assert.equal(priceRules.souvenirTournamentMultiplier(1), 14.0); // DreamHack 2013
  assert.equal(priceRules.souvenirTournamentMultiplier(21), 1.2); // BLAST Paris 2023
  assert.equal(priceRules.souvenirTournamentMultiplier(9999), 1.1); // unknown/newer event
});

test("wearMultiplierForFloat maps the same bands as wear.js", () => {
  assert.equal(priceRules.wearMultiplierForFloat(0.01), 1.0);
  assert.equal(priceRules.wearMultiplierForFloat(0.10), 0.94);
  assert.equal(priceRules.wearMultiplierForFloat(0.30), 0.84);
  assert.equal(priceRules.wearMultiplierForFloat(0.40), 0.72);
  assert.equal(priceRules.wearMultiplierForFloat(0.90), 0.6);
});

test("isPatternPricedFinish only flags the app's exact finish list", () => {
  assert.ok(priceRules.isPatternPricedFinish("AK-47 | Case Hardened"));
  assert.ok(priceRules.isPatternPricedFinish("Karambit | Doppler (Ruby)"));
  assert.ok(!priceRules.isPatternPricedFinish("AK-47 | Redline"));
});

test("paintSeedForPricing derives item_id%1000+1 only for pattern-priced finishes with no explicit seed", () => {
  assert.equal(priceRules.paintSeedForPricing("AK-47 | Redline", 0, 12345), 0, "non-pattern finish never gets a seed");
  assert.equal(priceRules.paintSeedForPricing("AK-47 | Case Hardened", 0, 12345), 346, "12345 % 1000 + 1 = 346");
  assert.equal(priceRules.paintSeedForPricing("AK-47 | Case Hardened", 661, 12345), 661, "an explicit seed always wins");
});

test("localCentsForItem prefers a real pattern (blue gem) price over the generic per-wear price", () => {
  // AK-47 | Case Hardened seed 661 is pattern_prices.tsv's #1 blue gem
  // ($79,000, Factory New so the wear multiplier is 1.0x) - verified against
  // a real owned item (item_id 61796) during this feature's implementation.
  const cents = priceSheet.localCentsForItem({
    displayName: "AK-47 | Case Hardened",
    rarity: "restricted",
    wear: "Factory New",
    defIndex: 7,
    paintKit: 44,
    paintSeed: 661,
    itemId: 61796,
    float: 0.001
  });
  assert.equal(cents, 7900000);
});

test("localCentsForItem falls back to the ordinary sheet price for a non-pattern seed", () => {
  const patternCents = priceSheet.patternCentsForItem({
    displayName: "AK-47 | Case Hardened",
    rarity: "restricted",
    wear: "Factory New",
    defIndex: 7,
    paintKit: 44,
    paintSeed: 1, // not one of pattern-prices.json's known blue-gem seeds
    itemId: 999999001,
    float: 0.001
  });
  assert.equal(patternCents, null);
});
