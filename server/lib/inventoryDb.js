"use strict";

// Backs the Inventory page (server/routes/inventory.js). Deliberately
// separate from skinsDb.js: that file backs the public CSDB catalog, which
// only ever shows weapon skins (item_type = 0) and excludes admin-spawned/
// unknown-origin items to keep community browsing/pricing clean. This is
// someone's actual inventory - it should show everything they really own
// (any item type, any origin), same as opening the game's own inventory.
const { getPool, isConfigured } = require("./db");
const { repairMojibakeName } = require("./displayName");
const { makeRemoteProxy } = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const { rarityFromNumber } = require("./rarity");

// A player's items with their stickers.
async function listInventory(steamId) {
  if (!isConfigured()) return [];
  const pool = getPool();

  const [rows] = await pool.query(
    `SELECT ii.item_id, ii.float_value, ii.paint_seed, ii.stattrak_count, ii.nametag, ii.souvenir,
            ii.tournament_event_id, ii.paint_kit_override,
            ii.created_at, ii.origin, CAST(ii.owner_steam_id AS CHAR) AS owner_steam_id,
            id.display_name, id.def_index, id.paint_kit, id.rarity, id.item_type, id.collection_name
     FROM item_instances ii
     JOIN item_definitions id ON id.definition_id = ii.definition_id
     WHERE ii.deleted = 0 AND ii.owner_steam_id = ?
     ORDER BY ii.created_at DESC`,
    [steamId]
  );
  if (!rows.length) return [];

  // Stickers applied to a weapon (item_stickers) only ever apply to
  // item_type = 0 rows - a standalone owned sticker (item_type = 1) has no
  // rows here, it's identified by its own definition instead (see route).
  const itemIds = rows.map((r) => r.item_id);
  const placeholders = itemIds.map(() => "?").join(",");
  const [stickerRows] = await pool.query(
    `SELECT item_id, slot, sticker_def, wear FROM item_stickers WHERE item_id IN (${placeholders}) ORDER BY item_id, slot`,
    itemIds
  );
  const stickersByItem = new Map();
  for (const s of stickerRows) {
    if (!stickersByItem.has(s.item_id)) stickersByItem.set(s.item_id, []);
    stickersByItem.get(s.item_id).push(s);
  }

  return rows.map((row) => ({
    ...row,
    // See displayName.js - a handful of rows carry a double-UTF-8-encoded
    // name, which breaks name-based image/price lookups downstream if left
    // as-is.
    display_name: repairMojibakeName(row.display_name),
    rarity: rarityFromNumber(row.rarity),
    stickers: stickersByItem.get(row.item_id) || []
  }));
}

// "Rank #1/#2/#3" badge - the game server's own launcher computes this the
// same way (csgo_project/src/inventory_repository.cpp's
// InventoryRepository::float_ranks(), mirrored here so the website's badge
// always agrees with what the app itself would show): for each exact skin
// (definition_id + paint_kit_override - the pair, not definition_id alone,
// is what tells two Doppler phases of the same knife apart), rank every
// LIVE copy anyone on the server owns by float ascending (lowest float =
// rank 1), tie-broken by item_id so two identical floats still land in a
// stable order. Only this player's own top-3 copies are returned - nobody
// else's item_ids, no ranks below 3 kept.
//
// Scoped with an inner "only definition_ids this player actually owns at
// least one of" filter before the window function runs, same optimisation
// the app's own query uses - a window function over literally every skin
// instance on the server (regardless of who owns it) is far more work than
// this player's own catalogue slice, on a query that runs on every
// Inventory page load.
//
// Deliberately NOT scoped to item_type/collection/origin beyond what the
// app's own query checks (item_type=0, display_name has a finish, float>0)
// - float rank is a weapon-skin-only concept (stickers/cases/etc have no
// float to rank), and matching the app's exact filter is what keeps the
// two badges from ever disagreeing about a boundary case.
//
// Returns a plain { [itemId]: {rank, total} } object, NOT a Map - this
// crosses the DB_MODE=remote RPC boundary as JSON (see dbApiClient.js's
// makeRemoteProxy), and JSON.stringify(new Map(...)) silently produces "{}"
// (a Map has no enumerable own properties), so the website side got back an
// empty plain object with no .get() method at all - every lookup threw
// "floatRanks.get is not a function", which the route's try/catch (see
// routes/inventory.js) caught, but that meant no rank badge ever survived a
// remote-mode deployment even once the RPC call itself succeeded. A plain
// object round-trips through JSON correctly and routes/inventory.js reads
// it with normal property access instead of .get().
async function getFloatRanks(steamId) {
  if (!isConfigured()) return {};
  const pool = getPool();

  const [rows] = await pool.query(
    `SELECT ranked.item_id, ranked.rk, ranked.total FROM (
       SELECT ii.item_id, ii.owner_steam_id,
              ROW_NUMBER() OVER (PARTITION BY ii.definition_id, ii.paint_kit_override
                                  ORDER BY ii.float_value ASC, ii.item_id ASC) AS rk,
              COUNT(*) OVER (PARTITION BY ii.definition_id, ii.paint_kit_override) AS total
       FROM item_instances ii
       JOIN item_definitions id ON id.definition_id = ii.definition_id
       WHERE ii.deleted = 0
         AND id.item_type = 0
         AND id.display_name LIKE '% | %'
         AND ii.float_value > 0
         AND ii.definition_id IN (
           SELECT o.definition_id FROM item_instances o WHERE o.owner_steam_id = ? AND o.deleted = 0
         )
     ) ranked
     WHERE ranked.owner_steam_id = ? AND ranked.rk <= 3`,
    [steamId, steamId]
  );

  const byItemId = {};
  for (const row of rows) {
    byItemId[row.item_id] = { rank: Number(row.rk), total: Number(row.total) };
  }
  return byItemId;
}

const localExports = { listInventory, getFloatRanks };

// In DB_MODE=remote, this proxies to the VPS's internal DB API instead of
// querying MySQL directly - see server/lib/dbApiClient.js.
module.exports = REMOTE_MODE ? makeRemoteProxy("inventoryDb", localExports, ["listInventory", "getFloatRanks"]) : localExports;
