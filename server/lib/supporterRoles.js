"use strict";

// The rules for who holds which supporter role, and what a lifetime role
// costs them. Pure functions only - no database, no Square - so every rule
// here is unit-tested directly (test/supporterRoles.test.js) and shared by:
//   - the website's payment routes (server/routes/donations.js), to price a
//     lifetime role or an upgrade and to refuse buying what someone already has
//   - the internal DB API (server/db-api/index.js), which the Discord bot asks
//     who should wear which role, and the game servers ask for a player's
//     role and how many drops they have used today.
//
// The rules, in plain English:
//   1. A paid lifetime payment gives that role for good.
//   2. An upgrade payment (a lifetime Donator paying the difference to become
//      a lifetime Supporter) gives the higher role - but only while the
//      original lifetime payment still stands.
//   3. An active monthly subscription gives its role. A cancelled one keeps
//      working until Square marks it cancelled at the end of the paid month.
//   4. The highest role wins: a Supporter is never also shown as a Donator.
//   5. A charged-back payment (any payment at all) removes BOTH roles, and
//      no new role can be bought until it is sorted out. This is stated on
//      the Support page and in the terms.

const UK_TIME_ZONE = "Europe/London";

// Today's date in the UK as "YYYY-MM-DD" - the daily drop limit resets at UK
// midnight, not at the server clock's midnight (the game servers run on
// Berlin time).
function ukDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: UK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function tiersOf(cfg) {
  return cfg && Array.isArray(cfg.tiers) ? cfg.tiers : [];
}

// Position in the configured tier list: 0 = Donator, 1 = Supporter. -1 for
// anything unknown (including null).
function tierRank(cfg, id) {
  return tiersOf(cfg).findIndex((t) => t.id === id);
}

function tierAt(cfg, rank) {
  return rank >= 0 ? tiersOf(cfg)[rank] || null : null;
}

const RUNNING_SUBSCRIPTION = new Set(["active"]);

// One player's rows -> what they hold right now.
//   payments:      [{ role, plan, status }]           rows from `donators`
//   subscriptions: [{ role, status }]                 rows from `donation_subscriptions`
// Returns { chargeback, lifetimeRole, monthlyRole, role } where each role is
// a tier id or null.
function computeRoleState({ payments = [], subscriptions = [] } = {}, cfg) {
  const chargeback = payments.some((p) => p && p.status === "disputed");
  if (chargeback) {
    return { chargeback: true, lifetimeRole: null, monthlyRole: null, role: null };
  }

  let baseRank = -1;
  let upgradeRank = -1;
  for (const p of payments) {
    if (!p || p.status !== "paid") continue;
    const rank = tierRank(cfg, p.role);
    if (rank < 0) continue;
    if (p.plan === "lifetime") baseRank = Math.max(baseRank, rank);
    else if (p.plan === "upgrade") upgradeRank = Math.max(upgradeRank, rank);
  }
  // Rule 2: an upgrade stands on the lifetime payment underneath it.
  const lifetimeRank = baseRank >= 0 ? Math.max(baseRank, upgradeRank) : -1;

  let monthlyRank = -1;
  for (const s of subscriptions) {
    if (!s || !RUNNING_SUBSCRIPTION.has(s.status)) continue;
    monthlyRank = Math.max(monthlyRank, tierRank(cfg, s.role));
  }

  const lifetime = tierAt(cfg, lifetimeRank);
  const monthly = tierAt(cfg, monthlyRank);
  const top = tierAt(cfg, Math.max(lifetimeRank, monthlyRank));
  return {
    chargeback: false,
    lifetimeRole: lifetime ? lifetime.id : null,
    monthlyRole: monthly ? monthly.id : null,
    role: top ? top.id : null
  };
}

// Rows for many players at once (what the Discord bot's sync reads) -> one
// entry per player who holds a role right now.
function computeRoleHolders({ payments = [], subscriptions = [] } = {}, cfg) {
  const byPlayer = new Map();
  const bucket = (steamId) => {
    if (!byPlayer.has(steamId)) byPlayer.set(steamId, { payments: [], subscriptions: [] });
    return byPlayer.get(steamId);
  };
  for (const p of payments) if (p && p.steamId) bucket(String(p.steamId)).payments.push(p);
  for (const s of subscriptions) if (s && s.steamId) bucket(String(s.steamId)).subscriptions.push(s);

  const holders = [];
  for (const [steamId, rows] of byPlayer) {
    const state = computeRoleState(rows, cfg);
    if (state.role) {
      holders.push({ steamId, role: state.role, lifetime: state.lifetimeRole === state.role });
    }
  }
  holders.sort((a, b) => (a.steamId < b.steamId ? -1 : a.steamId > b.steamId ? 1 : 0));
  return holders;
}

function roundPounds(n) {
  return Math.round(n * 100) / 100;
}

// What a lifetime role costs this player right now.
//   -> { ok: true, amount, plan: "lifetime" | "upgrade", fromRole }
//   -> { ok: false, error: "chargeback" | "already_owned" | "invalid_tier" }
function quoteLifetime(state, tierId, cfg) {
  const targetRank = tierRank(cfg, tierId);
  if (targetRank < 0) return { ok: false, error: "invalid_tier" };
  if (state && state.chargeback) return { ok: false, error: "chargeback" };
  const target = tierAt(cfg, targetRank);
  const ownedRank = tierRank(cfg, state ? state.lifetimeRole : null);
  if (ownedRank >= targetRank) return { ok: false, error: "already_owned" };
  if (ownedRank >= 0) {
    const owned = tierAt(cfg, ownedRank);
    const difference = roundPounds(target.lifetimePrice - owned.lifetimePrice);
    if (difference > 0) {
      return { ok: true, amount: difference, plan: "upgrade", fromRole: owned.id };
    }
  }
  return { ok: true, amount: target.lifetimePrice, plan: "lifetime", fromRole: null };
}

// Whether this player may start a monthly role. Running-subscription checks
// (one monthly role at a time) happen in the route, which has the full rows.
//   -> { ok: true } | { ok: false, error: "chargeback" | "already_owned" | "invalid_tier" }
function checkMonthly(state, tierId, cfg) {
  const targetRank = tierRank(cfg, tierId);
  if (targetRank < 0) return { ok: false, error: "invalid_tier" };
  if (state && state.chargeback) return { ok: false, error: "chargeback" };
  if (tierRank(cfg, state ? state.lifetimeRole : null) >= targetRank) return { ok: false, error: "already_owned" };
  return { ok: true };
}

// The daily drop limit: how many of `requested` drops a player may still
// have today. Never negative, never more than asked for.
function allowedDrops(requested, usedToday, limit) {
  const want = Math.max(0, Math.floor(Number(requested) || 0));
  const left = Math.max(0, Math.floor(Number(limit) || 0) - Math.max(0, Math.floor(Number(usedToday) || 0)));
  return Math.min(want, left);
}

module.exports = {
  UK_TIME_ZONE,
  ukDate,
  tierRank,
  computeRoleState,
  computeRoleHolders,
  quoteLifetime,
  checkMonthly,
  allowedDrops
};
