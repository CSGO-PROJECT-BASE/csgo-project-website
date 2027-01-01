"use strict";

// Coverage for server/lib/skinsDb.js's query-building logic (buildFilterWhere,
// exercised through the public listItems()) - previously the single largest
// untested surface in the app: real WHERE-clause/parameter construction that
// decides what every visitor to the Skins Database actually sees, with no
// live MySQL instance available in CI (see test/server.test.js's header).
//
// Approach: server/lib/db.js is swapped out via the require cache for a fake
// pool that records every `pool.query(sql, params)` call and returns an empty
// result set, so listItems() runs its REAL filter-building code end-to-end
// without needing a database - only the two calls it makes (COUNT, then the
// paginated SELECT) are ever intercepted. This must happen before
// server/lib/skinsDb.js is first required in this process, since Node caches
// modules by resolved path on first require.
//
// Deliberately black-box: asserts against the SQL/params listItems() actually
// sends, not against buildFilterWhere directly (which isn't exported) - this
// is the same contract a real MySQL connection would see, so it keeps working
// if the internals are refactored as long as the query behavior doesn't
// change.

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
        return [[]]; // empty rows - every caller below only inspects total/items shape, not real data
      }
    })
  }
};

const skinsDb = require("../server/lib/skinsDb");
const itemClassification = require("../server/lib/itemClassification");
const { escapeLikePattern } = require("../server/lib/sqlLike");

function countCall() {
  const call = calls.find((c) => c.sql.includes("COUNT(*) AS total"));
  assert.ok(call, "expected listItems() to run a COUNT(*) query");
  return call;
}

test.beforeEach(() => {
  calls = [];
});

test("a sticker-slot filter naming an unknown sticker short-circuits with no query at all", async () => {
  const result = await skinsDb.listItems({ stickerSlots: [{ slot: 0, defIndices: [] }] });
  assert.equal(calls.length, 0, "expected no DB round trip for a filter that can never match");
  assert.deepEqual(result.items, []);
  assert.equal(result.total, 0);
});

test("itemType=weapon excludes the Knives & Gloves collection and nothing else", async () => {
  await skinsDb.listItems({ itemType: "weapon" });
  const { sql, params } = countCall();
  assert.match(sql, /id\.collection_name != \?/);
  assert.ok(!sql.includes("NOT ("), "weapon should not carry the glove-name exclusion fragment");
  assert.deepEqual(params, [0, itemClassification.KNIVES_GLOVES_COLLECTION]);
});

test("itemType=knife requires the Knives & Gloves collection and excludes every glove name", async () => {
  await skinsDb.listItems({ itemType: "knife" });
  const { sql, params } = countCall();
  assert.match(sql, /id\.collection_name = \?/);
  assert.ok(sql.includes("NOT ("), "knife should exclude glove names via a NOT (...) fragment");
  assert.deepEqual(params, [0, itemClassification.KNIVES_GLOVES_COLLECTION, ...itemClassification.gloveParams()]);
});

test("itemType=glove requires the Knives & Gloves collection and matches only glove names (no NOT)", async () => {
  await skinsDb.listItems({ itemType: "glove" });
  const { sql, params } = countCall();
  assert.match(sql, /id\.collection_name = \?/);
  // The glove fragment itself is a bare OR-of-LIKEs with no leading "NOT (" -
  // knife's test above already covers the negated form, this covers the
  // positive one so the two branches can't silently swap places.
  assert.ok(!/NOT\s*\(\(id\.display_name/.test(sql), "glove should match glove names directly, not exclude them");
  assert.deepEqual(params, [0, itemClassification.KNIVES_GLOVES_COLLECTION, ...itemClassification.gloveParams()]);
});

test("minAgeDays filters created_at <= cutoff (acquired at or before N days ago)", async () => {
  await skinsDb.listItems({ minAgeDays: 10 });
  const { sql, params } = countCall();
  assert.ok(sql.includes("ii.created_at <= ?"));
  assert.ok(!sql.includes("ii.created_at >= ?"));
  const expected = Math.floor(Date.now() / 1000) - 10 * 86400;
  const actual = params[params.length - 1];
  assert.ok(Math.abs(actual - expected) < 5, `expected cutoff near ${expected}, got ${actual}`);
});

test("maxAgeDays filters created_at >= cutoff (the opposite direction of minAgeDays)", async () => {
  await skinsDb.listItems({ maxAgeDays: 10 });
  const { sql, params } = countCall();
  assert.ok(sql.includes("ii.created_at >= ?"));
  assert.ok(!sql.includes("ii.created_at <= ?"));
  const expected = Math.floor(Date.now() / 1000) - 10 * 86400;
  const actual = params[params.length - 1];
  assert.ok(Math.abs(actual - expected) < 5, `expected cutoff near ${expected}, got ${actual}`);
});

test("a known rarity slug is filtered on; an unknown one finds nothing", async () => {
  await skinsDb.listItems({ rarity: "covert" });
  assert.deepEqual(countCall().params, [0, 5]); // covert = index 5 in RARITY_SLUGS

  calls = [];
  await skinsDb.listItems({ rarity: "not-a-real-rarity" });
  assert.match(countCall().sql, /id\.rarity = \?/);
  assert.deepEqual(countCall().params, [0, -1]); // no item has -1
});

test("search terms are LIKE-escaped so a literal % or _ isn't treated as a wildcard", async () => {
  await skinsDb.listItems({ search: "AK-47 (Field-Tested) 50%_off" });
  const { sql, params } = countCall();
  assert.ok(sql.includes("id.display_name LIKE ?"));
  assert.equal(params[params.length - 1], `%${escapeLikePattern("AK-47 (Field-Tested) 50%_off")}%`);
});

test("StatTrak/Souvenir/Normal combine into one OR'd clause, not three separate AND'd ones", async () => {
  await skinsDb.listItems({ statTrak: true, souvenir: true });
  const { sql } = countCall();
  assert.ok(sql.includes("(ii.stattrak_count >= 0 OR ii.souvenir = 1)"));
});

test("origin is passed through to the query verbatim (validation is the route's job, not this layer's)", async () => {
  await skinsDb.listItems({ origin: "mint_unbox" });
  const { params } = countCall();
  assert.ok(params.includes("mint_unbox"));
});

test("each selected sticker slot becomes its own EXISTS clause with the right slot + def list", async () => {
  await skinsDb.listItems({ stickerSlots: [{ slot: 2, defIndices: [111, 222] }] });
  const { sql, params } = countCall();
  assert.match(sql, /EXISTS \(SELECT 1 FROM item_stickers ist WHERE ist\.item_id = ii\.item_id AND ist\.slot = \? AND ist\.sticker_def IN \(\?,\?\)\)/);
  assert.deepEqual(params, [0, 2, 111, 222]);
});

test("clampPerPage/clampPage cap what a caller can request, even a hand-crafted huge one", async () => {
  await skinsDb.listItems({ perPage: 999999, page: 999999999 });
  const selectCall = calls.find((c) => c.sql.includes("LIMIT ? OFFSET ?"));
  assert.ok(selectCall, "expected the paginated SELECT to run");
  const [perPage, offset] = selectCall.params.slice(-2);
  assert.equal(perPage, skinsDb.MAX_PER_PAGE);
  assert.equal(offset, (skinsDb.MAX_PAGE - 1) * skinsDb.MAX_PER_PAGE);
});

test("listItemIdsUpTo: uses the page's own filters and never reads past one more than the limit", async () => {
  assert.deepEqual(await skinsDb.listItemIdsUpTo({ itemType: "knife", statTrak: true }, 20000), []);
  assert.equal(calls.length, 1);
  const bounded = calls[0];
  assert.match(bounded.sql, /LIMIT \?/);
  assert.equal(bounded.params.at(-1), 20001);
  calls = [];
  await skinsDb.listItems({ itemType: "knife", statTrak: true });
  assert.deepEqual(bounded.params.slice(0, -1), countCall().params);
});

test("listItemIdsUpTo: a search looks up the names first, then only those items", async () => {
  const db = require("../server/lib/db");
  const realPool = db.getPool;
  const asked = [];
  let names = [{ definition_id: 7 }, { definition_id: 9 }];
  // skinsDb took its own getPool when it was loaded, so it is loaded afresh here.
  db.getPool = () => ({
    query: async (sql, params) => {
      asked.push({ sql, params });
      return [/FROM item_definitions WHERE/.test(sql) ? names : [{ item_id: 1 }, { item_id: 2 }, { item_id: 3 }]];
    }
  });
  const skinsPath = require.resolve("../server/lib/skinsDb");
  const kept = require.cache[skinsPath];
  delete require.cache[skinsPath];
  try {
    const fresh = require("../server/lib/skinsDb");
    const filters = { search: "50%_off", collection: "The Mirage Collection" };
    assert.deepEqual(await fresh.listItemIdsUpTo(filters, 3), [1, 2, 3], "exactly the limit still fits");
    assert.deepEqual(asked[0].params, [`%${escapeLikePattern("50%_off")}%`, "The Mirage Collection", 201]);
    assert.match(asked[1].sql, /ii\.definition_id IN \(\?\)/);
    assert.deepEqual(asked[1].params.slice(-2), [[7, 9], 4]);
    assert.equal(await fresh.listItemIdsUpTo(filters, 2), null, "one over the limit does not");

    names = Array.from({ length: 201 }, (_, i) => ({ definition_id: i }));
    asked.length = 0;
    await fresh.listItemIdsUpTo(filters, 3);
    assert.doesNotMatch(asked[1].sql, /definition_id IN/, "a search that means everything gains nothing from the names");

    names = [];
    asked.length = 0;
    assert.deepEqual(await fresh.listItemIdsUpTo(filters, 3), []);
    assert.equal(asked.length, 1, "no such name, so the items are not read at all");
  } finally {
    db.getPool = realPool;
    require.cache[skinsPath] = kept;
  }
});
