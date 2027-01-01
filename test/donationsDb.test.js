"use strict";

// Coverage for server/lib/donationsDb.js - the money/payment write layer.
// Focused on the properties that actually matter for correctness here: a
// duplicate-delivered Square webhook must update a payment's status without
// ever being able to silently reassign WHO it's attributed to, and the
// monthly-total date math (which drives the progress bar and, indirectly,
// what an admin sees as "this month's donations") must use real UTC month
// boundaries. Same mocked-pool technique as the other *Db.test.js files.

const test = require("node:test");
const assert = require("node:assert/strict");

const writeDbPath = require.resolve("../server/lib/writeDb");

/** @type {{sql: string, params: unknown[]}[]} */
let writeCalls;
let scenario;

require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        writeCalls.push({ sql, params });
        if (sql.startsWith("UPDATE donators")) return [{ affectedRows: scenario.updateAffectedRows }];
        if (sql.startsWith("SELECT COALESCE(SUM")) return [[{ total: scenario.monthlyTotal }]];
        return [{ affectedRows: 1, insertId: 1 }];
      }
    })
  }
};

const donationsDb = require("../server/lib/donationsDb");

test.beforeEach(() => {
  writeCalls = [];
  scenario = { updateAffectedRows: 1, monthlyTotal: 0 };
});

test("upsertPayment refuses to write a row with no squarePaymentId (nothing to reconcile a later webhook against)", async () => {
  await assert.rejects(
    () => donationsDb.upsertPayment({ steamId: "76561198000000001", amount: 5, currency: "GBP", squarePaymentId: "", internalReference: "CS-DON-X", status: "paid" }),
    /squarePaymentId/
  );
  assert.equal(writeCalls.length, 0);
});

test("upsertPayment's ON DUPLICATE KEY UPDATE never touches steam_id, internal_reference, or created_at", async () => {
  // This is the property that keeps a redelivered/duplicate Square webhook
  // safe: it can update status/amount/currency, never WHO the donation is
  // attributed to or WHEN it was originally created. If a future edit adds
  // any of these to the UPDATE clause, that's a real security-relevant
  // regression (a payment silently reassignable to a different steam_id),
  // not a style nit.
  await donationsDb.upsertPayment({
    steamId: "76561198000000001",
    amount: 10,
    currency: "GBP",
    squarePaymentId: "sq_123",
    internalReference: "CS-DON-ABC123",
    status: "paid",
    isAnonymous: false,
    showAmount: true
  });
  const insert = writeCalls.find((c) => c.sql.startsWith("INSERT INTO donators"));
  assert.ok(insert);
  const updateClause = insert.sql.slice(insert.sql.indexOf("ON DUPLICATE KEY UPDATE"));
  // 7 Oct 2026: the status is no longer copied blindly. A payment marked
  // refunded or charged back keeps that mark when it is written again.
  assert.ok(updateClause.includes("WHEN status IN ('disputed', 'refunded') THEN status"));
  assert.ok(updateClause.includes("ELSE VALUES(status)"));
  assert.ok(updateClause.includes("amount = VALUES(amount)"));
  assert.ok(updateClause.includes("currency = VALUES(currency)"));
  assert.ok(updateClause.includes("updated_at = VALUES(updated_at)"));
  assert.ok(!updateClause.includes("steam_id"), "steam_id must never be reassignable via a duplicate-key update");
  assert.ok(!updateClause.includes("internal_reference"), "internal_reference must never change on a duplicate-key update");
  assert.ok(!updateClause.includes("created_at"), "created_at must never be reset by a later webhook replay");
  assert.ok(!updateClause.includes("is_anonymous"), "privacy flags are set once at creation, not overwritten by a later event");
  assert.ok(!updateClause.includes("show_amount"));
});

test("updateStatusByPaymentId reports true only when a row actually changed", async () => {
  scenario.updateAffectedRows = 1;
  assert.equal(await donationsDb.updateStatusByPaymentId("sq_123", "refunded"), true);

  scenario.updateAffectedRows = 0;
  assert.equal(await donationsDb.updateStatusByPaymentId("sq_unknown", "refunded"), false);
});

test("getMonthlyTotal queries the real current UTC calendar-month boundaries, not a rolling 30 days", async () => {
  scenario.monthlyTotal = 123.45;
  const before = new Date();
  const total = await donationsDb.getMonthlyTotal();
  assert.equal(total, 123.45);

  const expectedStart = Math.floor(Date.UTC(before.getUTCFullYear(), before.getUTCMonth(), 1) / 1000);
  const expectedNextStart = Math.floor(Date.UTC(before.getUTCFullYear(), before.getUTCMonth() + 1, 1) / 1000);
  const call = writeCalls.find((c) => c.sql.startsWith("SELECT COALESCE(SUM"));
  assert.ok(call);
  const [start, nextStart] = call.params;
  // Compared with a small tolerance rather than exact equality: this test
  // and the function under test each call `new Date()` independently, a
  // handful of milliseconds apart - immaterial except in the vanishingly
  // rare case both land exactly either side of a month boundary.
  assert.ok(Math.abs(start - expectedStart) < 5, `expected month start near ${expectedStart}, got ${start}`);
  assert.ok(Math.abs(nextStart - expectedNextStart) < 5, `expected next-month start near ${expectedNextStart}, got ${nextStart}`);
  assert.ok(nextStart > start, "next month's boundary must be after this month's");
});

test("updateSubscriptionStatus preserves the existing charged_through_date when the webhook doesn't carry a new one (COALESCE, not overwrite)", async () => {
  await donationsDb.updateSubscriptionStatus("sub_123", { status: "active", canceledDate: null, chargedThroughDate: null });
  const update = writeCalls.find((c) => c.sql.startsWith("UPDATE donation_subscriptions"));
  assert.ok(update);
  // A regression that simplified this to a plain `charged_through_date = ?`
  // would silently erase a previously-known paid-through date every time a
  // webhook fires without one - COALESCE is what keeps that from happening.
  assert.match(update.sql, /charged_through_date = COALESCE\(\?, charged_through_date\)/);
});
