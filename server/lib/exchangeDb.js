"use strict";

// Backs the CSGO Exchange page (server/routes/exchange.js) - a separate
// browsing experience from the Skins Database (skinsDb.js). Deliberately
// its own query rather than a shared/parameterised one: Exchange spans
// every item_type (0=Skin..6=MusicKit), not just weapon skins, and never
// computes a price or rank (no priceSheet/livePrice join or lookup at all
// here, no rank ordinal), so keeping it apart means a Skins Database change
// can't accidentally alter Exchange's query or vice versa, and this
// endpoint stays fast with zero pricing work per request.
//
// IMPORTANT - re-read this before "fixing" the sticker fetch below: an
// earlier draft of this page's spec said Exchange must never show which
// stickers are applied to an item. The user has since explicitly and
// directly asked, more than once, for applied stickers to be shown (name/
// image/wear only, never a price) - that later, direct instruction
// supersedes the earlier one. Do not remove stickersByItem/the `stickers`
// field below on the assumption the no-stickers rule still holds; if you
// are unsure, ask the user first rather than silently reverting this.
const { getPool, isConfigured } = require("./db");
const { makeRemoteProxy } = require("./dbApiClient");
const { escapeLikePattern } = require("./sqlLike");
const {
  GLOVE_WEAPON_NAMES,
  KNIVES_GLOVES_COLLECTION,
  glovesWhereFragment,
  gloveParams
} = require("./itemClassification");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";
const { repairMojibakeName } = require("./displayName");
const wear = require("./wear");
const { isValidSource } = require("./itemOrigins");

const { RARITY_SLUGS, RARITY_INDEX, RARITY_ORDER_SQL, rarityFromNumber } = require("./rarity");
const ITEM_TYPE_NAMES = ["Skin", "Sticker", "Agent", "Graffiti", "Case", "Key", "MusicKit"];
const ITEM_TYPE_INDEX = Object.fromEntries(ITEM_TYPE_NAMES.map((name, i) => [name.toLowerCase(), i]));

// GLOVE_WEAPON_NAMES/KNIVES_GLOVES_COLLECTION/glovesWhereFragment/
// gloveParams now live in server/lib/itemClassification.js, shared with
// skinsDb.js's identical Item Type filter - see that file's header for why
// this used to be two independently-drifting copies of the same list.

// Same "the largest page size the UI itself ever offers" reasoning as
// skinsDb.js's MAX_PER_PAGE/MAX_PAGE - kept as an independent constant
// (not imported from skinsDb.js) so Exchange's own limits can move without
// touching the Skins Database's.
const MAX_PER_PAGE = 60;
const MAX_PAGE = 5000;
function clampPerPage(value) {
  return Math.min(Math.max(Number(value) || 36, 1), MAX_PER_PAGE);
}
function clampPage(value) {
  return Math.min(Math.max(Number(value) || 1, 1), MAX_PAGE);
}

// Listing rows are grouped by definition (one row per unique catalog item,
// not one per owned instance - see listItems()), so every per-instance sort
// key runs through an aggregate: "Lowest Float" means "the definition whose
// best copy has the lowest float", newest means "most recently minted
// copy", etc.
const SORTS = {
  newid: "MAX(ii.item_id) DESC",
  oldid: "MIN(ii.item_id) ASC",
  name: "id.display_name ASC",
  lowfloat: "MIN(ii.float_value) ASC",
  highfloat: "MAX(ii.float_value) DESC",
  // "Browse every pattern for a skin" (csgo.exchange's separate Pattern
  // List tool) doesn't need a whole extra page here - sorting the same
  // Weapon+Skin-filtered results by seed does the same job.
  lowseed: "MIN(ii.paint_seed) ASC",
  highseed: "MAX(ii.paint_seed) DESC",
  // The launcher's order, low to high: ... covert, contraband, gold (see
  // server/lib/rarity.js). Secondary key so ties within a rarity fall back to the
  // same "newest first" order the default sort uses, rather than the
  // unstable natural row order MySQL would otherwise return.
  highrarity: `${RARITY_ORDER_SQL} DESC, MAX(ii.item_id) DESC`,
  lowrarity: `${RARITY_ORDER_SQL} ASC, MAX(ii.item_id) DESC`
};

// The index listItems()'s COUNT(*) asks the optimizer to use - created by
// sql/migrations/skins_database_indexes.sql, which is a hand-run migration
// against the live database, NOT part of any schema the app ships or
// re-applies.
//
// That distinction is why this probe exists. MySQL treats `USE INDEX (x)`
// where x doesn't exist as a hard error (ER_KEY_DOES_NOT_EXITS 1176), not
// as a hint it can ignore - so on any database where that migration hasn't
// been run (a fresh import, a restored dump, a dev copy, a rebuilt table),
// every single CSGO Exchange page load 500s and the page shows nothing at
// all, while the Skins Database - same tables, same data, no index hint -
// keeps working perfectly. A page-wide outage caused by a performance
// optimisation for a table that hadn't been indexed yet.
//
// So: check once per process whether the index is actually there and only
// hint when it is. Failing the probe means no hint, which is exactly the
// plan MySQL used before the index existed - slower, never broken.
const COUNT_INDEX_NAME = "ix_item_instances_deleted_origin";
let countIndexPresent = null;

// Is the index there that makes counting fast?
async function hasCountIndex(pool) {
  if (countIndexPresent !== null) return countIndexPresent;
  try {
    const [rows] = await pool.query(
      `SELECT 1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'item_instances' AND INDEX_NAME = ?
        LIMIT 1`,
      [COUNT_INDEX_NAME]
    );
    countIndexPresent = rows.length > 0;
    if (!countIndexPresent) {
      console.warn(
        `exchangeDb: ${COUNT_INDEX_NAME} is missing from item_instances - CSGO Exchange's COUNT(*) will run ` +
          "unhinted (slower, still correct). Run sql/migrations/skins_database_indexes.sql to restore it."
      );
    }
  } catch (e) {
    // Can't tell (no information_schema visibility under this grant, say) -
    // assume absent. Being wrong here costs ~10ms per page load; the other
    // direction costs the whole page.
    console.warn(`exchangeDb: could not check for ${COUNT_INDEX_NAME}, querying without the index hint:`, e.message);
    countIndexPresent = false;
  }
  return countIndexPresent;
}

// The list of the Item Exchange, with the filters.
async function listItems(filters) {
  if (!isConfigured()) {
    return { items: [], total: 0, page: 1, perPage: MAX_PER_PAGE };
  }

  // A sticker-slot filter for a name the catalog doesn't actually have
  // can never match any row - same short-circuit as skinsDb.js's identical
  // check, for the same reason (an empty SQL "IN ()" is invalid, and a
  // missing one would match everything).
  if (filters.stickerSlots && filters.stickerSlots.some((f) => !f.defIndices.length)) {
    const perPage = clampPerPage(filters.perPage);
    return { items: [], total: 0, page: clampPage(filters.page), perPage };
  }

  // Only soft-deleted rows are excluded here. The Exchange spans every
  // item_type and every origin - if an item exists and hasn't been
  // consumed/traded away, it belongs on the browse page regardless of how
  // it entered the economy. An earlier version also excluded
  // ii.origin='admin_spawn', which silently hid ~23% of all items sitewide
  // (and ~90% of some tournaments' sticker capsules, most sharply
  // Katowice) - on this private server admin_spawn is a legitimate
  // content-grant origin, not just a dev-test tag, so filtering it out at
  // the query level was fighting the actual data. Users who want to
  // narrow by origin still can via the Source filter (which offers the
  // real economy sources listed in itemOrigins.FILTER_SOURCES); the
  // hardcoded blanket exclusion just made a large fraction of the
  // catalog invisible from every view.
  // "Storage Unit" and "Name Tag" are tools (scripts/sync-item-data.js's
  // buildOtherItems() categories - same bucket as cases/keys/agents), not
  // capsules - but the shared game DB tags both item_type=0/
  // collection_name='Cases', same as real Autograph/Sticker Capsules, so
  // they'd otherwise render as a "Capsule" on the tile (see
  // routes/exchange.js's isCapsule). Excluded from Exchange entirely by
  // exact name match (not a `LIKE` pattern, so "Rio 2022 Storage Unit with
  // Paper/Glitter Stickers" - a genuine tradable capsule that happens to
  // share the phrase - isn't caught by it). Applied unconditionally, ahead
  // of every itemType branch below, so both are gone from every view/
  // filter, not just the default browse.
  const where = ["ii.deleted = 0", "id.display_name NOT IN ('Storage Unit', 'Name Tag')"];
  const params = [];

  // Item Type: "weapon"/"knife"/"glove" are all item_type=0 rows split by
  // collection_name/weapon name (see GLOVE_WEAPON_NAMES above) rather than
  // a real item_type value; "case" spans three shapes - real item_type=4
  // Cases, item_type=0 mislabels that share collection_name='Cases'
  // (Autograph Capsules, Souvenir Packages, sticker-sheet "Boston 2018 ..."
  // rows, "Pallet of Presents"), and item_type=1 mislabels that are really
  // sticker capsules (verified: 177 def_index values collide between the
  // real sticker catalog and the crates category in ByMykel's upstream
  // data, so a def alone can't tell them apart - display_name does).
  // "sticker" now excludes those item_type=1 capsule mislabels explicitly
  // (before this branch existed they leaked into the Stickers view). Every
  // other option is a genuine ITEM_TYPE_INDEX lookup.
  if (filters.itemType === "weapon") {
    // Weapons must exclude both the Knives & Gloves collection AND the
    // container rows that share collection_name='Cases' (see the
    // sticker/case exclusion just below) - the general item_type=0 case
    // exclusion no longer runs here, so weapons need to carry their own.
    // Also excludes default/vanilla weapons (a bare "Desert Eagle"/"AK-47"
    // with no finish applied) - see skinsDb.js's identical exclusion for
    // why "%|%" is the safe way to detect those without also catching the
    // Doppler-family items whose def_index/paint_kit columns are 0.
    where.push("id.item_type = 0", "id.collection_name != ?", "id.collection_name != 'Cases'", "id.display_name LIKE '%|%'");
    params.push(KNIVES_GLOVES_COLLECTION);
  } else if (filters.itemType === "knife") {
    where.push("id.item_type = 0", "id.collection_name = ?", `NOT ${glovesWhereFragment()}`, "id.display_name LIKE '%|%'");
    params.push(KNIVES_GLOVES_COLLECTION, ...gloveParams());
  } else if (filters.itemType === "glove") {
    where.push("id.item_type = 0", "id.collection_name = ?", glovesWhereFragment(), "id.display_name LIKE '%|%'");
    params.push(KNIVES_GLOVES_COLLECTION, ...gloveParams());
  } else if (filters.itemType === "sticker") {
    // Real stickers only - every entry in sticker-catalog.json (11,134 of
    // them) starts with "Sticker | ", so any item_type=1 row missing that
    // prefix is a mislabeled sticker capsule (see the "case" branch below
    // and routes/exchange.js's isMislabeledStickerCapsule detection).
    where.push("id.item_type = 1", "id.display_name LIKE 'Sticker | %'");
  } else if (filters.itemType === "case") {
    // Cases & Containers (weapon cases + souvenir packages + gift/parcel/
    // pallet/highlight containers) - distinct from Capsules, which is its
    // own filter option below. Every weapon case's display_name contains
    // "Case", every souvenir package contains "Package", and the odd
    // containers (Gift Package, Audience Participation Parcel, Pallet of
    // Presents, Austin 2025 Souvenir Highlight Package) each carry one
    // of the other keywords - none of which appear in any real sticker
    // or autograph capsule name, so the split stays clean without
    // hand-listing individual definition_ids.
    where.push(
      "((id.item_type = 4 OR (id.item_type = 0 AND id.collection_name = 'Cases'))" +
        " AND (id.display_name LIKE '%Case%'" +
        " OR id.display_name LIKE '%Package%'" +
        " OR id.display_name LIKE '%Parcel%'" +
        " OR id.display_name LIKE '%Pallet%'" +
        " OR id.display_name LIKE '%Souvenir Highlight%'))"
    );
  } else if (filters.itemType === "capsule") {
    // Sticker Capsules + Autograph Capsules. Anything in the case-
    // container bucket that isn't a weapon case, souvenir package, or one
    // of the odd non-capsule containers (see the "case" branch above).
    // This catches:
    //  - Every explicit "X Sticker Capsule" / "X Autograph Capsule" row.
    //  - The older tournament sticker capsules that predate the naming
    //    convention: EMS Katowice 2014 Challengers/Legends, ESL One
    //    Katowice 2015 X (Holo/Foil), Katowice 2019 X (Holo/Foil), the
    //    2020 RMR Challengers/Legends, etc.
    //  - The item_type=0 mislabels that are actually Autograph Capsules
    //    or sticker-sheet rows ("Boston 2018 Legends (Holo/Foil)", etc.).
    //  - The item_type=1 mislabels (sticker capsules the shared game DB
    //    tags as Sticker, verified via def_index collision - see the
    //    "sticker" branch above and routes/exchange.js's
    //    isMislabeledStickerCapsule detection).
    where.push(
      "(((id.item_type = 4 OR (id.item_type = 0 AND id.collection_name = 'Cases'))" +
        " AND id.display_name NOT LIKE '%Case%'" +
        " AND id.display_name NOT LIKE '%Package%'" +
        " AND id.display_name NOT LIKE '%Parcel%'" +
        " AND id.display_name NOT LIKE '%Pallet%'" +
        " AND id.display_name NOT LIKE '%Souvenir Highlight%')" +
        " OR (id.item_type = 1 AND id.display_name NOT LIKE 'Sticker | %'))"
    );
  } else if (filters.itemType && ITEM_TYPE_INDEX[filters.itemType] !== undefined) {
    where.push("id.item_type = ?");
    params.push(ITEM_TYPE_INDEX[filters.itemType]);
  }
  // A handful of item_definitions rows are tagged item_type=Skin in the
  // shared game DB by mistake (real stickers, event coins/trophies) - see
  // skinsDb.js's identical exclusion for the full reasoning. Scoped to
  // item_type=0 only (unlike skinsDb.js, which only ever queries type=0
  // anyway) - a REAL item_type=1 sticker's display_name also legitimately
  // starts with "Sticker | ...", so an unscoped exclusion here would wipe
  // out every genuine sticker along with the handful of mislabeled rows.
  where.push("(id.item_type != 0 OR id.display_name NOT LIKE 'Sticker | %')");

  // Default/vanilla weapons (a bare "Desert Eagle"/"AK-47", no finish
  // applied) are item_type=0 too - the "weapon"/"knife"/"glove" branches
  // above already exclude them via the "%|%" check when one of those types
  // is actually selected, but with no itemType filter at all (the default
  // "All" view) none of those branches run, so they'd otherwise slip
  // through here. Exempts collection_name='Cases' (real Cases, Souvenir
  // Packages, etc. legitimately have no "|" in their names either, and are
  // already scoped correctly by the "case"/"capsule" branches when
  // selected) so this only ever catches genuine vanilla weapons/knives/
  // gloves, not containers.
  where.push("(id.item_type != 0 OR id.collection_name = 'Cases' OR id.display_name LIKE '%|%')");

  if (filters.search) {
    // Plain literal substring search on display_name - typing part of an
    // item name (e.g. "MS Katowice 2014 Challengers") should surface the
    // matching row and nothing else. The previous compound-phrase and
    // per-token expansions turned "Katowice" into a match for every
    // Katowice-branded sticker in the DB, which is not what the user
    // wants when they're looking up a specific item by its name.
    where.push("id.display_name LIKE ?");
    params.push(`%${escapeLikePattern(filters.search)}%`);
  }
  if (filters.weapon) {
    where.push("id.display_name LIKE ?");
    params.push(`${escapeLikePattern(filters.weapon)} | %`);
  }
  if (filters.skin) {
    where.push("id.display_name LIKE ?");
    params.push(`% | %${escapeLikePattern(filters.skin)}%`);
  }

  // Condition: real CSGO Exchange offers both a set of exterior checkboxes
  // (any of FN/MW/FT/WW/BS, OR'd together) and a free-form min/max wear
  // range - both apply here, together (an OR'd condition set, itself
  // AND-narrowed by an explicit min/max). `conditions` comes from
  // js/exchange.js's now-multi-toggle wear-preset buttons.
  if (filters.conditions && filters.conditions.length) {
    const bandByAbbr = new Map(wear.BANDS.map((b, i) => [b.abbr, { min: i === 0 ? 0 : wear.BANDS[i - 1].max, max: b.max }]));
    const clauses = [];
    for (const abbr of filters.conditions) {
      const band = bandByAbbr.get(abbr);
      if (!band) continue;
      // Upper bound has to be strict (<), matching wear.js's wearForFloat()
      // exactly - an inclusive <= here let a value sitting right on a band
      // boundary (e.g. 0.07, the FN/MW cutoff) match BOTH adjacent bands'
      // clauses, disagreeing with wearForFloat (which puts it in exactly
      // one) and double-counting it if both checkboxes were selected.
      // Exception: the last band (Battle-Scarred) has no next band to hand
      // off to, and floatValue can legitimately be exactly 1 - stays <=.
      const isLastBand = band.max === Infinity;
      const maxOperator = isLastBand ? "<=" : "<";
      clauses.push(`(ii.float_value >= ? AND ii.float_value ${maxOperator} ?)`);
      params.push(band.min, isLastBand ? 1 : band.max);
    }
    if (clauses.length) where.push(`(${clauses.join(" OR ")})`);
  }
  if (typeof filters.minFloat === "number") {
    where.push("ii.float_value >= ?");
    params.push(filters.minFloat);
  }
  if (typeof filters.maxFloat === "number") {
    where.push("ii.float_value <= ?");
    params.push(filters.maxFloat);
  }
  if (typeof filters.patternSeed === "number") {
    where.push("ii.paint_seed = ?");
    params.push(filters.patternSeed);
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

  // Quality: the three checkboxes (StatTrak/Souvenir/Normal) can all be
  // checked at once - filters.qualities is an array (server/routes/
  // exchange.js's parseQualities), and every selected value's clause is
  // OR'd together so e.g. ["stattrak","souvenir"] returns items matching
  // either. Safe to OR rather than needing to worry about double-counting
  // a row: Normal/StatTrak/Souvenir are still mutually exclusive on any one
  // real item (a Souvenir is never StatTrak), just no longer mutually
  // exclusive as a *selection* the way the old single-value quality was.
  if (filters.qualities && filters.qualities.length) {
    const clauses = [];
    if (filters.qualities.includes("stattrak")) clauses.push("ii.stattrak_count >= 0");
    if (filters.qualities.includes("souvenir")) clauses.push("ii.souvenir = 1");
    if (filters.qualities.includes("normal")) clauses.push("(ii.stattrak_count < 0 AND ii.souvenir = 0)");
    if (clauses.length) where.push(`(${clauses.join(" OR ")})`);
  }

  if (typeof filters.tournamentEventId === "number") {
    where.push("ii.tournament_event_id = ?");
    params.push(filters.tournamentEventId);
  }
  // The Source filter sends item_instances.origin values verbatim (see
  // itemOrigins.js). Validated here rather than only in routes/exchange.js
  // so a DB_MODE=remote caller reaching this through the internal DB API
  // gets the same whitelist, and an unrecognized/retired value is ignored
  // rather than passed into the query.
  if (isValidSource(filters.origin)) {
    where.push("ii.origin = ?");
    params.push(filters.origin);
  }
  if (filters.ownerSteamId) {
    where.push("ii.owner_steam_id = ?");
    params.push(filters.ownerSteamId);
  }
  if (typeof filters.minAgeDays === "number") {
    where.push("ii.created_at <= ?");
    params.push(Math.floor(Date.now() / 1000) - filters.minAgeDays * 86400);
  }
  if (typeof filters.maxAgeDays === "number") {
    where.push("ii.created_at >= ?");
    params.push(Math.floor(Date.now() / 1000) - filters.maxAgeDays * 86400);
  }
  // One EXISTS per selected sticker slot - same shape as skinsDb.js's
  // identical filter (kept as its own copy rather than imported, per this
  // file's "stay independently editable" header comment).
  (filters.stickerSlots || []).forEach((f) => {
    const placeholders = f.defIndices.map(() => "?").join(",");
    where.push(
      `EXISTS (SELECT 1 FROM item_stickers ist WHERE ist.item_id = ii.item_id AND ist.slot = ? AND ist.sticker_def IN (${placeholders}))`
    );
    params.push(f.slot, ...f.defIndices);
  });

  const whereSql = where.join(" AND ");
  // Own keys only: ?sort=constructor (or __proto__) used to pick up an
  // Object.prototype member and put its text into ORDER BY, a 500 error.
  const orderSql = Object.hasOwn(SORTS, filters.sort) ? SORTS[filters.sort] : SORTS.newid;
  const perPage = clampPerPage(filters.perPage);
  const page = clampPage(filters.page);
  const offset = (page - 1) * perPage;

  const pool = getPool();

  // USE INDEX, not FORCE INDEX, and only when ownerSteamId isn't filtered -
  // measured both directions against the live DB before adding this, not
  // guessed: for the common case (no owner filter - true on every default
  // page load, which is what COUNT(*) runs on every single request
  // regardless of filters), the optimizer was choosing a full table scan
  // over ix_item_instances_deleted_origin (added by sql/migrations/
  // skins_database_indexes.sql) even though the index is measurably faster - median 30.3ms
  // (full scan) vs 20.3ms (indexed), 8 clean runs each. But for an owner-
  // filtered query, ix_item_instances_owner is dramatically better (0.3ms
  // vs 20.3ms median, 6 runs each) - USE INDEX would have hidden it
  // entirely and made that case ~68x slower, so this only applies the hint
  // when there's no owner filter to lose. `id.item_type`/`id.display_name`
  // filters don't have a comparably-targeted alternative index, so they're
  // fine either way and aren't special-cased here.
  //
  // Note: the index still helps even after the origin='admin_spawn'
  // exclusion was dropped from the WHERE clause (see the where[]
  // initializer above) - MySQL seeks on the leading `deleted` column and
  // the origin column just isn't a predicate anymore. Kept as-is; the
  // earlier measurements were dominated by the `deleted=0` scan, not
  // origin narrowing.
  //
  // Gated on hasCountIndex() as well - see its comment: `USE INDEX` for an
  // index that isn't there is a query error, not an ignored hint, so the
  // hint is only ever emitted once the index has been confirmed present.
  const countIndexHint = filters.ownerSteamId || !(await hasCountIndex(pool)) ? "" : ` USE INDEX (${COUNT_INDEX_NAME})`;
  // COUNT(DISTINCT definition_id), not COUNT(*): the listing is one row per
  // unique catalog item (see the grouped SELECT below), so "total results"
  // means unique items, not owned instances.
  const [countRows] = await pool.query(
    `SELECT COUNT(DISTINCT ii.definition_id) AS total FROM item_instances ii${countIndexHint} JOIN item_definitions id ON id.definition_id = ii.definition_id WHERE ${whereSql}`,
    params
  );
  const total = countRows[0] ? Number(countRows[0].total) : 0;

  // One row per unique catalog item (GROUP BY definition_id), not one per
  // owned instance - the browse grid deliberately never lists the same
  // weapon+skin (or sticker/case/...) twice. Per-instance detail (float,
  // seed, owner, applied stickers, name tag) lives in the modal's Owners
  // panel instead (getDefinitionOwnership() below). Instance-level filters
  // (float range, exterior, pattern seed, sticker slots, owner, age) still
  // apply in WHERE, so copy_count is "how many copies MATCH your filters",
  // and a definition only appears at all when at least one copy matches.
  //
  // id.* columns are functionally dependent on the grouped ii.definition_id
  // (joined on item_definitions' primary key), so this passes
  // ONLY_FULL_GROUP_BY. paint_kit_override is per-instance in principle;
  // MAX() picks any set override so image resolution still works.
  const [rows] = await pool.query(
    `SELECT ii.definition_id,
            COUNT(*) AS copy_count,
            SUM(ii.stattrak_count >= 0) AS stattrak_copies,
            SUM(ii.souvenir = 1) AS souvenir_copies,
            MAX(ii.paint_kit_override) AS paint_kit_override,
            id.display_name, id.def_index, id.paint_kit, id.rarity, id.collection_name, id.item_type
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ${whereSql}
     GROUP BY ii.definition_id
     ORDER BY ${orderSql}
     LIMIT ? OFFSET ?`,
    [...params, perPage, offset]
  );

  const items = rows.map((row) => ({
    ...row,
    display_name: repairMojibakeName(row.display_name),
    rarity: rarityFromNumber(row.rarity),
    item_type_name: ITEM_TYPE_NAMES[row.item_type] || "Skin",
    copy_count: Number(row.copy_count),
    stattrak_copies: Number(row.stattrak_copies) || 0,
    souvenir_copies: Number(row.souvenir_copies) || 0
  }));

  return { items, total, page, perPage };
}

async function listCollections() {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT DISTINCT id.collection_name FROM item_definitions id " +
      "JOIN item_instances ii ON ii.definition_id = id.definition_id " +
      "WHERE ii.deleted = 0 AND id.collection_name != '' " +
      "AND (id.item_type != 0 OR id.display_name NOT LIKE 'Sticker | %') " +
      "AND (id.item_type != 0 OR id.collection_name != 'Cases') ORDER BY id.collection_name"
  );
  return rows.map((r) => r.collection_name);
}

// Distinct weapon names for the Weapon filter dropdown - the part of
// display_name before " | ", restricted to item_type=Skin (only weapons/
// knives/gloves have that shape; a sticker or case's display_name has no
// weapon prefix to extract).
async function listWeapons() {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT DISTINCT SUBSTRING_INDEX(id.display_name, ' | ', 1) AS weapon
     FROM item_definitions id
     JOIN item_instances ii ON ii.definition_id = id.definition_id
     WHERE ii.deleted = 0 AND id.item_type = 0
       AND id.display_name NOT LIKE 'Sticker | %' AND id.display_name LIKE '% | %'
       AND id.collection_name != 'Cases'
     ORDER BY weapon`
  );
  return rows.map((r) => r.weapon);
}

// Every tournament_event_id actually present on a qualifying owned item -
// backs the Tournament filter dropdown. Only IDs this server actually has an
// item from are listed (not every ID tournamentEvents.js knows about), same
// "don't offer a filter value that can never match anything" reasoning as
// listWeapons/listCollections above.
//
// The rule this has to follow, and previously didn't: an id belongs here if
// and only if listItems()'s `tournamentEventId` filter would return rows for
// it. This used to also require `ii.souvenir = 1`, which the filter itself
// never checks - so any tournament whose only items here aren't flagged
// Souvenir (an unopened Souvenir Package, a tournament item the mint
// migration didn't carry the flag through on) silently never appeared as an
// option even though selecting it would have worked. That was the "not all
// tournaments show up" bug. `tournament_event_id > 0` is already the real
// test - it's 0 on every non-tournament row.
//
// The item_definitions join mirrors listItems()'s two mislabeled-item_type=0
// exclusions for the same reason, from the other direction: without it the
// dropdown could offer a tournament whose only items are excluded from the
// listing, which returns an empty page - the exact failure the Source filter
// cleanup just removed.
async function listSouvenirTournaments() {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT DISTINCT ii.tournament_event_id AS id
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ii.deleted = 0 AND ii.tournament_event_id > 0
       AND (id.item_type != 0 OR id.display_name NOT LIKE 'Sticker | %')
       AND (id.item_type != 0 OR id.collection_name != 'Cases')
     ORDER BY ii.tournament_event_id`
  );
  return rows.map((r) => r.id);
}

// Capped list of CURRENT owners for every qualifying instance of one exact
// catalog definition (same weapon+skin/sticker/case/... - see listItems()'s
// copy_count comment for why definition_id is the right "exact item" key).
// Real data only: every row here is a live item_instances row with a real
// owner_steam_id, nothing estimated - no previous/historical owners are
// included (that's what ownership_history is for, deliberately not touched
// here). Replaces this page's old Owner/Ownership History section - see
// js/exchange.js's header.
const MAX_OWNERS_ROWS = 300;

// Who owns this item.
async function getDefinitionOwnership(definitionId) {
  if (!isConfigured()) return null;
  const pool = getPool();

  const [defRows] = await pool.query(
    "SELECT display_name, item_type, collection_name FROM item_definitions WHERE definition_id = ?",
    [definitionId]
  );
  const def = defRows[0];
  if (!def) return null;

  // Float/wear only ever means something for a real weapon skin/knife/glove
  // row - same mislabeled-item_type=2-is-actually-a-skin detection as
  // server/routes/exchange.js's isMislabeledAgentSkin, and same
  // mislabeled-item_type=0-is-actually-a-Case detection as its
  // isMislabeledCaseContainer (a capsule is item_type=0 but has no float).
  // The item_type=1 sticker-capsule mislabel (see routes/exchange.js's
  // isMislabeledStickerCapsule) is naturally covered here too - the
  // expression below is false for every item_type=1 regardless of
  // display_name, so hasFloat stays false for stickers AND sticker
  // capsules without a separate branch.
  const isCaseContainer = def.item_type === 0 && def.collection_name === "Cases";
  const hasFloat = (def.item_type === 0 && !isCaseContainer) || (def.item_type === 2 && def.display_name.includes(" | "));

  const [countRows] = await pool.query(
    "SELECT COUNT(*) AS total FROM item_instances WHERE definition_id = ? AND deleted = 0",
    [definitionId]
  );
  const total = countRows[0] ? Number(countRows[0].total) : 0;

  // Per-wear-band totals computed from every qualifying instance (not just
  // the capped page below) so the tab counts stay accurate even for a
  // definition with more owners than MAX_OWNERS_ROWS shows.
  let byWear = null;
  if (hasFloat && total > 0) {
    const [floatRows] = await pool.query(
      "SELECT float_value FROM item_instances WHERE definition_id = ? AND deleted = 0",
      [definitionId]
    );
    byWear = { FN: 0, MW: 0, FT: 0, WW: 0, BS: 0 };
    for (const r of floatRows) {
      const w = wear.wearForFloat(r.float_value);
      if (w) byWear[w.abbr] += 1;
    }
  }

  const [rows] = await pool.query(
    `SELECT ii.item_id, ii.float_value, ii.paint_seed, ii.stattrak_count, ii.souvenir,
            CAST(ii.owner_steam_id AS CHAR) AS owner_steam_id, COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name
     FROM item_instances ii
     LEFT JOIN website_players p ON p.steam_id = ii.owner_steam_id
     WHERE ii.definition_id = ? AND ii.deleted = 0
     ORDER BY ii.item_id DESC
     LIMIT ?`,
    [definitionId, MAX_OWNERS_ROWS]
  );

  // Applied stickers per copy - which stickers, never a price (see this
  // file's header: the user explicitly asked for applied stickers to be
  // shown). The grouped browse grid can't carry per-instance stickers
  // anymore, so they surface here, on each copy's row in the Owners panel.
  const stickersByItem = new Map();
  if (rows.length) {
    const itemIds = rows.map((r) => r.item_id);
    const placeholders = itemIds.map(() => "?").join(",");
    const [stickerRows] = await pool.query(
      `SELECT item_id, slot, sticker_def, wear FROM item_stickers WHERE item_id IN (${placeholders}) ORDER BY item_id, slot`,
      itemIds
    );
    for (const s of stickerRows) {
      if (!stickersByItem.has(s.item_id)) stickersByItem.set(s.item_id, []);
      stickersByItem.get(s.item_id).push(s);
    }
  }

  return {
    displayName: def.display_name,
    hasFloat,
    total,
    byWear,
    rows: rows.map((r) => ({ ...r, stickers: stickersByItem.get(r.item_id) || [] })),
    truncated: total > rows.length
  };
}

const localExports = {
  listItems,
  listCollections,
  listWeapons,
  listSouvenirTournaments,
  getDefinitionOwnership,
  RARITY_SLUGS,
  ITEM_TYPE_NAMES,
  GLOVE_WEAPON_NAMES,
  MAX_OWNERS_ROWS,
  clampPerPage,
  clampPage,
  MAX_PER_PAGE,
  MAX_PAGE
};

// In DB_MODE=remote, the DB-backed exports proxy to the VPS's internal DB
// API instead of querying MySQL directly - see server/lib/dbApiClient.js.
// The pure constants/helpers above (RARITY_SLUGS, clampPerPage, etc.,
// including listItems's own USE INDEX hint, which stays entirely inside the
// single RPC call this makes) pass through unchanged either way.
//
// Same reasoning as skinsDb.js's identical cache: listCollections/
// listWeapons/listSouvenirTournaments are the same answer for every visitor
// and change rarely, but get called on every single CSGO Exchange page
// load - cached for a minute to skip the VPS round trip on repeat loads.
// listItems/getDefinitionOwnership are NOT cached: both vary per request
// (filters+pagination, and definition id).
module.exports = REMOTE_MODE
  ? makeRemoteProxy(
      "exchangeDb",
      localExports,
      ["listItems", "listCollections", "listWeapons", "listSouvenirTournaments", "getDefinitionOwnership"],
      { listCollections: 60000, listWeapons: 60000, listSouvenirTournaments: 60000 }
    )
  : localExports;
