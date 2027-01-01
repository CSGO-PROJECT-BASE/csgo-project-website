// The database questions behind Skins.

"use strict";

const { getPool, isConfigured } = require("./db");
const { repairMojibakeName } = require("./displayName");
const { makeRemoteProxy } = require("./dbApiClient");
const { escapeLikePattern } = require("./sqlLike");
const {
  glovesWhereFragment,
  gloveParams,
  KNIVES_GLOVES_COLLECTION,
  STICKER_NAME_PREFIX,
  AUTOGRAPH_CAPSULE_NAME_PREFIX
} = require("./itemClassification");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const { RARITY_SLUGS, RARITY_INDEX, rarityFromNumber } = require("./rarity");

const ITEM_TYPE_SKIN = 0;

// Item Type: "weapon"/"knife"/"glove" all live under item_type=0 - the only
// thing that actually splits them is collection_name and, within
// "Knives & Gloves", which exact weapon name is a glove vs a knife. Same
// split, same glove name list, as CSGO Exchange's identical Item Type filter
// (server/lib/exchangeDb.js) - both pull the shared name list and fragment
// builders from server/lib/itemClassification.js now, so the two filters
// can no longer drift apart the way two independent copies of the same list
// eventually would (see that file's header for the full reasoning).

const SORTS = {
  lowfloat: "ii.float_value ASC",
  highfloat: "ii.float_value DESC",
  newid: "ii.item_id DESC",
  oldid: "ii.item_id ASC"
};
// "highvalue"/"lowvalue" (server/views/pages/csdb.ejs's sort select) are
// deliberately not in here - price isn't a column this file's queries can
// ORDER BY (see listPriceSortFields below), so server/routes/skins.js
// intercepts those two sort values itself before ever calling listItems().



// The largest page size the Skins Database UI itself ever offers
// (#perPageSelect's options top out at 100) - was 20000 back when this page
// loaded the entire catalog in one request and paginated client-side (see
// js/csdb.js's history). Now that pagination is real, capping here too
// (not just trusting the client to only ever ask for <=100) matters: without
// it, a crafted ?perPage=20000 request would still force the same
// several-thousand-row payload and query cost this migration exists to
// avoid - see task 11 of the audit this came out of ("pagination values
// should have sensible maximum limits").
const MAX_PER_PAGE = 100;
// Real result sets top out around a few thousand rows / MAX_PER_PAGE, so a
// legitimate last page is always a small number - this just stops someone
// requesting e.g. ?page=999999999 and forcing MySQL to compute (and then
// discard) a many-million-row OFFSET on every request.
const MAX_PAGE = 5000;

function clampPerPage(value) {
  return Math.min(Math.max(Number(value) || 50, 1), MAX_PER_PAGE);
}
function clampPage(value) {
  return Math.min(Math.max(Number(value) || 1, 1), MAX_PAGE);
}

// Builds the WHERE clause + params shared by every query below that scans
// item_instances/item_definitions - listItems' page query, its COUNT(*), and
// (for the "sort by value" path, which needs every matching row rather than
// one page of them) listPriceSortFields. Pulled out so those can't drift
// apart the way two independent copies of this ~100-line filter set
// eventually would.
function buildFilterWhere(filters) {
  // 'launcher' origin means the game never recorded how the item was
  // acquired (mostly legacy items from before origin tracking existed) -
  // shown elsewhere as "Unknown" and excluded here entirely per request.
  //
  // A handful of sticker definitions are miscategorised as item_type=0 in
  // the shared game DB (verified live: 13 "Sticker | ..." names, 16 owned
  // instances) - they render as a "★ Sticker" row with the sticker's own
  // name split across the weapon/skin columns and a bare diamond fallback
  // icon (stickers aren't in skin-images.json), not a real gun/knife/glove.
  // The app's own tools/generate_price_sheet.ps1 hits the same DB quirk and
  // excludes it the same way (Test-IsSkin's "Sticker | *" check) - this
  // mirrors that rather than trusting item_type alone.
  //
  // Same quirk, same fix, for Autograph Capsules: also item_type=0 in the
  // shared game DB despite being a container, not a skin - without this they
  // show up as a bare diamond-icon row (capsules aren't in skin-images.json
  // either) filling entire pages of the Skins Database with duplicate-looking
  // "★ Autograph Capsule | <Team> | <Event>" rows.
  //
  // db102new confirms the real pattern behind both of the above: every
  // item_type=0 straggler that isn't a genuine weapon/knife/glove - not just
  // Autograph Capsules, but also Souvenir Packages, sticker-sheet "Boston
  // 2018 ... (Holo/Foil)" rows, and "Pallet of Presents" - shares
  // collection_name='Cases' (verified against db102new's item_definitions:
  // every one of its item_type=0 rows with collection_name='Cases' is one of
  // these, zero are real skins). Excluding by collection_name catches all of
  // them at once, present and future, instead of chasing each container's
  // display_name individually - the two name-based checks above are kept
  // anyway as belt-and-suspenders (Stickers use collection_name='Stickers',
  // untouched by this; Autograph Capsule is now redundant with this check
  // but harmless to leave in).
  const where = [
    "ii.deleted = 0",
    "id.item_type = ?",
    "ii.origin NOT IN ('admin_spawn', 'launcher')",
    `id.display_name NOT LIKE '${STICKER_NAME_PREFIX}'`,
    `id.display_name NOT LIKE '${AUTOGRAPH_CAPSULE_NAME_PREFIX}'`,
    "id.collection_name != 'Cases'",
    // Default/vanilla weapons (no finish applied - e.g. a bare "Desert
    // Eagle" or "AK-47") are item_type=0 too, so nothing above catches
    // them - they showed up as a "★ <Weapon>" row with a bare diamond
    // fallback icon (no skin, so no skin-images.json entry either),
    // filling the Skins Database with entries that aren't skins at all.
    // Every genuine skin's display_name is always "Weapon | Finish" -
    // requiring the separator excludes vanilla weapons without risking the
    // ~150 Doppler-family items whose def_index/paint_kit columns are 0
    // (see itemCatalog.js) but whose display_name still has the real
    // finish name resolved correctly.
    "id.display_name LIKE '%|%'"
  ];
  const params = [ITEM_TYPE_SKIN];

  // Weapons must exclude the whole Knives & Gloves collection (knives and
  // gloves both live there); knife/glove then split that collection by the
  // glove name list above - same three branches as exchangeDb.js's
  // identical filter.
  if (filters.itemType === "weapon") {
    where.push("id.collection_name != ?");
    params.push(KNIVES_GLOVES_COLLECTION);
  } else if (filters.itemType === "knife") {
    where.push("id.collection_name = ?", `NOT ${glovesWhereFragment()}`);
    params.push(KNIVES_GLOVES_COLLECTION, ...gloveParams());
  } else if (filters.itemType === "glove") {
    where.push("id.collection_name = ?", glovesWhereFragment());
    params.push(KNIVES_GLOVES_COLLECTION, ...gloveParams());
  }

  if (filters.search) {
    where.push("id.display_name LIKE ?");
    params.push(`%${escapeLikePattern(filters.search)}%`);
  }
  if (typeof filters.minFloat === "number") {
    where.push("ii.float_value >= ?");
    params.push(filters.minFloat);
  }
  if (typeof filters.maxFloat === "number") {
    where.push("ii.float_value <= ?");
    params.push(filters.maxFloat);
  }
  if (filters.rarity) {
    // A rarity we do not know finds nothing (-1 is no item's rarity). It used
    // to be skipped, which showed everything as if it all matched.
    where.push("id.rarity = ?");
    params.push(RARITY_INDEX[filters.rarity] ?? -1);
  }
  if (filters.collection) {
    where.push("id.collection_name = ?");
    params.push(filters.collection);
  }
  if (filters.ownerSteamId) {
    where.push("ii.owner_steam_id = ?");
    params.push(filters.ownerSteamId);
  }
  if (typeof filters.patternSeed === "number") {
    where.push("ii.paint_seed = ?");
    params.push(filters.patternSeed);
  }
  // Already an item_instances.origin value, validated against
  // server/lib/itemOrigins.js's FILTER_SOURCES by the caller
  // (server/routes/skins.js) - there is no longer any UI-slug-to-DB-value
  // translation step on either side of the request.
  if (filters.origin) {
    where.push("ii.origin = ?");
    params.push(filters.origin);
  }
  // Tournament: only ever meaningful for a Souvenir (tournament_event_id is
  // 0 on every non-Souvenir row), but the filter itself doesn't need to
  // also require souvenir=1 - a real Souvenir package is the only kind of
  // row that can ever have a positive id here in the first place.
  if (typeof filters.tournamentEventId === "number") {
    where.push("ii.tournament_event_id = ?");
    params.push(filters.tournamentEventId);
  }
  // Age is "days since acquired", derived from created_at - min age N days
  // means "acquired at or before N days ago" (an upper bound on
  // created_at), max age is the mirror image.
  if (typeof filters.minAgeDays === "number") {
    where.push("ii.created_at <= ?");
    params.push(Math.floor(Date.now() / 1000) - filters.minAgeDays * 86400);
  }
  if (typeof filters.maxAgeDays === "number") {
    where.push("ii.created_at >= ?");
    params.push(Math.floor(Date.now() / 1000) - filters.maxAgeDays * 86400);
  }
  // One EXISTS per selected sticker slot (js/csdb.js's 5 "Sticker N" selects,
  // each independently optional) - every slot filter that's set must match
  // (AND across slots), same as the old client-side .every() check. A name
  // can resolve to more than one sticker_def (see itemCatalog.js), hence the
  // IN (...) rather than a plain equality.
  (filters.stickerSlots || []).forEach((f) => {
    const placeholders = f.defIndices.map(() => "?").join(",");
    where.push(
      `EXISTS (SELECT 1 FROM item_stickers ist WHERE ist.item_id = ii.item_id AND ist.slot = ? AND ist.sticker_def IN (${placeholders}))`
    );
    params.push(f.slot, ...f.defIndices);
  });

  const specialClauses = [];
  if (filters.statTrak) specialClauses.push("ii.stattrak_count >= 0");
  if (filters.souvenir) specialClauses.push("ii.souvenir = 1");
  if (filters.normal) specialClauses.push("(ii.stattrak_count < 0 AND ii.souvenir = 0)");
  if (specialClauses.length) {
    where.push(`(${specialClauses.join(" OR ")})`);
  }

  return { whereSql: where.join(" AND "), params };
}

// The list of the Skins pages, with the filters.
async function listItems(filters) {
  if (!isConfigured()) {
    return { items: [], total: 0, page: 1, perPage: MAX_PER_PAGE };
  }

  // A sticker-slot filter for a name the catalog doesn't actually have
  // (resolveStickerDefsByName found nothing) can never match any row - skip
  // the query entirely rather than building a SQL "IN ()" with zero values
  // (invalid syntax) or, worse, one that happens to match everything.
  if (filters.stickerSlots && filters.stickerSlots.some((f) => !f.defIndices.length)) {
    const perPage = clampPerPage(filters.perPage);
    return { items: [], total: 0, page: clampPage(filters.page), perPage };
  }

  const { whereSql, params } = buildFilterWhere(filters);
  // Own keys only, as in exchangeDb.js: ?sort=constructor must not reach ORDER BY.
  const orderSql = Object.hasOwn(SORTS, filters.sort) ? SORTS[filters.sort] : SORTS.lowfloat;
  const perPage = clampPerPage(filters.perPage);
  const page = clampPage(filters.page);
  const offset = (page - 1) * perPage;

  const pool = getPool();

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM item_instances ii JOIN item_definitions id ON id.definition_id = ii.definition_id WHERE ${whereSql}`,
    params
  );
  const total = countRows[0] ? Number(countRows[0].total) : 0;

  // paint_kit_override is the per-instance REAL paint kit (set at insert
  // time, e.g. for Doppler phases and some gloves whose shared definition
  // row never gets one resolved) - the app's own InventoryItem.paintKit is
  // populated from this column, not the definition's, so it takes priority
  // over id.paint_kit wherever this row's paint kit is used (see
  // routes/skins.js).
  const [rows] = await pool.query(
    `SELECT ii.item_id, ii.float_value, ii.paint_seed, ii.stattrak_count, ii.nametag, ii.souvenir,
            ii.tournament_event_id, ii.paint_kit_override,
            ii.created_at, ii.origin, CAST(ii.owner_steam_id AS CHAR) AS owner_steam_id,
            id.display_name, id.def_index, id.paint_kit, id.rarity, id.collection_name,
            COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     LEFT JOIN website_players p ON p.steam_id = ii.owner_steam_id
     WHERE ${whereSql}
     ORDER BY ${orderSql}
     LIMIT ? OFFSET ?`,
    [...params, perPage, offset]
  );

  let stickersByItem = new Map();
  if (rows.length) {
    const itemIds = rows.map((r) => r.item_id);
    const placeholders = itemIds.map(() => "?").join(",");
    const [stickerRows] = await pool.query(
      `SELECT item_id, slot, sticker_def, wear FROM item_stickers WHERE item_id IN (${placeholders}) ORDER BY item_id, slot`,
      itemIds
    );
    stickersByItem = new Map();
    for (const s of stickerRows) {
      if (!stickersByItem.has(s.item_id)) stickersByItem.set(s.item_id, []);
      stickersByItem.get(s.item_id).push(s);
    }
  }

  const items = rows.map((row) => ({
    ...row,
    // See displayName.js - a handful of rows carry a double-UTF-8-encoded
    // name, which breaks name-based image/price lookups downstream if left
    // as-is.
    display_name: repairMojibakeName(row.display_name),
    rarity: rarityFromNumber(row.rarity),
    stickers: stickersByItem.get(row.item_id) || []
  }));

  return { items, total, page, perPage };
}

// "Sort by value" backing query - price isn't a stored column (it's computed
// in server/routes/skins.js from price-sheet.json + live-lookup fallbacks,
// well after this file's SQL runs), so it can't be an ORDER BY clause the
// normal listItems() page query the way lowfloat/newid etc. are. Instead the
// route fetches every matching row's pricing-relevant fields UNPAGINATED via
// this function, computes each one's price itself (server/lib/itemPricing.js)
// skipping the live-lookup fallback (too slow to do per item across a whole
// filtered catalog just to build a sort key), sorts, takes the page window
// of item_ids, and hands that ordered list to listItemsByIds() below to get
// the full page back in the shape the rest of the route already expects.
//
// Same WHERE as listItems (buildFilterWhere), no sort/page/perPage - those
// don't apply until after the caller has computed prices.
async function listPriceSortFields(filters) {
  if (!isConfigured()) return { total: 0, rows: [] };
  if (filters.stickerSlots && filters.stickerSlots.some((f) => !f.defIndices.length)) {
    return { total: 0, rows: [] };
  }

  const { whereSql, params } = buildFilterWhere(filters);
  const pool = getPool();

  const [rows] = await pool.query(
    `SELECT ii.item_id, ii.float_value, ii.paint_seed, ii.stattrak_count, ii.souvenir,
            ii.tournament_event_id, ii.paint_kit_override,
            id.display_name, id.def_index, id.paint_kit, id.rarity
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ${whereSql}`,
    params
  );

  const stickersByItem = new Map();
  if (rows.length) {
    const itemIds = rows.map((r) => r.item_id);
    const placeholders = itemIds.map(() => "?").join(",");
    const [stickerRows] = await pool.query(
      `SELECT item_id, sticker_def FROM item_stickers WHERE item_id IN (${placeholders})`,
      itemIds
    );
    for (const s of stickerRows) {
      if (!stickersByItem.has(s.item_id)) stickersByItem.set(s.item_id, []);
      stickersByItem.get(s.item_id).push(s.sticker_def);
    }
  }

  const shaped = rows.map((row) => ({
    itemId: row.item_id,
    floatValue: row.float_value,
    // Doppler-family items resolve their real paint kit from name, not this
    // column - see priceSheet.js's priceKeyFor. paint_kit_override takes
    // priority over the shared definition's the same way listItems()/
    // routes/skins.js treat it for every other purpose.
    paintKit: row.paint_kit_override > 0 ? row.paint_kit_override : row.paint_kit,
    defIndex: row.def_index,
    paintSeed: row.paint_seed,
    displayName: repairMojibakeName(row.display_name),
    rarity: rarityFromNumber(row.rarity),
    statTrak: row.stattrak_count >= 0,
    souvenir: Boolean(row.souvenir),
    tournamentEventId: row.tournament_event_id,
    stickerDefs: stickersByItem.get(row.item_id) || []
  }));

  return { total: shaped.length, rows: shaped };
}

// The definitions a search or collection can mean, or null when there are too
// many for it to help. Given these, the database goes straight to the matching
// items. Without them it can read the whole table to find a handful.
const MAX_NAMED_DEFINITIONS = 200;
async function definitionsNamedBy({ search, collection }) {
  const where = [];
  const params = [];
  if (search) {
    where.push("display_name LIKE ?");
    params.push(`%${escapeLikePattern(search)}%`);
  }
  if (collection) {
    where.push("collection_name = ?");
    params.push(collection);
  }
  if (!where.length) return null;
  const [rows] = await getPool().query(
    `SELECT definition_id FROM item_definitions WHERE ${where.join(" AND ")} LIMIT ?`,
    [...params, MAX_NAMED_DEFINITIONS + 1]
  );
  return rows.length > MAX_NAMED_DEFINITIONS ? null : rows.map((row) => row.definition_id);
}

// The ids of every item matching the filters, or null when there are more than
// `most`. It stops at `most` + 1 matches, so a list of millions is never read
// to its end (19 Dec 2026).
async function listItemIdsUpTo(filters, most) {
  if (!isConfigured()) return [];
  if (filters.stickerSlots && filters.stickerSlots.some((f) => !f.defIndices.length)) return [];
  const definitions = await definitionsNamedBy(filters);
  if (definitions && !definitions.length) return [];
  const { whereSql, params } = buildFilterWhere(filters);
  const [rows] = await getPool().query(
    `SELECT ii.item_id
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ${whereSql}${definitions ? " AND ii.definition_id IN (?)" : ""}
     LIMIT ?`,
    [...params, ...(definitions ? [definitions] : []), most + 1]
  );
  return rows.length > most ? null : rows.map((row) => row.item_id);
}

// Full page fetch for an already-decided, already-ordered list of item ids -
// the second half of the "sort by value" path above. Same SELECT/joins/
// sticker fetch as listItems()'s page query, just addressed by id instead of
// WHERE+ORDER BY+LIMIT, and ORDER BY FIELD(...) to preserve the exact order
// the caller computed rather than whatever order MySQL's IN (...) happens to
// return rows in.
async function listItemsByIds(itemIds) {
  if (!isConfigured() || !itemIds.length) return { items: [] };
  const pool = getPool();
  const placeholders = itemIds.map(() => "?").join(",");

  const [rows] = await pool.query(
    `SELECT ii.item_id, ii.float_value, ii.paint_seed, ii.stattrak_count, ii.nametag, ii.souvenir,
            ii.tournament_event_id, ii.paint_kit_override,
            ii.created_at, ii.origin, CAST(ii.owner_steam_id AS CHAR) AS owner_steam_id,
            id.display_name, id.def_index, id.paint_kit, id.rarity, id.collection_name,
            COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     LEFT JOIN website_players p ON p.steam_id = ii.owner_steam_id
     WHERE ii.item_id IN (${placeholders})
     ORDER BY FIELD(ii.item_id, ${placeholders})`,
    [...itemIds, ...itemIds]
  );

  const stickersByItem = new Map();
  if (rows.length) {
    const [stickerRows] = await pool.query(
      `SELECT item_id, slot, sticker_def, wear FROM item_stickers WHERE item_id IN (${placeholders}) ORDER BY item_id, slot`,
      itemIds
    );
    for (const s of stickerRows) {
      if (!stickersByItem.has(s.item_id)) stickersByItem.set(s.item_id, []);
      stickersByItem.get(s.item_id).push(s);
    }
  }

  const items = rows.map((row) => ({
    ...row,
    display_name: repairMojibakeName(row.display_name),
    rarity: rarityFromNumber(row.rarity),
    stickers: stickersByItem.get(row.item_id) || []
  }));

  return { items };
}

async function listCollections() {
  if (!isConfigured()) return [];
  const pool = getPool();
  // Same exclusions as listItems() above - without them the misclassified
  // rows' collection_name shows up as a bogus entry in this filter dropdown
  // (and 'Cases' itself would show up as a fake "collection" of its own).
  const [rows] = await pool.query(
    "SELECT DISTINCT id.collection_name FROM item_definitions id " +
      "JOIN item_instances ii ON ii.definition_id = id.definition_id " +
      "WHERE ii.deleted = 0 AND id.item_type = ? AND ii.origin != 'admin_spawn' AND id.collection_name != '' " +
      `AND id.display_name NOT LIKE '${STICKER_NAME_PREFIX}' AND id.display_name NOT LIKE '${AUTOGRAPH_CAPSULE_NAME_PREFIX}' ` +
      "AND id.collection_name != 'Cases' " +
      "ORDER BY id.collection_name",
    [ITEM_TYPE_SKIN]
  );
  return rows.map((r) => r.collection_name);
}

// Item ownership history - real data, not fabricated: the game server
// already writes a permanent append-only log to ownership_history on every
// transfer (see sql/csgo_project_schema.sql's "#14"), it just never had
// a website consumer before this. Capped at 50 rows (oldest first, i.e. the
// most RECENT 50 kept) - a handful of items with hundreds of flips would
// otherwise make the item detail view unusably long; 50 is generous for
// what's meant to be a skimmable timeline, not a full audit log.
const MAX_HISTORY_ROWS = 50;

// What happened to one item: who had it, when, and for how much.
async function getItemHistory(itemId) {
  if (!isConfigured()) return { history: [], lastSale: null };
  const pool = getPool();

  const [rows] = await pool.query(
    `SELECT oh.history_id, oh.changed_at, oh.reason,
            CAST(oh.previous_owner AS CHAR) AS previous_owner,
            CAST(oh.new_owner AS CHAR) AS new_owner,
            COALESCE(NULLIF(pOld.display_name, ''), pOld.persona_name) AS previous_owner_name,
            COALESCE(NULLIF(pNew.display_name, ''), pNew.persona_name) AS new_owner_name
     FROM ownership_history oh
     LEFT JOIN website_players pOld ON pOld.steam_id = oh.previous_owner
     LEFT JOIN website_players pNew ON pNew.steam_id = oh.new_owner
     WHERE oh.item_id = ?
     ORDER BY oh.changed_at DESC, oh.history_id DESC
     LIMIT ?`,
    [itemId, MAX_HISTORY_ROWS]
  );
  rows.reverse(); // chronological (oldest first) for a timeline read top-to-bottom

  // The one real historic sale point available for an item that's actually
  // changed hands on this server's own internal market (not a fabricated
  // "price history" chart - see priceSheet.js/livePrice.js for the current
  // USD-price side of things). market_listings.price is the server's own
  // wallet-credits currency, NOT USD cents - same raw integer adminDb.js's
  // getMarketSales already surfaces as-is (no /100), kept consistent here.
  const [saleRows] = await pool.query(
    `SELECT s.price, s.sold_at
     FROM market_sales s
     JOIN market_listings l ON l.listing_id = s.listing_id
     WHERE l.item_id = ?
     ORDER BY s.sold_at DESC
     LIMIT 1`,
    [itemId]
  );
  const lastSale = saleRows[0] ? { creditsPrice: saleRows[0].price, soldAt: saleRows[0].sold_at } : null;

  return { history: rows, lastSale };
}

// Every sticker_def currently applied to a qualifying (non-admin-spawn,
// non-legacy-origin, weapon-skin) item - the server/routes/skins.js route
// resolves these to display names via itemCatalog (kept out of this file so
// it stays SQL-only, same separation the rest of this file already has from
// itemCatalog.js). Backs the Stickers filter's 5 name dropdowns, which
// previously derived their options by scanning every item already loaded
// into the browser - there's no longer a full in-browser catalog to scan.
async function listAppliedStickerDefs() {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT DISTINCT ist.sticker_def
     FROM item_stickers ist
     JOIN item_instances ii ON ii.item_id = ist.item_id
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ii.deleted = 0 AND id.item_type = ? AND ii.origin NOT IN ('admin_spawn', 'launcher')`,
    [ITEM_TYPE_SKIN]
  );
  return rows.map((r) => r.sticker_def);
}

// Every tournament_event_id actually present on a qualifying owned skin -
// backs the Tournament filter dropdown. Only IDs this server actually has an
// item for are listed (not every ID tournamentEvents.js knows about), same
// "don't offer a filter value that can never match anything" reasoning as
// listCollections above. Mirrors CSGO Exchange's identical
// exchangeDb.js:listSouvenirTournaments() - kept as its own copy, not
// imported, per this file's existing independence from exchangeDb.js.
//
// The predicates below are exactly listItems()'s, no more: an id belongs in
// the dropdown if and only if filtering by it would return rows. It used to
// additionally require `ii.souvenir = 1`, which listItems()'s
// tournamentEventId filter never checks - so tournaments whose items here
// aren't flagged Souvenir were missing from the dropdown despite being
// perfectly filterable. `tournament_event_id > 0` is the real test (it's 0
// on every non-tournament row).
async function listSouvenirTournaments() {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT DISTINCT ii.tournament_event_id AS id
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ii.deleted = 0 AND id.item_type = ? AND ii.origin NOT IN ('admin_spawn', 'launcher')
       AND id.display_name NOT LIKE '${STICKER_NAME_PREFIX}'
       AND id.display_name NOT LIKE '${AUTOGRAPH_CAPSULE_NAME_PREFIX}'
       AND id.collection_name != 'Cases'
       AND ii.tournament_event_id > 0
     ORDER BY ii.tournament_event_id`,
    [ITEM_TYPE_SKIN]
  );
  return rows.map((r) => r.id);
}

const localExports = {
  listItems,
  listPriceSortFields,
  listItemIdsUpTo,
  listItemsByIds,
  listCollections,
  listAppliedStickerDefs,
  listSouvenirTournaments,
  getItemHistory,
  RARITY_SLUGS,
  // Exported for test/skinsQuery.test.js - pure, no DB needed, same pattern
  // as rankTier.js/wear.js/safeRedirect.js's exports.
  clampPerPage,
  clampPage,
  MAX_PER_PAGE,
  MAX_PAGE
};

// In DB_MODE=remote, the DB-backed exports proxy to the VPS's internal DB
// API instead of querying MySQL directly - see server/lib/dbApiClient.js.
// The pure constants/helpers above pass through unchanged either way.
//
// The three filter-dropdown lookups are the same answer for every visitor
// and change only when someone's inventory adds a genuinely new collection/
// sticker/tournament - a rare event next to "every single Skins Database
// page load calls all three" - so they're cached for a minute to skip the
// VPS round trip on repeat loads. listItems/getItemHistory are NOT cached:
// both vary per request (filters+pagination, and item id) and would show
// stale or cross-contaminated results if cached this way.
module.exports = REMOTE_MODE
  ? makeRemoteProxy(
      "skinsDb",
      localExports,
      [
        "listItems",
        "listPriceSortFields",
        "listItemsByIds",
        "listCollections",
        "listAppliedStickerDefs",
        "listSouvenirTournaments",
        "getItemHistory"
      ],
      { listCollections: 60000, listAppliedStickerDefs: 60000, listSouvenirTournaments: 60000 }
    )
  : localExports;
