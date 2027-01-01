// NOT USED: an older way to work out the price of an item. Only its test loads
// it.

"use strict";

const priceSheet = require("./priceSheet");
const priceRules = require("./priceRules");
const itemCatalog = require("./itemCatalog");
const wear = require("./wear");

// Every sticker the game puts on a souvenir, with its tournament. Made by
// launcher/tools/generate_souvenir_sticker_kits.py from the game's items_game.
const SOUVENIR_STICKER_KITS = require("../data/souvenir-sticker-kits.json");

function isSouvenirPackageSticker(defIndex, tournamentEventId) {
  const event = SOUVENIR_STICKER_KITS[String(defIndex)];
  return event !== undefined && event === Number(tournamentEventId);
}

// Price-sheet-only value for an item, in cents - mirrors
// InventoryPricing::local_cents() + display_value_cents(), same formula
// server/routes/skins.js runs per-page for the "Price" column. Deliberately
// skips the live-CSFloat fallback that route also applies for sheet misses
// (see livePrice.js): this is used to build a sort key across the WHOLE
// filtered catalog (server/lib/skinsDb.js's listPriceSortFields), potentially
// thousands of items, and firing a live lookup per item just to order them
// would be far too slow - the price sheet already covers ~99% of real items,
// so it's an accurate proxy for sort purposes even though the one displayed
// on the page itself is more precise for the handful of misses.
//
// `item` needs: displayName, rarity (slug), floatValue, defIndex, paintKit,
// paintSeed, itemId, statTrak, souvenir, tournamentEventId, stickerDefs
// (array of sticker_def ints, or empty).
function computeSortValueCents(item) {
  const wearInfo = wear.wearForFloat(item.floatValue);
  const rawBaseCents = priceSheet.localCentsForItem({
    displayName: item.displayName,
    rarity: item.rarity,
    wear: wearInfo ? wearInfo.name : null,
    defIndex: item.defIndex,
    paintKit: item.paintKit,
    paintSeed: item.paintSeed,
    itemId: item.itemId,
    float: item.floatValue,
    // 20 Dec 2026: a StatTrak takes its own market price here, so nothing is
    // added for it below.
    statTrak: item.statTrak,
    souvenir: item.souvenir
  });
  if (rawBaseCents == null) return null;

  // A souvenir's own stickers (the ones its package put on) add nothing: they
  // are part of the souvenir's price. Stickers a player added still count.
  // Mirrors InventoryPricing::display_value_cents() (12 Nov 2026).
  const stickerCentsList = (item.stickerDefs || [])
    .filter((defIndex) => !(item.souvenir && isSouvenirPackageSticker(defIndex, item.tournamentEventId)))
    .map((defIndex) => {
      const resolved = itemCatalog.resolveSticker(defIndex);
      return resolved ? priceSheet.priceForSticker(resolved.name) : null;
    })
    .filter((cents) => cents != null);

  return priceRules.displayValueCents(rawBaseCents, {
    statTrak: item.statTrak,
    souvenir: item.souvenir,
    tournamentEventId: item.tournamentEventId,
    stickerCentsList
  });
}

module.exports = { computeSortValueCents, isSouvenirPackageSticker };
