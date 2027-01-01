// One player's items.

"use strict";

const express = require("express");
const inventoryDb = require("../lib/inventoryDb");
const itemCatalog = require("../lib/itemCatalog");
const wear = require("../lib/wear");
const hostItems = require("../lib/hostItems");
const { STICKER_DISPLAY_PREFIX } = require("../lib/itemClassification");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

const ITEM_TYPE_NAMES = { 0: "Skin", 1: "Sticker", 2: "Agent", 3: "Graffiti", 4: "Case", 5: "Key", 6: "Music Kit" };

// Weapon Cases vs Sticker/Autograph Capsules - one "container" bucket, split
// by name the same way routes/exchange.js's isCapsule does, so a given real
// item reads the same category on both pages.
function capsuleOrCaseLabel(displayName) {
  return /(Case|Package|Parcel|Pallet|Souvenir Highlight)/i.test(displayName) ? "Case" : "Capsule";
}

// A picture from the host is used when it is one the page is allowed to show
// (server/index.js's img-src: Steam's image servers); otherwise the
// website's own picture lists, which come from the same source.
function allowedImage(url) {
  return typeof url === "string" && /^https:\/\/[a-z0-9.-]+\.steamstatic\.com\//i.test(url) ? url : null;
}

// One item from the host (the launcher's own description of it - see
// server/lib/hostItems.js) in the shape js/inventory.js draws. Every number
// and detail here is the host's: name, rarity, float, wear, pattern,
// StatTrak, price, stickers and their prices. Only the picture can fall back
// to the website's own list, and the float medal comes from the database the
// same way the launcher's does.
function itemFromHost(h, floatRanks) {
  const name = String(h.name || "");
  const separator = name.indexOf(" | ");
  const hostType = String(h.itemType || "Skin");
  const isSkin = Boolean(h.isSkin);
  // The launcher files coins, pins and trophies (the "Collectibles"
  // collection) with the containers; the website has always called them
  // Collectible, so that word is kept.
  const itemType = hostType === "Case" && h.collection === "Collectibles" ? "Collectible" : hostType;
  const weaponName = hostType === "Skin" ? (separator === -1 ? name : name.slice(0, separator)) : null;
  const skinName = hostType === "Skin" && separator !== -1 ? name.slice(separator + 3) : hostType === "Skin" ? "" : null;
  const paintIndex = Number(h.paintIndex) || 0;
  const fallbackImage =
    hostType === "Skin"
      ? itemCatalog.resolveSkinImage(0, paintIndex, name) || itemCatalog.resolveOtherItemImage(name, 0)
      : itemCatalog.resolveOtherItemImage(name, 0);
  const floatRank = floatRanks[h.id] || null;
  const item = {
    itemId: Number(h.id),
    itemType,
    weapon: weaponName,
    skin: skinName,
    displayName: name,
    image: allowedImage(h.image) || fallbackImage || null,
    rarity: hostItems.raritySlug(h.rarity),
    collection: h.collection || null,
    float: isSkin && typeof h.floatValue === "number" ? h.floatValue : null,
    wear: isSkin ? h.wear || null : null,
    wearAbbr: isSkin ? hostItems.wearAbbr(h.wear) : null,
    seed: isSkin && h.pattern != null ? h.pattern : null,
    statTrak: Boolean(h.statTrak),
    statTrakKills: Number(h.statTrakKills) || 0,
    souvenir: Boolean(h.souvenir),
    nametag: h.nameTag || null,
    acquiredAt: h.acquiredAt,
    price: hostItems.centsToPrice(h.priceCents),
    patternTier: Number(h.patternTier) || 0,
    patternLabel: h.patternLabel || "",
    floatRank: floatRank ? floatRank.rank : null,
    floatRankTotal: floatRank ? floatRank.total : null,
    stickers: (Array.isArray(h.stickers) ? h.stickers : []).map((s) => {
      const fromCatalog = s.kit > 0 ? itemCatalog.resolveSticker(s.kit) : null;
      return {
        slot: s.slot,
        name: s.name || (fromCatalog ? fromCatalog.name : null),
        image: allowedImage(s.image) || (fromCatalog ? fromCatalog.image : null),
        wear: s.wear,
        price: hostItems.centsToPrice(s.priceCents)
      };
    })
  };
  if (h.isStorageUnit) {
    // The launcher shows a unit's contents as one figure on the unit and
    // counts them in the total; the stored items themselves are not listed.
    item.storedCount = Number(h.storedCount) || 0;
    item.storedValue = hostItems.centsToPrice(h.storedValueCents);
  }
  return item;
}

// Only when the host cannot be reached and has never answered for this
// player: the items straight from the database, with no prices at all
// ("price unavailable") rather than a number worked out some other way.
function itemFromDatabase(item) {
  const isMislabeledAgentSkin = item.item_type === 2 && item.display_name.includes(" | ");
  const typeName = isMislabeledAgentSkin ? "Skin" : ITEM_TYPE_NAMES[item.item_type] || "Skin";
  const base = {
    itemId: item.item_id,
    itemType: typeName,
    weapon: null,
    skin: null,
    displayName: item.display_name,
    image: null,
    rarity: item.rarity,
    collection: item.collection_name || null,
    float: null,
    wear: null,
    wearAbbr: null,
    seed: null,
    statTrak: false,
    souvenir: false,
    nametag: item.nametag || null,
    acquiredAt: item.created_at,
    price: null,
    stickers: []
  };
  if (item.item_type === 0 || isMislabeledAgentSkin) {
    const paintKit = item.paint_kit_override > 0 ? item.paint_kit_override : item.paint_kit;
    const skinImage = itemCatalog.resolveSkinImage(item.def_index, paintKit, item.display_name);
    if (!skinImage) {
      const isSticker = item.display_name.startsWith(STICKER_DISPLAY_PREFIX);
      const sticker = isSticker && item.def_index > 0 ? itemCatalog.resolveSticker(item.def_index) : null;
      const other = sticker ? null : itemCatalog.resolveOtherItemImage(item.display_name, item.def_index);
      if (sticker || other) {
        const isCaseContainer = !sticker && item.collection_name === "Cases";
        return {
          ...base,
          itemType: sticker ? "Sticker" : isCaseContainer ? capsuleOrCaseLabel(item.display_name) : "Collectible",
          image: sticker ? sticker.image : other
        };
      }
    }
    const separator = item.display_name.indexOf(" | ");
    const wearInfo = wear.wearForFloat(item.float_value);
    return {
      ...base,
      weapon: separator === -1 ? item.display_name : item.display_name.slice(0, separator),
      skin: separator === -1 ? "" : item.display_name.slice(separator + 3),
      image: skinImage,
      float: item.float_value,
      wear: wearInfo ? wearInfo.name : null,
      wearAbbr: wearInfo ? wearInfo.abbr : null,
      seed: item.paint_seed > 0 ? item.paint_seed : null,
      statTrak: item.stattrak_count >= 0,
      souvenir: Boolean(item.souvenir),
      stickers: item.stickers.map((s) => {
        const resolved = itemCatalog.resolveSticker(s.sticker_def);
        return { slot: s.slot, name: resolved ? resolved.name : null, image: resolved ? resolved.image : null, wear: s.wear, price: null };
      })
    };
  }
  if (item.item_type === 1) {
    if (!item.display_name.startsWith(STICKER_DISPLAY_PREFIX)) {
      return { ...base, itemType: capsuleOrCaseLabel(item.display_name), image: itemCatalog.resolveOtherItemImage(item.display_name, item.def_index) };
    }
    const resolved = itemCatalog.resolveSticker(item.def_index);
    return { ...base, image: resolved ? resolved.image : null };
  }
  return { ...base, image: itemCatalog.resolveOtherItemImage(item.display_name, item.def_index) };
}

router.get("/", async (req, res) => {
  try {
    const steamId = typeof req.query.steamId === "string" ? req.query.steamId : req.session.steamId;
    if (!/^\d{17}$/.test(steamId)) {
      return res.status(400).json({ error: "invalid_steam_id" });
    }

    // The "Rank #1/#2/#3" badge is decoration on top of a real inventory
    // listing - a failure here hides the badges and nothing else.
    let floatRanks = {};
    try {
      floatRanks = await inventoryDb.getFloatRanks(steamId);
    } catch (e) {
      console.error("Failed to compute inventory float ranks (badges hidden, inventory unaffected):", e.message);
    }

    // The launcher's own view of this inventory, from the host.
    const fromHost = await hostItems.getInventory(steamId);
    if (fromHost.ok) {
      // The launcher's grid leaves out items put away in a storage unit and
      // stock guns carrying a sticker; the host marks those "shown: false".
      const items = fromHost.items.filter((h) => h.shown !== false).map((h) => itemFromHost(h, floatRanks || {}));
      return res.json({
        items,
        total: items.length,
        // The launcher's own total: shown items plus what the storage units
        // hold, in US dollars.
        totalValue: hostItems.centsToPrice(fromHost.totalCents),
        pricesPending: fromHost.pendingPrices > 0,
        pricesUnavailable: !fromHost.pricesAvailable,
        pricesStale: Boolean(fromHost.stale)
      });
    }

    const rows = await inventoryDb.listInventory(steamId);
    const items = rows.map(itemFromDatabase);
    res.json({ items, total: items.length, totalValue: null, pricesPending: false, pricesUnavailable: true, pricesStale: false });
  } catch (e) {
    console.error("Failed to list inventory:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
module.exports._itemFromHost = itemFromHost;
