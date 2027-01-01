"use strict";

// The supporter role rules (server/lib/supporterRoles.js): who holds which
// role, what a lifetime role or upgrade costs, chargebacks, and the daily
// drop limit arithmetic.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ukDate,
  computeRoleState,
  computeRoleHolders,
  quoteLifetime,
  checkMonthly,
  allowedDrops
} = require("../server/lib/supporterRoles");

const CFG = {
  tiers: [
    { id: "donator", name: "Donator", monthlyPrice: 4, lifetimePrice: 50 },
    { id: "supporter", name: "Supporter", monthlyPrice: 8, lifetimePrice: 80 }
  ]
};

const paid = (role, plan) => ({ role, plan, status: "paid" });

test("ukDate uses UK time, not UTC (summer and winter)", () => {
  assert.equal(ukDate(new Date("2026-09-23T22:59:00Z")), "2026-09-23");
  assert.equal(ukDate(new Date("2026-09-23T23:00:00Z")), "2026-09-24", "midnight BST is 23:00 UTC");
  assert.equal(ukDate(new Date("2026-01-15T23:59:00Z")), "2026-01-15", "GMT in winter");
  assert.equal(ukDate(new Date("2026-01-16T00:00:00Z")), "2026-01-16");
});

test("no payments means no role", () => {
  assert.deepEqual(computeRoleState({}, CFG), { chargeback: false, lifetimeRole: null, monthlyRole: null, role: null });
});

test("a paid lifetime payment gives that role for good", () => {
  const s = computeRoleState({ payments: [paid("donator", "lifetime")] }, CFG);
  assert.equal(s.lifetimeRole, "donator");
  assert.equal(s.role, "donator");
});

test("an upgrade on top of lifetime Donator makes a lifetime Supporter", () => {
  const s = computeRoleState({ payments: [paid("donator", "lifetime"), paid("supporter", "upgrade")] }, CFG);
  assert.equal(s.lifetimeRole, "supporter");
  assert.equal(s.role, "supporter");
});

test("an upgrade on its own (the lifetime payment underneath was refunded) gives nothing", () => {
  const s = computeRoleState(
    { payments: [{ role: "donator", plan: "lifetime", status: "refunded" }, paid("supporter", "upgrade")] },
    CFG
  );
  assert.equal(s.role, null);
});

test("an active monthly subscription gives its role; a cancelled one doesn't", () => {
  assert.equal(computeRoleState({ subscriptions: [{ role: "supporter", status: "active" }] }, CFG).role, "supporter");
  assert.equal(computeRoleState({ subscriptions: [{ role: "supporter", status: "canceled" }] }, CFG).role, null);
  assert.equal(computeRoleState({ subscriptions: [{ role: "supporter", status: "deactivated" }] }, CFG).role, null);
});

test("the highest role wins across lifetime and monthly", () => {
  const s = computeRoleState({ payments: [paid("donator", "lifetime")], subscriptions: [{ role: "supporter", status: "active" }] }, CFG);
  assert.equal(s.lifetimeRole, "donator");
  assert.equal(s.monthlyRole, "supporter");
  assert.equal(s.role, "supporter");
});

test("a chargeback on any payment removes both roles", () => {
  const s = computeRoleState(
    {
      payments: [paid("donator", "lifetime"), paid("supporter", "upgrade"), { role: null, plan: "monthly", status: "disputed" }],
      subscriptions: [{ role: "supporter", status: "active" }]
    },
    CFG
  );
  assert.deepEqual(s, { chargeback: true, lifetimeRole: null, monthlyRole: null, role: null });
});

test("computeRoleHolders groups many players and leaves out anyone without a role", () => {
  const holders = computeRoleHolders(
    {
      payments: [
        { steamId: "76561198000000002", role: "donator", plan: "lifetime", status: "paid" },
        { steamId: "76561198000000002", role: "supporter", plan: "upgrade", status: "paid" },
        { steamId: "76561198000000003", role: "donator", plan: "lifetime", status: "paid" },
        { steamId: "76561198000000003", role: null, plan: null, status: "disputed" },
        { steamId: "76561198000000004", role: "donator", plan: "lifetime", status: "paid" }
      ],
      subscriptions: [{ steamId: "76561198000000005", role: "donator", status: "active" }]
    },
    CFG
  );
  assert.deepEqual(holders, [
    { steamId: "76561198000000002", role: "supporter", lifetime: true },
    { steamId: "76561198000000004", role: "donator", lifetime: true },
    { steamId: "76561198000000005", role: "donator", lifetime: false }
  ]);
});

test("quoteLifetime: full price with nothing owned", () => {
  assert.deepEqual(quoteLifetime(computeRoleState({}, CFG), "supporter", CFG), {
    ok: true,
    amount: 80,
    plan: "lifetime",
    fromRole: null
  });
});

test("quoteLifetime: a lifetime Donator pays the £30 difference for Supporter", () => {
  const state = computeRoleState({ payments: [paid("donator", "lifetime")] }, CFG);
  assert.deepEqual(quoteLifetime(state, "supporter", CFG), { ok: true, amount: 30, plan: "upgrade", fromRole: "donator" });
});

test("quoteLifetime: a monthly role doesn't count towards the upgrade price", () => {
  const state = computeRoleState({ subscriptions: [{ role: "donator", status: "active" }] }, CFG);
  assert.equal(quoteLifetime(state, "supporter", CFG).amount, 80);
});

test("quoteLifetime: refuses what they already have for life, a chargeback, and unknown roles", () => {
  const donator = computeRoleState({ payments: [paid("donator", "lifetime")] }, CFG);
  assert.equal(quoteLifetime(donator, "donator", CFG).error, "already_owned");
  const supporter = computeRoleState({ payments: [paid("supporter", "lifetime")] }, CFG);
  assert.equal(quoteLifetime(supporter, "donator", CFG).error, "already_owned");
  assert.equal(quoteLifetime({ chargeback: true }, "donator", CFG).error, "chargeback");
  assert.equal(quoteLifetime({}, "gold", CFG).error, "invalid_tier");
});

test("checkMonthly: no monthly role that is already owned for life, none during a chargeback", () => {
  const donator = computeRoleState({ payments: [paid("donator", "lifetime")] }, CFG);
  assert.equal(checkMonthly(donator, "donator", CFG).error, "already_owned");
  assert.equal(checkMonthly(donator, "supporter", CFG).ok, true, "a lifetime Donator can still go monthly Supporter");
  assert.equal(checkMonthly({ chargeback: true }, "supporter", CFG).error, "chargeback");
});

test("allowedDrops: gives what's left of the daily limit, never more than asked, never negative", () => {
  assert.equal(allowedDrops(4, 0, 20), 4);
  assert.equal(allowedDrops(4, 16, 20), 4, "the fifth winning Supporter match pays in full");
  assert.equal(allowedDrops(4, 18, 20), 2, "a match that crosses the limit pays partly");
  assert.equal(allowedDrops(4, 20, 20), 0);
  assert.equal(allowedDrops(4, 25, 20), 0);
  assert.equal(allowedDrops(-3, 0, 20), 0);
});
