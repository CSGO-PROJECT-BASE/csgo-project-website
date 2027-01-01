"use strict";

// Price adjustment rules ported 1:1 from the desktop app's
// include/csgo_project/inventory_pricing.hpp / src/inventory_pricing.cpp
// (InventoryPricing::display_value_cents, wear_multiplier_for_float,
// souvenir_tournament_multiplier, is_pattern_priced_finish). The app applies
// these on top of whichever base price it found (local sheet or live
// CSFloat) before ever showing a number on screen - skipping them here would
// mean the website shows the "before adjustments" price for every StatTrak,
// Souvenir, sticker-carrying or pattern-priced item, which is a different
// number than what the app actually displays for the same physical item.

// Applied stickers contribute a FRACTION of their own standalone price
// rather than their full value - see kStickerValuePercent in
// inventory_pricing.cpp.
const STICKER_UPLIFT_PERCENT = 0.05;

// StatTrak (20 Dec 2026, the owner: keep prices at market). A StatTrak used to be
// the normal price plus 15%. Now it takes its own "StatTrak(TM) <name>" row in
// the price sheet (see priceSheet.js). With no row it is the normal price
// times the market's middle premium: 1.50 for guns, 1.35 for knives. It is
// never worth less than the same skin without StatTrak. Mirrors
// kStatTrakGunFallback / kStatTrakKnifeFallback in inventory_pricing.cpp.
const STATTRAK_GUN_FALLBACK = 1.5;
const STATTRAK_KNIFE_FALLBACK = 1.35;

// Condition multiplier for souvenir skins, keyed by the tournament the
// package dropped from (item_instances.tournament_event_id). Mirrors
// souvenir_tournament_multiplier() exactly.
function souvenirTournamentMultiplier(tournamentEventId) {
  switch (tournamentEventId) {
    case 1: return 14.0; // DreamHack 2013
    case 3: return 12.0; // EMS One Katowice 2014
    case 4: return 8.5; // ESL One Cologne 2014
    case 5: return 7.5; // DreamHack Winter 2014
    case 6: return 6.0; // ESL One Katowice 2015
    case 7: return 5.5; // ESL One Cologne 2015
    case 8: return 5.0; // DreamHack Cluj-Napoca 2015
    case 9: return 4.2; // MLG Columbus 2016
    case 10: return 3.8; // ESL One Cologne 2016
    case 11: return 3.2; // ELEAGUE Atlanta 2017
    case 12: return 2.8; // PGL Krakow 2017
    case 13: return 2.6; // ELEAGUE Boston 2018
    case 14: return 2.2; // FACEIT London 2018
    case 15: return 2.0; // IEM Katowice 2019
    case 16: return 1.8; // StarLadder Berlin 2019
    case 17: // 2020 RMR
    case 18: return 1.4; // PGL Stockholm 2021
    case 19: return 1.3; // PGL Antwerp 2022
    case 20: // IEM Rio 2022
    case 21: return 1.2; // BLAST Paris 2023
    default: return 1.1; // newer/unknown events
  }
}

// Condition multiplier for a pattern-premium price - the pattern sheet
// stores one wear-agnostic price per seed (typically the best wear seen on
// the market), and the item's own wear scales it down from there. Mirrors
// wear_multiplier_for_float().
function wearMultiplierForFloat(floatValue) {
  if (typeof floatValue !== "number" || Number.isNaN(floatValue)) return 0.6;
  if (floatValue < 0.07) return 1.0; // Factory New
  if (floatValue < 0.15) return 0.94; // Minimal Wear
  if (floatValue < 0.38) return 0.84; // Field-Tested
  if (floatValue < 0.45) return 0.72; // Well-Worn
  return 0.6; // Battle-Scarred
}

// Finishes whose look (and therefore market value) actually depends on the
// pattern ID. Mirrors is_pattern_priced_finish().
const PATTERN_PRICED_FINISHES = [
  "Case Hardened", // blue gems
  "Heat Treated", // blue gems
  "Fade", // fade percentage (also Marble/Amber/Acid Fade)
  "Crimson Web", // web count/placement
  "Slaughter", // heart / diamond patterns
  "Kami", // Five-SeveN | Kami face pattern
  "Doppler" // within-phase patterns (also Gamma Doppler)
];
function isPatternPricedFinish(displayName) {
  return Boolean(displayName) && PATTERN_PRICED_FINISHES.some((f) => displayName.includes(f));
}

// Pattern ID used for pricing. Mirrors InventoryPricing::paint_seed(): only
// pattern-priced finishes return a seed; an explicit seed wins, otherwise
// the seed the game derives from the item id is used (item_id % 1000 + 1),
// so pricing matches the pattern shown in-game.
function paintSeedForPricing(displayName, paintSeed, itemId) {
  if (!isPatternPricedFinish(displayName)) return 0;
  if (paintSeed > 0) return paintSeed;
  const id = Number(itemId);
  return Number.isFinite(id) ? (id % 1000) + 1 : 0;
}

// Item value including applied-sticker uplift and the Souvenir condition
// multiplier. Mirrors InventoryPricing::display_value_cents() exactly. A
// StatTrak's base is already its StatTrak price (20 Dec 2026, see
// priceSheet.js), so nothing is added for it here. A Souvenir (12 Nov 2026) scales the GUN by its
// tournament multiplier and then adds the stickers: the multiplier used to
// scale the stickers too, which made EMS One 2014 souvenirs worth silly money.
//
// `stickerCentsList` should be each applied sticker's OWN static price-sheet
// value (not live-looked-up) - the app's sticker_price_cents() only ever
// reads the local sheet for this, never the network. For a souvenir, leave out
// the stickers its package put on it (see itemPricing.js): they are part of
// the souvenir's own price.
function displayValueCents(baseCents, { souvenir, tournamentEventId, stickerCentsList }) {
  if (!(baseCents > 0)) return baseCents;
  let upliftCents = 0;
  for (const cents of stickerCentsList || []) {
    if (cents > 0) upliftCents += Math.round(cents * STICKER_UPLIFT_PERCENT);
  }
  let total;
  if (souvenir) {
    total = baseCents * souvenirTournamentMultiplier(tournamentEventId || 0) + upliftCents;
  } else {
    total = baseCents + upliftCents;
  }
  return Math.round(total);
}

module.exports = {
  STICKER_UPLIFT_PERCENT,
  STATTRAK_GUN_FALLBACK,
  STATTRAK_KNIFE_FALLBACK,
  souvenirTournamentMultiplier,
  wearMultiplierForFloat,
  isPatternPricedFinish,
  paintSeedForPricing,
  displayValueCents
};
