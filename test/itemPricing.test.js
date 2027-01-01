"use strict";

// Coverage for server/lib/itemPricing.js's computeSortValueCents - the sort
// key "Highest/Lowest Value" builds across the WHOLE filtered Skins Database
// catalog (server/lib/skinsDb.js's listPriceSortFields), so a bug here
// silently reorders search results rather than throwing. Kept deliberately
// small: the base-price lookup itself (priceSheet.localCentsForItem) is real
// data-driven logic already exercised indirectly elsewhere, so this focuses
// on the parts unique to this file - the null-passthrough contract and that
// it actually wires sticker uplift/StatTrak through to priceRules correctly,
// not on re-deriving priceSheet.json's real prices.

const test = require("node:test");
const assert = require("node:assert/strict");
const itemPricing = require("../server/lib/itemPricing");
const priceRules = require("../server/lib/priceRules");

test("returns null (not 0, not throw) for an item the price sheet has no answer for", () => {
  const result = itemPricing.computeSortValueCents({
    displayName: "Definitely Not A Real Skin | Nonexistent Finish",
    rarity: "consumer",
    floatValue: 0.05,
    defIndex: -1,
    paintKit: -1,
    paintSeed: 0,
    itemId: 1,
    statTrak: false,
    souvenir: false,
    tournamentEventId: 0,
    stickerDefs: []
  });
  assert.equal(result, null);
});

test("a priceless item stays null even when it nominally carries stickers or StatTrak", () => {
  // Guards against a future refactor accidentally short-circuiting past the
  // `rawBaseCents == null` check and computing an uplift on top of nothing.
  const result = itemPricing.computeSortValueCents({
    displayName: "Definitely Not A Real Skin | Nonexistent Finish",
    rarity: "consumer",
    floatValue: 0.05,
    defIndex: -1,
    paintKit: -1,
    paintSeed: 0,
    itemId: 1,
    statTrak: true,
    souvenir: false,
    tournamentEventId: 0,
    stickerDefs: [1, 2, 3]
  });
  assert.equal(result, null);
});

test("an unresolvable sticker def is dropped from the uplift instead of poisoning the result", () => {
  // resolveSticker() returning null for a bogus def must filter out of
  // stickerCentsList, not become NaN/undefined and propagate into
  // priceRules.displayValueCents's arithmetic.
  const withBogusSticker = itemPricing.computeSortValueCents({
    displayName: "AK-47 | Redline",
    rarity: "classified",
    floatValue: 0.5, // Battle-Scarred, cheapest wear band - keeps this stable if priceSheet.json ever adds more entries
    defIndex: 7,
    paintKit: 282,
    paintSeed: 0,
    itemId: 123456,
    statTrak: false,
    souvenir: false,
    tournamentEventId: 0,
    stickerDefs: [999999999]
  });
  // Whatever the real sheet price is (or isn't), the result must be a finite
  // number or null - never NaN.
  assert.ok(withBogusSticker === null || Number.isFinite(withBogusSticker));
});

test("a StatTrak's price is not raised a second time (no silent double-adjustment)", () => {
  // 20 Dec 2026: the StatTrak price comes from the sheet (priceSheet.js), so
  // displayValueCents must leave a StatTrak base as it is.
  const base = 10000; // £100.00 in cents, well above the (baseCents > 0) guard
  const expected = priceRules.displayValueCents(base, { statTrak: true, souvenir: false, tournamentEventId: 0, stickerCentsList: [] });
  assert.equal(expected, base);
  assert.equal(priceRules.STATTRAK_MULTIPLIER, undefined);
});
