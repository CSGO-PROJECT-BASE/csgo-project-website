"use strict";

// 19 Dec 2026: PayPal and Square were taken out of the website. What people
// already had must not change: memberships bought with either still show, still
// count, and a cancelled one still runs to the end of the month paid for.

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.NODE_ENV = "test";
const ME = "76561198000000001";

function stub(file, exports) {
  const id = require.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

const writes = [];
const rows = [
  { steamId: ME, squareSubscriptionId: "I-OLDPAYPAL01", role: "supporter", amount: 8, currency: "GBP", status: "active", canceledDate: null, cardBrand: "PayPal" },
  { steamId: ME, squareSubscriptionId: "sq-old-1", role: null, amount: 4, currency: "GBP", status: "canceled", canceledDate: "2026-11-01", cardBrand: "VISA" },
  { steamId: ME, squareSubscriptionId: `patreon:123:donator:${ME}`, role: "donator", amount: 4, currency: "GBP", status: "active", canceledDate: null }
];
const { computeRoleState } = require("../server/lib/supporterRoles");
const cfg = require("../server/lib/donationsConfig").getConfig();
let payments = [];
const note = (name) => async (...args) => { writes.push([name, args]); };
stub("../server/lib/donationsDb", {
  getRoleSummary: async () => computeRoleState({ payments, subscriptions: rows }, cfg),
  listSubscriptionsBySteamId: async (steamId) => rows.filter((r) => r.steamId === steamId),
  getMonthlyTotal: async () => 12,
  expireEndedSubscriptions: async () => 0,
  upsertPayment: note("upsertPayment"),
  upsertSubscription: note("upsertSubscription"),
  updateSubscriptionStatus: note("updateSubscriptionStatus"),
  updateStatusByPaymentId: note("updateStatusByPaymentId")
});
stub("../server/lib/authMiddleware", {
  requireAuthApi: (req, res, next) => { req.session = { steamId: ME }; next(); },
  requireWhitelistApi: (req, res, next) => next()
});

const app = express();
app.use("/api/donations", require("../server/routes/donations"));
let server, base;
test.before(() => new Promise((resolve) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}/api/donations`; resolve(); }); }));
test.after(() => server.close());
const get = async (path, options) => { const res = await fetch(base + path, options); return { status: res.status, body: await res.json() }; };

test("a membership paid through PayPal still counts", async () => {
  payments = [];
  const { body } = await get("/my-roles");
  assert.equal(body.role, "supporter");
  assert.equal(body.monthlyRole, "supporter");
});

test("a lifetime membership bought before Patreon still counts, and an old chargeback still removes everything", async () => {
  payments = [{ role: "supporter", plan: "lifetime", status: "paid" }];
  assert.equal((await get("/my-roles")).body.lifetimeRole, "supporter");
  payments.push({ role: null, plan: "monthly", status: "disputed" });
  const { body } = await get("/my-roles");
  assert.equal(body.role, null);
  assert.equal(body.chargeback, true);
});

test("old PayPal and Square memberships are still listed with Patreon ones", async () => {
  const { body } = await get("/subscriptions");
  assert.deepEqual(body.subscriptions.map((s) => [s.id, s.role, s.status]), [
    ["I-OLDPAYPAL01", "Supporter+", "active"],
    ["sq-old-1", "Supporter", "canceled"],
    [`patreon:123:donator:${ME}`, "Supporter", "active"]
  ]);
});

test("a Patreon membership is still cancelled on Patreon; an older one changes nothing here", async () => {
  const patreon = await get(`/subscriptions/${encodeURIComponent(rows[2].squareSubscriptionId)}/cancel`, { method: "POST" });
  assert.equal(patreon.status, 409);
  assert.equal(patreon.body.error, "cancel_on_patreon");
  const old = await get("/subscriptions/I-OLDPAYPAL01/cancel", { method: "POST" });
  assert.equal(old.status, 410);
  assert.equal(old.body.error, "payments_closed");
  assert.deepEqual(writes, []);
});
