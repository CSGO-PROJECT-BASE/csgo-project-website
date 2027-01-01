"use strict";

// Social post reward (18 Nov 2026): server/lib/socialRewardDb.js and how a
// day of Supporter joins the role answers in server/lib/donationsDb.js.
// Same mocked-pool technique as the other *Db.test.js files.

const test = require("node:test");
const assert = require("node:assert/strict");

const writeDbPath = require.resolve("../server/lib/writeDb");

/** @type {{sql: string, params: unknown[]}[]} */
let calls;
let scenario;

require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params });
        if (scenario.missingTable && sql.includes("social_post_days")) {
          const err = new Error("Table 'csgo_project.social_post_days' doesn't exist");
          err.code = "ER_NO_SUCH_TABLE";
          throw err;
        }
        if (sql.startsWith("INSERT IGNORE INTO social_post_days")) return [{ affectedRows: scenario.insertAffected }];
        if (sql.startsWith("SELECT post_ref")) return [scenario.todayRow ? [scenario.todayRow] : []];
        if (sql.startsWith("UPDATE social_post_days")) return [{ affectedRows: scenario.revokeAffected }];
        if (sql.includes("MAX(expires_at)")) return [[{ until: scenario.until }]];
        if (sql.includes("FROM social_post_days")) return [scenario.socialRows.map((steamId) => ({ steamId }))];
        if (sql.includes("information_schema")) return [[{ n: 3 }]];
        if (sql.includes("FROM donators")) return [scenario.payments];
        if (sql.includes("FROM donation_subscriptions")) return [scenario.subscriptions];
        return [[]];
      }
    })
  }
};

const socialRewardDb = require("../server/lib/socialRewardDb");
const donationsDb = require("../server/lib/donationsDb");

const PLAYER = "76561198000000001";
const OTHER = "76561198000000002";

test.beforeEach(() => {
  calls = [];
  scenario = {
    missingTable: false,
    insertAffected: 1,
    todayRow: null,
    revokeAffected: 1,
    until: 0,
    socialRows: [],
    payments: [],
    subscriptions: []
  };
});

test("grantSocialDay writes one 24 hour day keyed by the UK day", async () => {
  const before = Math.floor(Date.now() / 1000);
  const out = await socialRewardDb.grantSocialDay(PLAYER, "tiktok:7300000000000000001");
  assert.equal(out.ok, true);
  assert.equal(out.already, false);
  const insert = calls.find((c) => c.sql.startsWith("INSERT IGNORE INTO social_post_days"));
  assert.ok(insert);
  const [steam, day, ref, granted, expires] = insert.params;
  assert.equal(steam, PLAYER);
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(ref, "tiktok:7300000000000000001");
  assert.ok(granted >= before);
  assert.equal(expires - granted, 24 * 60 * 60);
  assert.match(insert.sql, /VALUES \(\?, \?, \?, \?, \?, 0\)/);
});

test("the same post sent twice is 'already', a different post the same day is refused", async () => {
  scenario.insertAffected = 0;
  scenario.todayRow = { post_ref: "tiktok:1111", expires_at: 1900000000 };
  const again = await socialRewardDb.grantSocialDay(PLAYER, "tiktok:1111");
  assert.deepEqual(again, { ok: true, expiresAt: 1900000000, already: true });
  const other = await socialRewardDb.grantSocialDay(PLAYER, "youtube:abcdEFGH123");
  assert.deepEqual(other, { ok: false, error: "already_today" });
});

test("a bad post reference is refused before the database is touched", async () => {
  await assert.rejects(() => socialRewardDb.grantSocialDay(PLAYER, "has spaces in it"), (e) => e.status === 400);
  await assert.rejects(() => socialRewardDb.revokeSocialDay(PLAYER, ""), (e) => e.status === 400);
  assert.equal(calls.length, 0);
});

test("revokeSocialDay only touches a day that is not already revoked", async () => {
  const out = await socialRewardDb.revokeSocialDay(PLAYER, "x:12345");
  assert.deepEqual(out, { ok: true, revoked: 1 });
  assert.match(calls[0].sql, /revoked_at = 0/);
});

test("before the migration, roles keep working and a grant asks for the migration", async () => {
  scenario.missingTable = true;
  assert.deepEqual(await socialRewardDb.activeMembershipRows(PLAYER), []);
  assert.equal(await socialRewardDb.activeUntil(PLAYER), 0);
  await assert.rejects(() => socialRewardDb.grantSocialDay(PLAYER, "tiktok:1111"), (e) => e.code === "MIGRATION_NEEDED");
});

test("a running social day makes a free player a Supporter (donator) in getRoleSummary", async () => {
  scenario.socialRows = [PLAYER];
  scenario.until = 1900000000;
  const summary = await donationsDb.getRoleSummary(PLAYER);
  assert.equal(summary.role, "donator");
  assert.equal(summary.socialUntil, 1900000000);
});

test("a Supporter+ who posts keeps Supporter+", async () => {
  scenario.socialRows = [PLAYER];
  scenario.subscriptions = [{ role: "supporter", status: "active" }];
  const summary = await donationsDb.getRoleSummary(PLAYER);
  assert.equal(summary.role, "supporter");
});

test("a charged-back account gets no role from a social day", async () => {
  scenario.socialRows = [PLAYER];
  scenario.payments = [{ role: "donator", plan: "monthly", status: "disputed" }];
  const summary = await donationsDb.getRoleSummary(PLAYER);
  assert.equal(summary.role, null);
  assert.equal(summary.socialUntil, 0);
});

test("listRoleHolders includes players with a running social day", async () => {
  scenario.socialRows = [OTHER];
  scenario.subscriptions = [{ steamId: PLAYER, role: "supporter", status: "active" }];
  const holders = await donationsDb.listRoleHolders();
  assert.deepEqual(
    holders.map((h) => [h.steamId, h.role]),
    [
      [PLAYER, "supporter"],
      [OTHER, "donator"]
    ]
  );
});
