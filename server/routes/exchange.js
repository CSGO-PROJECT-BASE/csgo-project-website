"use strict";

// CSGO Exchange - a separate item-browsing page from the Skins Database
// (server/routes/skins.js). Reuses the same underlying item data and image
// system (server/lib/itemCatalog.js, the same DB tables) but its own query
// (server/lib/exchangeDb.js), its own route, and deliberately never
// computes a price or rank - see exchangeDb.js's header for why keeping the
// two apart is intentional, not an oversight. It DOES reuse one already-
// exported, read-only Skins Database function as-is (skinsDb.
// listAppliedStickerDefs, generic over item_type already) - needs no change
// to skinsDb.js itself (see its call site below).
//
// Ownership: this page shows every CURRENT owner of an exact item
// definition (server/lib/exchangeDb.js's getDefinitionOwnership, driven by
// the "N Copies" bubble in js/exchange.js's modal), not a single "the
// owner" line and not historical ownership_history - that's a deliberate
// product decision for Exchange specifically, see js/exchange.js's header.
const express = require("express");
const exchangeDb = require("../lib/exchangeDb");
const skinsDb = require("../lib/skinsDb");
const itemCatalog = require("../lib/itemCatalog");
const itemOrigins = require("../lib/itemOrigins");
const wear = require("../lib/wear");
const tournamentEvents = require("../lib/tournamentEvents");
const playerPictures = require("../lib/playerPictures");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

function num(value) {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
// Age filter is "days since acquired" - same clamp as skins.js's identical
// helper (kept as its own copy, not imported, per this page's "stay
// independently editable" convention).
function ageDays(value) {
  const n = num(value);
  if (n === undefined) return undefined;
  return Math.min(Math.max(Math.trunc(n), 0), 36500);
}
const WEAR_ABBRS = new Set(wear.BANDS.map((b) => b.abbr));
function parseConditions(value) {
  if (typeof value !== "string" || !value) return undefined;
  const list = value.split(",").map((s) => s.trim().toUpperCase()).filter((s) => WEAR_ABBRS.has(s));
  return list.length ? list : undefined;
}
// Quality (StatTrak/Souvenir/Normal) used to be a single value - the three
// checkboxes on the Quality filter (views/pages/exchange.ejs) can now all
// be checked at once, same "comma-separated list, OR'd together" shape as
// conditions/parseConditions just above, so e.g. "stattrak,souvenir"
// returns every StatTrak OR Souvenir item.
const QUALITY_VALUES = new Set(["stattrak", "souvenir", "normal"]);
function parseQualities(value) {
  if (typeof value !== "string" || !value) return undefined;
  const list = [...new Set(value.split(",").map((s) => s.trim().toLowerCase()).filter((s) => QUALITY_VALUES.has(s)))];
  return list.length ? list : undefined;
}
// Mirrors server/routes/skins.js's parseStickerSlotFilters exactly (same 5
// independently-optional "Sticker N" slots) - kept as its own copy rather
// than imported for the same reason as everything else in this file.
function parseStickerSlotFilters(query) {
  const filters = [];
  for (let slot = 0; slot < 5; slot++) {
    const raw = query[`sticker${slot}`];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const name = raw.trim().slice(0, 128);
    filters.push({ slot, defIndices: itemCatalog.resolveStickerDefsByName(name) });
  }
  return filters;
}

router.get("/", async (req, res) => {
  try {
    const { items, total, page, perPage } = await exchangeDb.listItems({
      search: typeof req.query.search === "string" ? req.query.search.slice(0, 100) : undefined,
      itemType: typeof req.query.itemType === "string" ? req.query.itemType.toLowerCase() : undefined,
      weapon: typeof req.query.weapon === "string" ? req.query.weapon.slice(0, 64) : undefined,
      skin: typeof req.query.skin === "string" ? req.query.skin.slice(0, 100) : undefined,
      minFloat: num(req.query.minFloat),
      maxFloat: num(req.query.maxFloat),
      conditions: parseConditions(req.query.conditions),
      patternSeed: num(req.query.patternSeed),
      rarity: typeof req.query.rarity === "string" ? req.query.rarity : undefined,
      collection: typeof req.query.collection === "string" ? req.query.collection.slice(0, 190) : undefined,
      qualities: parseQualities(req.query.quality),
      tournamentEventId: num(req.query.tournamentEventId),
      // Passed through as-is; exchangeDb.listItems validates it against
      // itemOrigins.FILTER_SOURCES (and ignores anything else) so remote
      // DB-API callers get the same whitelist - see its listItems().
      origin: typeof req.query.origin === "string" ? req.query.origin : undefined,
      ownerSteamId: /^\d{17}$/.test(req.query.ownerSteamId) ? req.query.ownerSteamId : undefined,
      minAgeDays: ageDays(req.query.minAge),
      maxAgeDays: ageDays(req.query.maxAge),
      stickerSlots: parseStickerSlotFilters(req.query),
      sort: typeof req.query.sort === "string" ? req.query.sort : "newid",
      page: num(req.query.page),
      perPage: num(req.query.perPage)
    });

    const shaped = items.map((item) => {
      const paintKit = item.paint_kit_override > 0 ? item.paint_kit_override : item.paint_kit;
      // A handful of item_definitions rows are tagged item_type=2 ("Agent")
      // in the shared game DB by mistake, the same kind of mislabeling this
      // file already works around for item_type=0 rows that are secretly
      // stickers (see exchangeDb.js's listItems()). Verified against this
      // server's actual data: every item_type=2 row it owns is really the
      // same weapon skin ("MP5-SD | Agent", from The CS20 Collection - its
      // skin name just happens to be "Agent"), not a real Steam Agent
      // character item, which is why the Item Type filter no longer offers
      // "Agents" at all (views/pages/exchange.ejs). display_name containing
      // " | " is the tell: a real Agent's name never has that shape, only a
      // Weapon | Skin name does.
      const isMislabeledAgentSkin = item.item_type === 2 && item.display_name.includes(" | ");
      // A handful of container rows (Autograph Capsules, Souvenir Packages,
      // sticker capsules, etc) are tagged item_type=0 in the shared game DB
      // even though they're really Cases - see exchangeDb.js's listItems()
      // "case" branch for the full list. Detect them here so they render as
      // Cases (resolveOtherItemImage, not resolveSkinImage which would fall
      // through to the diamond fallback icon) and don't get a weapon/skin
      // split, float, StatTrak flag or seed applied by mistake below.
      const isMislabeledCaseContainer = item.item_type === 0 && item.collection_name === "Cases";
      // Same mislabel, different shape: some sticker capsules are tagged
      // item_type=1 (Sticker) in the shared game DB. They can't be told
      // apart from real stickers by item_type or by def_index (verified:
      // 177 def_index values collide between the sticker catalog and the
      // crates category), but every real sticker's display_name starts
      // with "Sticker | " (verified against all 11,134 sticker-catalog
      // entries), so anything item_type=1 without that prefix is one of
      // these containers. Without this branch, resolveSticker() below
      // would return whatever real sticker happens to share the same
      // def_index and OVERRIDE the row's real display_name/rarity/image
      // (see the displayName/rarity fallback further down).
      const isMislabeledStickerCapsule = item.item_type === 1 && !item.display_name.startsWith("Sticker | ");
      const isCaseContainer = isMislabeledCaseContainer || isMislabeledStickerCapsule;
      // "Case" splits into two labels for the tile/modal badge - weapon
      // Cases (Chroma Case, souvenir packages, gift/parcel/pallet, souvenir
      // highlight packages) stay labelled Case, and everything else in the
      // container bucket (sticker capsules, autograph capsules) reads
      // "Capsule". Same name-based split as the Item Type filter's
      // "capsule" vs "case" branches in exchangeDb.js, so the badge on
      // each tile lines up with the filter that would surface it.
      const isCapsule =
        (item.item_type === 4 || isMislabeledCaseContainer || isMislabeledStickerCapsule) &&
        !/(Case|Package|Parcel|Pallet|Souvenir Highlight)/i.test(item.display_name);
      const isSkin = (item.item_type === 0 && !isMislabeledCaseContainer) || isMislabeledAgentSkin;
      const isSticker = item.item_type === 1 && !isMislabeledStickerCapsule;

      let image;
      let stickerInfo = null;
      if (isSkin) {
        image = itemCatalog.resolveSkinImage(item.def_index, paintKit, item.display_name);
      } else if (isSticker) {
        stickerInfo = itemCatalog.resolveSticker(item.def_index);
        image = stickerInfo ? stickerInfo.image : null;
      } else {
        image = itemCatalog.resolveOtherItemImage(item.display_name, item.def_index);
      }

      let weaponName = null;
      let skinName = null;
      if (isSkin) {
        const separator = item.display_name.indexOf(" | ");
        weaponName = separator === -1 ? item.display_name : item.display_name.slice(0, separator);
        skinName = separator === -1 ? "" : item.display_name.slice(separator + 3);
      }

      // One entry per unique catalog item (exchangeDb.listItems groups by
      // definition) - no per-instance fields here at all. Float/seed/
      // applied stickers/owner live in the modal's Owners panel
      // (/definitions/:id/owners below), where the user picks an exterior
      // and sees each copy. statTrakCopies/souvenirCopies let the front end
      // tag a tile whose copies are ALL StatTrak/Souvenir without implying
      // anything about a mixed set.
      return {
        definitionId: item.definition_id,
        copyCount: item.copy_count,
        itemType: isMislabeledAgentSkin ? "Skin" : isCapsule ? "Capsule" : isCaseContainer ? "Case" : item.item_type_name,
        displayName: (isSticker && stickerInfo) ? stickerInfo.name : item.display_name,
        image,
        rarity: item.rarity,
        collection: item.collection_name || null,
        weapon: weaponName,
        skin: skinName,
        // Cases/containers/stickers have no float, so the modal skips the
        // exterior selector for them - same test getDefinitionOwnership uses.
        hasFloat: isSkin,
        statTrakCopies: isSkin ? item.stattrak_copies : 0,
        souvenirCopies: isSkin ? item.souvenir_copies : 0
      };
    });

    res.json({ items: shaped, total, page, perPage });
  } catch (e) {
    console.error("Failed to list exchange items:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/collections", async (req, res) => {
  try {
    const collections = await exchangeDb.listCollections();
    res.json({ collections });
  } catch (e) {
    console.error("Failed to list exchange collections:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/weapons", async (req, res) => {
  try {
    const weapons = await exchangeDb.listWeapons();
    res.json({ weapons });
  } catch (e) {
    console.error("Failed to list exchange weapons:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Backs the Source filter dropdown, from the same list exchangeDb.js
// validates against - mirrors the Skins Database's identical
// /api/skins/sources. See server/lib/itemOrigins.js.
router.get("/sources", (req, res) => {
  res.json({ sources: itemOrigins.FILTER_SOURCES });
});

// Backs the Tournament filter dropdown - every tournament in
// tournamentEvents.js, plus any id this server actually holds an item from
// that the static table doesn't name yet (exchangeDb.listSouvenirTournaments).
// See tournamentEvents.listAllTournaments for why the list is no longer
// narrowed to just what's owned.
router.get("/tournaments", async (req, res) => {
  try {
    const ids = await exchangeDb.listSouvenirTournaments();
    res.json({ tournaments: tournamentEvents.listAllTournaments(ids) });
  } catch (e) {
    console.error("Failed to list exchange tournaments:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Backs the Stickers filter's 5 name dropdowns - identical query to the
// Skins Database's own /api/skins/stickers (server/routes/skins.js), reused
// as-is rather than re-implemented: skinsDb.listAppliedStickerDefs() is
// already scoped to item_type=Skin (the only item type stickers actually
// attach to), which is exactly what Exchange's own Stickers filter needs
// too, regardless of what item_type the surrounding search is browsing.
router.get("/stickers", async (req, res) => {
  try {
    const defs = await skinsDb.listAppliedStickerDefs();
    const names = new Set();
    for (const def of defs) {
      const resolved = itemCatalog.resolveSticker(def);
      if (resolved && resolved.name) names.add(resolved.name);
    }
    res.json({ stickers: Array.from(names).sort((a, b) => a.localeCompare(b)) });
  } catch (e) {
    console.error("Failed to list exchange applied sticker names:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Current owners of every qualifying instance of one exact item definition -
// backs the "N Copies" bubble in the item detail modal (js/exchange.js).
// exchangeDb.getDefinitionOwnership() already did the real DB work (total,
// per-wear-band counts, the capped row list); this just resolves each row's
// owner to a live Steam avatar/persona (same batched, cached lookup every
// other avatar fetch on the site uses) and shapes it for the front end.
// Deliberately CURRENT owners only, no history - see this file's header.
router.get("/definitions/:definitionId/owners", async (req, res) => {
  const definitionId = Number(req.params.definitionId);
  if (!Number.isInteger(definitionId) || definitionId <= 0) {
    return res.status(400).json({ error: "invalid_definition_id" });
  }
  try {
    const result = await exchangeDb.getDefinitionOwnership(definitionId);
    if (!result) return res.status(404).json({ error: "not_found" });

    const ownerIds = result.rows.map((r) => String(r.owner_steam_id));
    let avatars = new Map();
    try {
      avatars = await playerPictures.getPictures(ownerIds);
    } catch (e) {
      console.error("Failed to fetch owner avatars for exchange definition owners:", e.message);
    }

    const owners = result.rows.map((row) => {
      const steamId = String(row.owner_steam_id);
      const live = avatars.get(steamId);
      const wearInfo = result.hasFloat ? wear.wearForFloat(row.float_value) : null;
      // Applied stickers per copy - name/image/wear only, never a price
      // (see exchangeDb.js's header for why sticker display is deliberate).
      const stickers = (row.stickers || [])
        .map((s) => {
          const resolved = itemCatalog.resolveSticker(s.sticker_def);
          if (!resolved) return null;
          return { slot: s.slot, name: resolved.name, image: resolved.image, wear: s.wear };
        })
        .filter(Boolean);
      return {
        itemId: row.item_id,
        float: result.hasFloat ? row.float_value : null,
        wear: wearInfo ? wearInfo.name : null,
        wearAbbr: wearInfo ? wearInfo.abbr : null,
        seed: result.hasFloat ? row.paint_seed : null,
        statTrak: result.hasFloat ? row.stattrak_count >= 0 : false,
        souvenir: result.hasFloat ? Boolean(row.souvenir) : false,
        stickers,
        owner: {
          steamId,
          personaName: row.persona_name || (live && live.personaName) || null,
          avatarUrl: (live && live.avatarUrl) || null
        }
      };
    });

    res.json({
      definitionId,
      displayName: result.displayName,
      hasFloat: result.hasFloat,
      total: result.total,
      byWear: result.byWear,
      truncated: result.truncated,
      owners
    });
  } catch (e) {
    console.error("Failed to load exchange definition owners:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
