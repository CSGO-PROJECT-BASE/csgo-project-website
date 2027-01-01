"use strict";

// Coverage for server/lib/inventoryDb.js - the ownership scoping on
// listInventory (a player must only ever see their OWN items) and the
// getFloatRanks shape contract, which the file's own header comment
// documents as a real historical bug: this must return a plain object, not
// a Map, because a Map silently JSON.stringifies to "{}" across the
// DB_MODE=remote RPC boundary, which previously broke every rank badge in
// a remote deployment with no visible error. Same mocked-pool technique as
// the other *Db.test.js files.

const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../server/lib/db");

/** @type {{sql: string, params: unknown[]}[]} */
let calls;
let scenario;

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params });
        // Checked before the listInventory shape below: getFloatRanks'
        // query also contains "owner_steam_id = ?" (inside its inner
        // ownership subquery), so that check alone isn't specific enough
        // to tell the two apart - ROW_NUMBER() OVER only ever appears in
        // getFloatRanks' query.
        if (sql.includes("ROW_NUMBER() OVER")) {
          return [scenario.rankRows];
        }
        if (sql.includes("FROM item_instances ii") && sql.includes("JOIN item_definitions") && sql.includes("owner_steam_id = ?")) {
          return [scenario.inventoryRows];
        }
        if (sql.includes("FROM item_stickers WHERE item_id IN")) {
          return [scenario.stickerRows];
        }
        return [[]];
      }
    })
  }
};

const inventoryDb = require("../server/lib/inventoryDb");

test.beforeEach(() => {
  calls = [];
  scenario = { inventoryRows: [], stickerRows: [], rankRows: [] };
});

test("listInventory is scoped to the requested owner_steam_id", async () => {
  scenario.inventoryRows = [
    { item_id: 1, display_name: "AK-47 | Redline", rarity: 4, item_type: 0, float_value: 0.1, paint_seed: 1, stattrak_count: -1, nametag: null, souvenir: 0, tournament_event_id: 0, paint_kit_override: 0, created_at: 1, origin: "drop", owner_steam_id: "76561198000000001", def_index: 7, paint_kit: 282, collection_name: "The Phoenix Collection" }
  ];
  await inventoryDb.listInventory("76561198000000001");
  const mainCall = calls.find((c) => c.sql.includes("owner_steam_id = ?"));
  assert.deepEqual(mainCall.params, ["76561198000000001"]);
});

test("an empty inventory short-circuits before querying stickers at all", async () => {
  scenario.inventoryRows = [];
  const result = await inventoryDb.listInventory("76561198000000001");
  assert.deepEqual(result, []);
  assert.equal(calls.filter((c) => c.sql.includes("item_stickers")).length, 0);
});

test("applied stickers are grouped under the correct item, not mixed across items", async () => {
  scenario.inventoryRows = [
    { item_id: 1, display_name: "AK-47 | Redline", rarity: 4, item_type: 0, float_value: 0.1, paint_seed: 1, stattrak_count: -1, nametag: null, souvenir: 0, tournament_event_id: 0, paint_kit_override: 0, created_at: 1, origin: "drop", owner_steam_id: "76561198000000001", def_index: 7, paint_kit: 282, collection_name: "x" },
    { item_id: 2, display_name: "M4A4 | Howl", rarity: 7, item_type: 0, float_value: 0.05, paint_seed: 2, stattrak_count: -1, nametag: null, souvenir: 0, tournament_event_id: 0, paint_kit_override: 0, created_at: 2, origin: "drop", owner_steam_id: "76561198000000001", def_index: 8, paint_kit: 309, collection_name: "y" }
  ];
  scenario.stickerRows = [
    { item_id: 1, slot: 0, sticker_def: 100, wear: 0 },
    { item_id: 2, slot: 0, sticker_def: 200, wear: 0 },
    { item_id: 2, slot: 1, sticker_def: 201, wear: 0 }
  ];
  const result = await inventoryDb.listInventory("76561198000000001");
  const item1 = result.find((r) => r.item_id === 1);
  const item2 = result.find((r) => r.item_id === 2);
  assert.equal(item1.stickers.length, 1);
  assert.equal(item1.stickers[0].sticker_def, 100);
  assert.equal(item2.stickers.length, 2);
  assert.deepEqual(item2.stickers.map((s) => s.sticker_def), [200, 201]);
});

test("getFloatRanks binds the same steamId to both the ownership subquery AND the outer filter", async () => {
  await inventoryDb.getFloatRanks("76561198000000001");
  const call = calls.find((c) => c.sql.includes("ROW_NUMBER() OVER"));
  assert.deepEqual(call.params, ["76561198000000001", "76561198000000001"]);
});

test("getFloatRanks returns a plain JSON-safe object keyed by item_id, never a Map", async () => {
  scenario.rankRows = [
    { item_id: 42, rk: 1, total: 5 },
    { item_id: 43, rk: 3, total: 8 }
  ];
  const ranks = await inventoryDb.getFloatRanks("76561198000000001");
  assert.equal(ranks instanceof Map, false, "must never be a Map - it silently JSON.stringifies to {} across the remote-mode RPC boundary");
  assert.deepEqual(JSON.parse(JSON.stringify(ranks)), { 42: { rank: 1, total: 5 }, 43: { rank: 3, total: 8 } });
  assert.equal(ranks[42].rank, 1);
  assert.equal(typeof ranks[42].rank, "number");
});
