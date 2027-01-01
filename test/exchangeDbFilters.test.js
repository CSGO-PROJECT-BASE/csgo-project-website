"use strict";

// Coverage for server/lib/exchangeDb.js's query-building logic, exercised
// through the public listItems() - same mocked-pool approach as
// test/skinsDbFilters.test.js (see that file's header for the full
// reasoning). This file's filter logic is the most heavily-caveated code in
// the app (mislabeled item_type=0/1 rows, case-vs-capsule name splitting,
// wear-band boundary math) - exactly the kind of logic a silent regression
// in would be very easy to miss without a live DB to eyeball results against.

const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../server/lib/db");

/** @type {{ sql: string, params: unknown[] }[]} */
let calls;

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params: params || [] });
        // hasCountIndex()'s information_schema probe also comes through
        // here - an empty result is exactly "index not found", which just
        // means no USE INDEX hint gets added, harmless for these tests.
        return [[]];
      }
    })
  }
};

const exchangeDb = require("../server/lib/exchangeDb");
const { escapeLikePattern } = require("../server/lib/sqlLike");

function countCall() {
  const call = calls.find((c) => c.sql.includes("COUNT(DISTINCT ii.definition_id)"));
  assert.ok(call, "expected listItems() to run its COUNT(DISTINCT ...) query");
  return call;
}

test.beforeEach(() => {
  calls = [];
});

test("a sticker-slot filter naming an unknown sticker short-circuits with no query at all", async () => {
  const result = await exchangeDb.listItems({ stickerSlots: [{ slot: 0, defIndices: [] }] });
  assert.equal(calls.length, 0, "expected no DB round trip for a filter that can never match");
  assert.deepEqual(result.items, []);
  assert.equal(result.total, 0);
});

test("itemType=case matches Case/Package/Parcel/Pallet/Souvenir Highlight names, not their absence", async () => {
  await exchangeDb.listItems({ itemType: "case" });
  const { sql } = countCall();
  assert.ok(sql.includes("id.display_name LIKE '%Case%'"));
  assert.ok(!sql.includes("NOT LIKE '%Case%'"), "case should match those names, not exclude them (that's capsule's job)");
});

test("itemType=capsule is exactly the complement of itemType=case within the same container bucket", async () => {
  await exchangeDb.listItems({ itemType: "capsule" });
  const { sql } = countCall();
  assert.ok(sql.includes("NOT LIKE '%Case%'"));
  assert.ok(sql.includes("NOT LIKE '%Package%'"));
  assert.ok(sql.includes("NOT LIKE '%Parcel%'"));
  assert.ok(sql.includes("NOT LIKE '%Pallet%'"));
  assert.ok(sql.includes("NOT LIKE '%Souvenir Highlight%'"));
});

test("Condition Factory New uses a strict upper bound (float < 0.07), not inclusive", async () => {
  await exchangeDb.listItems({ conditions: ["FN"] });
  const { sql, params } = countCall();
  assert.ok(sql.includes("(ii.float_value >= ? AND ii.float_value < ?)"));
  assert.deepEqual(params, [0, 0.07]);
});

test("Condition Battle-Scarred is the one band with an inclusive upper bound (float can be exactly 1)", async () => {
  await exchangeDb.listItems({ conditions: ["BS"] });
  const { sql, params } = countCall();
  assert.ok(sql.includes("(ii.float_value >= ? AND ii.float_value <= ?)"));
  assert.deepEqual(params, [0.45, 1]);
});

test("multiple Condition checkboxes are OR'd together, not AND'd", async () => {
  await exchangeDb.listItems({ conditions: ["FN", "BS"] });
  const { sql, params } = countCall();
  assert.match(sql, /\(\(ii\.float_value >= \? AND ii\.float_value < \?\) OR \(ii\.float_value >= \? AND ii\.float_value <= \?\)\)/);
  assert.deepEqual(params, [0, 0.07, 0.45, 1]);
});

test("Quality checkboxes (StatTrak/Souvenir/Normal) are OR'd, matching only the ones selected", async () => {
  await exchangeDb.listItems({ qualities: ["stattrak", "normal"] });
  const { sql } = countCall();
  assert.ok(sql.includes("ii.stattrak_count >= 0"));
  assert.ok(sql.includes("(ii.stattrak_count < 0 AND ii.souvenir = 0)"));
  assert.ok(!sql.includes("ii.souvenir = 1"), "souvenir wasn't selected, so its clause should be absent");
});

test("an unrecognized/retired Source value is silently ignored, not passed into the query", async () => {
  await exchangeDb.listItems({ origin: "container" }); // retired pre-mint value
  const { sql, params } = countCall();
  assert.ok(!sql.includes("ii.origin = ?"));
  assert.ok(!params.includes("container"));
});

test("a current Source value is filtered on", async () => {
  await exchangeDb.listItems({ origin: "drop" });
  const { sql, params } = countCall();
  assert.ok(sql.includes("ii.origin = ?"));
  assert.ok(params.includes("drop"));
});

test("weapon/skin filters build the right LIKE shape and escape the input", async () => {
  await exchangeDb.listItems({ weapon: "AK-47", skin: "50% Off" });
  const { params } = countCall();
  assert.ok(params.includes(`${escapeLikePattern("AK-47")} | %`));
  assert.ok(params.includes(`% | %${escapeLikePattern("50% Off")}%`));
});

test("an owner filter is applied and skips the USE INDEX hint (measured slower with an owner filter present)", async () => {
  await exchangeDb.listItems({ ownerSteamId: "76561198000000000" });
  const { sql, params } = countCall();
  assert.ok(sql.includes("ii.owner_steam_id = ?"));
  assert.ok(params.includes("76561198000000000"));
  assert.ok(!sql.includes("USE INDEX"), "an owner-filtered query should never carry the deleted/origin index hint");
});

test("clampPerPage/clampPage cap what a caller can request, even a hand-crafted huge one", async () => {
  await exchangeDb.listItems({ perPage: 999999, page: 999999999 });
  const selectCall = calls.find((c) => c.sql.includes("GROUP BY ii.definition_id"));
  assert.ok(selectCall, "expected the grouped SELECT to run");
  const [perPage, offset] = selectCall.params.slice(-2);
  assert.equal(perPage, exchangeDb.MAX_PER_PAGE);
  assert.equal(offset, (exchangeDb.MAX_PAGE - 1) * exchangeDb.MAX_PER_PAGE);
});
