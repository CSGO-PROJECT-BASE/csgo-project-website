"use strict";

// Coverage for server/lib/friendsDb.js's concurrency-sensitive logic -
// specifically sendFriendRequest/acceptFriendRequest's transaction +
// row-locking behavior, which exists to prevent two near-simultaneous
// mutual friend requests (A->B and B->A arriving at almost the same time)
// from producing two one-directional rows instead of one auto-accepted
// friendship. This is exactly the kind of subtle, hard-to-see-by-eye logic
// the previous audit passes flagged as the next highest-value untested
// surface after skinsDb/exchangeDb.
//
// Same black-box, mocked-pool technique as test/skinsDbFilters.test.js /
// test/exchangeDbFilters.test.js: server/lib/db.js (the read pool) and
// server/lib/writeDb.js (the write pool, including its transactional
// connection - getConnection/beginTransaction/query/commit/rollback/
// release) are swapped via the require cache for fakes that record every
// call and return configurable canned rows, so the real transaction logic
// in friendsDb.js runs end-to-end with no live MySQL needed.

const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../server/lib/db");
const writeDbPath = require.resolve("../server/lib/writeDb");

/** @type {{sql: string, params: unknown[]}[]} */
let readCalls;
/** @type {{op?: string, sql?: string, params?: unknown[]}[]} */
let connCalls;
/** @type {{targetExists: boolean, existingRow: object|null, pendingRow: object|null}} */
let scenario;

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        readCalls.push({ sql, params });
        if (sql.includes("FROM website_players WHERE steam_id")) {
          return [scenario.targetExists ? [{ steam_id: params[0] }] : []];
        }
        return [[]];
      }
    })
  }
};

require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      // removeFriendLink queries the pool directly, no transaction.
      query: async (sql, params) => {
        connCalls.push({ sql, params });
        return [{ affectedRows: 1 }];
      },
      getConnection: async () => ({
        beginTransaction: async () => connCalls.push({ op: "begin" }),
        commit: async () => connCalls.push({ op: "commit" }),
        rollback: async () => connCalls.push({ op: "rollback" }),
        release: () => connCalls.push({ op: "release" }),
        query: async (sql, params) => {
          connCalls.push({ sql, params });
          // "existing" check: is there ALREADY a row A->B, any status?
          if (sql.includes("SELECT status FROM friends") && !sql.includes("status = 0")) {
            return [scenario.existingRow ? [scenario.existingRow] : []];
          }
          // Both the outer "reverse" check (sendFriendRequest) and the
          // inner "pending" check (acceptFriendRequestOnConnection) target
          // the same conceptual row (a pending request the OTHER way) -
          // one scenario flag covers both, same as they'd see the same
          // real row in a real transaction.
          if (sql.includes("status = 0 FOR UPDATE")) {
            return [scenario.pendingRow ? [scenario.pendingRow] : []];
          }
          return [[]];
        }
      })
    })
  }
};

const friendsDb = require("../server/lib/friendsDb");

test.beforeEach(() => {
  readCalls = [];
  connCalls = [];
  scenario = { targetExists: true, existingRow: null, pendingRow: null };
});

function connSql(fragment) {
  return connCalls.filter((c) => c.sql && c.sql.includes(fragment));
}

test("sendFriendRequest to yourself is rejected before touching the database at all", async () => {
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000001");
  assert.equal(result.ok, false);
  assert.match(result.error, /cannot send a friend request to yourself/i);
  assert.equal(readCalls.length, 0);
  assert.equal(connCalls.length, 0);
});

test("a request to a player who has never registered is rejected before opening a transaction", async () => {
  scenario.targetExists = false;
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000002");
  assert.equal(result.ok, false);
  assert.match(result.error, /has not registered/i);
  // No transaction should ever have been opened - the whole point of
  // checking this first is to fail before taking any lock.
  assert.equal(connCalls.length, 0);
});

test("an already-pending request in the same direction is reported, not duplicated", async () => {
  scenario.existingRow = { status: 0 };
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000002");
  assert.equal(result.ok, false);
  assert.match(result.error, /already pending/i);
  assert.equal(connSql("rollback").length + connCalls.filter((c) => c.op === "rollback").length, 1);
  assert.equal(connSql("INSERT INTO friends").length, 0, "must not insert a second pending row on top of the first");
});

test("an existing friendship is reported as already-friends, not re-sent", async () => {
  scenario.existingRow = { status: 1 };
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000002");
  assert.equal(result.ok, false);
  assert.match(result.error, /already friends/i);
  assert.equal(connCalls.filter((c) => c.op === "rollback").length, 1);
});

test("a mutual request (the other player already has a pending request to you) auto-accepts instead of creating a second one-directional row", async () => {
  scenario.pendingRow = { status: 0 };
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000002");
  assert.equal(result.ok, true);
  // Must go through the accept path (UPDATE the existing row + upsert the
  // reverse one), never the plain "insert a new pending request" path.
  assert.equal(connSql("UPDATE friends SET status = 1").length, 1);
  assert.equal(connSql("ON DUPLICATE KEY UPDATE status = 1").length, 1);
  assert.equal(connSql("VALUES (?, ?, 0, ?)").length, 0, "must not also insert a fresh pending row");
  assert.equal(connCalls.filter((c) => c.op === "commit").length, 1);
  assert.equal(connCalls.filter((c) => c.op === "rollback").length, 0);
});

test("no existing relationship at all creates exactly one new pending row and commits", async () => {
  const result = await friendsDb.sendFriendRequest("76561198000000001", "76561198000000002");
  assert.equal(result.ok, true);
  const inserts = connSql("VALUES (?, ?, 0, ?)");
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].params, ["76561198000000001", "76561198000000002", inserts[0].params[2]]);
  assert.equal(connCalls.filter((c) => c.op === "commit").length, 1);
});

test("acceptFriendRequest with no matching pending request rolls back and reports it's gone", async () => {
  // pendingRow left null (default) - nothing to accept.
  const result = await friendsDb.acceptFriendRequest("76561198000000002", "76561198000000001");
  assert.equal(result.ok, false);
  assert.match(result.error, /no longer available/i);
  assert.equal(connCalls.filter((c) => c.op === "commit").length, 0);
  assert.equal(connCalls.filter((c) => c.op === "rollback").length, 1);
});

test("acceptFriendRequest with a real pending request updates it AND upserts the reverse row (auto-mutual), then commits", async () => {
  scenario.pendingRow = { status: 0 };
  const result = await friendsDb.acceptFriendRequest("76561198000000002", "76561198000000001");
  assert.equal(result.ok, true);
  assert.equal(connSql("UPDATE friends SET status = 1").length, 1);
  assert.equal(connSql("ON DUPLICATE KEY UPDATE status = 1").length, 1);
  assert.equal(connCalls.filter((c) => c.op === "commit").length, 1);
  assert.equal(connCalls.filter((c) => c.op === "rollback").length, 0);
});

test("removeFriendLink deletes both directions of the relationship in one statement", async () => {
  await friendsDb.removeFriendLink("76561198000000001", "76561198000000002");
  const call = connCalls.find((c) => c.sql && c.sql.includes("DELETE FROM friends"));
  assert.ok(call, "expected a DELETE FROM friends call");
  assert.deepEqual(call.params, ["76561198000000001", "76561198000000002", "76561198000000002", "76561198000000001"]);
});
