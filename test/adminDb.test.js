"use strict";

// Coverage for server/lib/adminDb.js's permission-gated write path -
// resolveReport is the one state-changing action left on the Admin page
// (server/routes/admin.js), and its authorization check
// (admin_whitelist.can_moderate_reports) has to run and be enforced BEFORE
// the UPDATE, not just be checked incidentally - a regression here would be
// a real privilege-escalation bug (any whitelisted-but-non-moderator admin
// staff account resolving reports), not just a display glitch. Same
// mocked-pool technique as test/friendsDb.test.js.

const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../server/lib/db");
const writeDbPath = require.resolve("../server/lib/writeDb");

/** @type {{sql: string, params: unknown[]}[]} */
let readCalls;
/** @type {{sql: string, params: unknown[]}[]} */
let writeCalls;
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
        if (sql.includes("can_moderate_reports FROM admin_whitelist")) {
          return [scenario.permissionRow ? [scenario.permissionRow] : []];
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
      query: async (sql, params) => {
        writeCalls.push({ sql, params });
        if (sql.startsWith("UPDATE player_reports")) {
          return [{ affectedRows: scenario.updateAffectedRows }];
        }
        if (sql.includes("SELECT subject_steam_id FROM player_reports")) {
          return [scenario.subjectRow ? [scenario.subjectRow] : []];
        }
        if (sql.startsWith("INSERT INTO admin_audit_log")) {
          return [{ insertId: 1 }];
        }
        return [[]];
      }
    })
  }
};

const adminDb = require("../server/lib/adminDb");

test.beforeEach(() => {
  readCalls = [];
  writeCalls = [];
  scenario = { permissionRow: { can_moderate_reports: 1 }, updateAffectedRows: 1, subjectRow: { subject_steam_id: "76561198000000009" } };
});

function writeSql(fragment) {
  return writeCalls.filter((c) => c.sql.includes(fragment));
}

test("resolveReport refuses a whitelisted admin who lacks can_moderate_reports, before touching the UPDATE", async () => {
  scenario.permissionRow = { can_moderate_reports: 0 };
  const result = await adminDb.resolveReport(42, "76561198000000001");
  assert.deepEqual(result, { ok: false, error: "forbidden" });
  assert.equal(writeSql("UPDATE player_reports").length, 0, "must never attempt the write for a non-moderator");
  assert.equal(writeSql("INSERT INTO admin_audit_log").length, 0);
});

test("resolveReport refuses an actor with no admin_whitelist row at all (not just canModerateReports=0)", async () => {
  scenario.permissionRow = null;
  const result = await adminDb.resolveReport(42, "76561198000000001");
  assert.deepEqual(result, { ok: false, error: "forbidden" });
  assert.equal(writeCalls.length, 0);
});

test("resolveReport reports not-found/already-resolved when the UPDATE affects no rows, and does not log a bogus action", async () => {
  scenario.updateAffectedRows = 0;
  const result = await adminDb.resolveReport(42, "76561198000000001");
  assert.deepEqual(result, { ok: false, error: "not_found_or_already_resolved" });
  assert.equal(writeSql("INSERT INTO admin_audit_log").length, 0, "a no-op resolve must not create an audit trail entry");
});

test("resolveReport succeeds for a permitted moderator, updates the row, and logs the action against the report's real subject", async () => {
  const result = await adminDb.resolveReport(42, "76561198000000001");
  assert.deepEqual(result, { ok: true });
  const update = writeSql("UPDATE player_reports")[0];
  assert.deepEqual(update.params.slice(2), [42]); // report_id bound correctly, resolved_at=0 guard is literal in the SQL text
  const audit = writeSql("INSERT INTO admin_audit_log")[0];
  assert.ok(audit, "expected an audit log entry for a real resolution");
  assert.deepEqual(audit.params.slice(0, 3), ["76561198000000001", "report_resolve", "76561198000000009"]);
});

test("resolveReport still succeeds (best-effort) even if the follow-up subject lookup comes back empty", async () => {
  scenario.subjectRow = null;
  const result = await adminDb.resolveReport(42, "76561198000000001");
  assert.deepEqual(result, { ok: true });
  const audit = writeSql("INSERT INTO admin_audit_log")[0];
  assert.equal(audit.params[2], 0, "falls back to target_steam_id=0 rather than throwing when the subject row is missing");
});

test("getPlayerDossier rejects a malformed steamId without ever querying the database", async () => {
  const result = await adminDb.getPlayerDossier("not-a-steam-id");
  assert.equal(result, null);
  assert.equal(readCalls.length, 0);
});

test("searchPlayers does an exact steam_id lookup for a 17-digit query, not a LIKE scan", async () => {
  await adminDb.searchPlayers("76561198000000001");
  const call = readCalls.find((c) => c.sql.includes("FROM website_players"));
  assert.ok(call.sql.includes("WHERE steam_id = ?"));
  assert.ok(!call.sql.includes("LIKE"));
});

test("searchPlayers does a persona_name LIKE search for a non-numeric query", async () => {
  await adminDb.searchPlayers("some player name");
  const call = readCalls.find((c) => c.sql.includes("FROM website_players"));
  assert.ok(call.sql.includes("persona_name LIKE ?"));
});
