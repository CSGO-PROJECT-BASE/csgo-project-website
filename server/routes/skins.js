// Skins list, collections, sources, tournaments, stickers, history.

"use strict";

const express = require("express");
const skinsDb = require("../lib/skinsDb");
const itemCatalog = require("../lib/itemCatalog");
const itemOrigins = require("../lib/itemOrigins");
const wear = require("../lib/wear");
const hostItems = require("../lib/hostItems");
const playerPictures = require("../lib/playerPictures");
const tournamentEvents = require("../lib/tournamentEvents");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

function num(value) {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
function bool(value) {
  return value === "true" || value === "1";
}
// Age filter is "days since acquired" - anything wildly out of a sane human
// range (negative, or absurdly large) is clamped rather than trusted as-is,
// same defensive-input reasoning as page/perPage in skinsDb.js.
function ageDays(value) {
  const n = num(value);
  if (n === undefined) return undefined;
  return Math.min(Math.max(Math.trunc(n), 0), 36500);
}

// The Stickers filter's 5 "Sticker N" selects (data-slot 0-4 in
// views/pages/csdb.ejs) - each independently optional. A slot's requested
// name is resolved to every sticker_def it could mean (itemCatalog.js) so
// skinsDb.js can filter in SQL without needing to know about the JSON
// catalog itself.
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

// "Highest/Lowest Value" - the two sort values skinsDb.js's SORTS map
// deliberately doesn't know about, since price is not a database column.
const VALUE_SORTS = ["highvalue", "lowvalue"];

// The "sort by value" path. The host values every matching item the
// launcher's way (server/lib/hostItems.js getValueOrder, which runs next to
// the database), this takes this page's slice of that order, and fetches
// the full rows for just those ids, in that order. When the host cannot
// value them, or the list is too long to price (valueOrderLimit), the page
// falls back to the newest-first order and says so.
async function fetchValueSortedPage(filters, sort) {
  let order = null;
  try {
    order = await hostItems.getValueOrder(filters, sort);
  } catch (e) {
    console.error("skins: value order not available:", e.message);
  }
  if (!order || order.tooMany) {
    const page = await skinsDb.listItems({ ...filters, sort: "newid" });
    return { ...page, valueOrderUnavailable: true, valueOrderLimit: order ? order.limit : null };
  }
  const perPage = skinsDb.clampPerPage(filters.perPage);
  const page = skinsDb.clampPage(filters.page);
  const pageIds = order.order.slice((page - 1) * perPage, (page - 1) * perPage + perPage).map((s) => s.itemId);

  const { items } = await skinsDb.listItemsByIds(pageIds);
  return { items, total: order.total, page, perPage };
}

// A picture from the host is used when the page may show it (server/index.js
// img-src: Steam's image servers); otherwise the website's own picture list.
function allowedImage(url) {
  return typeof url === "string" && /^https:\/\/[a-z0-9.-]+\.steamstatic\.com\//i.test(url) ? url : null;
}

router.get("/", async (req, res) => {
  try {
    const sort = typeof req.query.sort === "string" ? req.query.sort : "lowfloat";
    const filters = {
      search: typeof req.query.search === "string" ? req.query.search.slice(0, 100) : undefined,
      minFloat: num(req.query.minFloat),
      maxFloat: num(req.query.maxFloat),
      rarity: typeof req.query.rarity === "string" ? req.query.rarity : undefined,
      // Validated against the exact set skinsDb.listItems() branches on -
      // anything else (a stale bookmark, a hand-edited URL) is dropped
      // rather than rejected, same "ignore, don't error" treatment as the
      // Source filter's origin value just below.
      itemType: ["weapon", "knife", "glove"].includes(req.query.itemType) ? req.query.itemType : undefined,
      collection: typeof req.query.collection === "string" ? req.query.collection.slice(0, 190) : undefined,
      ownerSteamId: /^\d{17}$/.test(req.query.ownerSteamId) ? req.query.ownerSteamId : undefined,
      patternSeed: num(req.query.patternSeed),
      statTrak: bool(req.query.statTrak),
      souvenir: bool(req.query.souvenir),
      normal: bool(req.query.normal),
      // The Source filter now sends item_instances.origin values verbatim
      // (the dropdown is built from itemOrigins.FILTER_SOURCES, so it can
      // only offer real ones) - anything else is a stale bookmark or saved
      // filter naming a retired pre-mint source, and is dropped rather than
      // rejected, so the page still loads unfiltered.
      origin: itemOrigins.isValidSource(req.query.source) ? req.query.source : undefined,
      tournamentEventId: num(req.query.tournamentEventId),
      minAgeDays: ageDays(req.query.minAge),
      maxAgeDays: ageDays(req.query.maxAge),
      stickerSlots: parseStickerSlotFilters(req.query),
      sort,
      page: num(req.query.page),
      perPage: num(req.query.perPage)
    };

    const listed = VALUE_SORTS.includes(sort) ? await fetchValueSortedPage(filters, sort) : await skinsDb.listItems(filters);
    const { items, total, page, perPage } = listed;

    const ownerIds = items.map((item) => String(item.owner_steam_id));
    let avatars = new Map();
    try {
      avatars = await playerPictures.getPictures(ownerIds);
    } catch (e) {
      console.error("Failed to fetch owner avatars for skins page:", e.message);

    }

    // Every price, and the item details a launcher shows (name, rarity,
    // float, wear, pattern, StatTrak, stickers), come from the host for each
    // item on this page - the same place the launcher gets them (see
    // server/lib/hostItems.js). An item the host has no answer for keeps the
    // database's details and shows no price ("price unavailable").
    let fromHost = { ok: false, items: {}, stale: false, pricesAvailable: false };
    try {
      fromHost = await hostItems.getItems(items.map((item) => item.item_id));
    } catch (e) {
      console.error("skins: item prices not available from the host:", e.message);
    }

    const shaped = items.map((item) => {
      const h = fromHost.items[String(item.item_id)] || null;
      const name = h ? String(h.name || item.display_name) : item.display_name;
      const separator = name.indexOf(" | ");
      const weaponName = separator === -1 ? name : name.slice(0, separator);
      const skinName = separator === -1 ? "" : name.slice(separator + 3);
      const wearInfo = wear.wearForFloat(item.float_value);
      const ownerIdStr = String(item.owner_steam_id);
      const owner = avatars.get(ownerIdStr);
      const paintKit = item.paint_kit_override > 0 ? item.paint_kit_override : item.paint_kit;
      const statTrak = h ? Boolean(h.statTrak) : item.stattrak_count >= 0;
      const souvenir = h ? Boolean(h.souvenir) : Boolean(item.souvenir);
      const hostSkin = h && h.isSkin;

      const stickers = h
        ? (Array.isArray(h.stickers) ? h.stickers : []).map((s) => {
            const resolved = s.kit > 0 ? itemCatalog.resolveSticker(s.kit) : null;
            return {
              slot: s.slot,
              name: s.name || (resolved ? resolved.name : null),
              rarity: resolved ? resolved.rarity : null,
              image: allowedImage(s.image) || (resolved ? resolved.image : null),
              wear: s.wear,
              price: hostItems.centsToPrice(s.priceCents)
            };
          })
        : item.stickers.map((s) => {
            const resolved = itemCatalog.resolveSticker(s.sticker_def);
            return {
              slot: s.slot,
              name: resolved ? resolved.name : null,
              rarity: resolved ? resolved.rarity : null,
              image: resolved ? resolved.image : null,
              wear: s.wear,
              price: null
            };
          });

      return {
        itemId: item.item_id,
        weapon: weaponName,
        skin: skinName,
        displayName: name,
        image: (h && allowedImage(h.image)) || itemCatalog.resolveSkinImage(item.def_index, paintKit, name),
        rarity: h ? hostItems.raritySlug(h.rarity) : item.rarity,
        collection: item.collection_name || null,
        float: hostSkin && typeof h.floatValue === "number" ? h.floatValue : item.float_value,
        wear: hostSkin ? h.wear || null : wearInfo ? wearInfo.name : null,
        wearAbbr: hostSkin ? hostItems.wearAbbr(h.wear) : wearInfo ? wearInfo.abbr : null,
        seed: hostSkin && h.pattern != null ? h.pattern : item.paint_seed,
        statTrak,
        souvenir,
        nametag: (h ? h.nameTag : item.nametag) || null,
        tournament: souvenir ? tournamentEvents.nameForTournament(item.tournament_event_id) : null,
        origin: item.origin,
        originLabel: itemOrigins.labelForOrigin(item.origin),
        acquiredAt: item.created_at,
        owner: {
          steamId: ownerIdStr,
          personaName: item.persona_name || (owner && owner.personaName) || null,
          avatarUrl: (owner && owner.avatarUrl) || null
        },
        price: h ? hostItems.centsToPrice(h.priceCents) : null,
        inspectLink: null,
        stickers
      };
    });

    res.json({
      items: shaped,
      total,
      page,
      perPage,
      rankOffset: (page - 1) * perPage,
      pricesUnavailable: !fromHost.ok || !fromHost.pricesAvailable || Boolean(listed.valueOrderUnavailable),
      pricesStale: Boolean(fromHost.stale),
      // Set when a price sort was not done because the list is longer than this.
      // Launchers that do not know it still show their "newest are first" line,
      // because pricesUnavailable is true as well.
      valueSortLimit: listed.valueOrderLimit || null
    });
  } catch (e) {
    console.error("Failed to list skins:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/collections", async (req, res) => {
  try {
    const collections = await skinsDb.listCollections();
    res.json({ collections });
  } catch (e) {
    console.error("Failed to list skin collections:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Backs the Source filter dropdown. Served rather than hardcoded in
// views/pages/csdb.ejs so the option values and their labels come from the
// same list the origin filter above validates against - a source retired by
// a game-side migration disappears from the dropdown the moment it leaves
// itemOrigins.FILTER_SOURCES, instead of lingering as an option that
// silently returns an empty page. Mirrored by CSGO Exchange's identical
// /api/exchange/sources.
router.get("/sources", (req, res) => {
  res.json({ sources: itemOrigins.FILTER_SOURCES });
});

// Backs the Tournament filter dropdown - every tournament in
// tournamentEvents.js, plus any id this server actually holds an item from
// that the static table doesn't name yet (skinsDb.listSouvenirTournaments).
// See tournamentEvents.listAllTournaments for why the list is no longer
// narrowed to just what's owned. Mirrors CSGO Exchange's identical
// /api/exchange/tournaments route.
router.get("/tournaments", async (req, res) => {
  try {
    const ids = await skinsDb.listSouvenirTournaments();
    res.json({ tournaments: tournamentEvents.listAllTournaments(ids) });
  } catch (e) {
    console.error("Failed to list skin tournaments:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Backs the Stickers filter's 5 name dropdowns (views/pages/csdb.ejs) - the
// distinct set of sticker names actually applied to some qualifying item,
// resolved from skinsDb.js's raw sticker_def list the same way the main
// route resolves each item's own applied stickers.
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
    console.error("Failed to list applied sticker names:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Ownership history for one item's detail view (views/pages/csdb.ejs's
// #detailModal) - fetched lazily on open rather than joined into every row
// of the main list above, since most rows in a page of results are never
// opened. Real data throughout: ownership_history is the game server's own
// permanent transfer log (see sql/csgo_project_schema.sql), and
// lastSale (when present) is an actual past sale on this server's internal
// market - nothing here is estimated or fabricated.
router.get("/:itemId/history", async (req, res) => {
  const itemId = Number(req.params.itemId);
  if (!Number.isInteger(itemId) || itemId <= 0) {
    return res.status(400).json({ error: "invalid_item_id" });
  }
  try {
    const { history, lastSale } = await skinsDb.getItemHistory(itemId);
    const steamIds = new Set();
    for (const row of history) {
      if (row.previous_owner) steamIds.add(row.previous_owner);
      steamIds.add(row.new_owner);
    }
    let avatars = new Map();
    try {
      avatars = await playerPictures.getPictures([...steamIds]);
    } catch (e) {
      console.error("Failed to fetch owner avatars for item history:", e.message);
    }
    const nameFor = (steamId, ourName) => {
      if (!steamId) return null;
      const live = avatars.get(steamId);
      return {
        steamId,
        personaName: ourName || (live && live.personaName) || null,
        avatarUrl: (live && live.avatarUrl) || null
      };
    };
    res.json({
      history: history.map((row) => ({
        changedAt: row.changed_at,
        reason: row.reason,
        // ownership_history.reason has its own (wider, historical)
        // vocabulary - see itemOrigins.js. Labelled here at the boundary,
        // same as the item list's originLabel.
        reasonLabel: itemOrigins.labelForHistoryReason(row.reason),
        previousOwner: row.previous_owner ? nameFor(row.previous_owner, row.previous_owner_name) : null,
        newOwner: nameFor(row.new_owner, row.new_owner_name)
      })),
      lastSale
    });
  } catch (e) {
    console.error("Failed to load item history:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
