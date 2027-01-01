"use strict";

// Pure validation logic for server/routes/donations.js, split out so it can
// be unit-tested without a live database or Square credentials - same
// pattern as server/lib/priceRules.js, wear.js, rankTier.js (see test/*.test.js).

// Lowest real SteamID64 (SteamID 0:1:0 - Y=1, account number 0 built on the
// public universe) - matches server/lib/steamOpenId.js's own \d{17} shape
// check for the OpenID claimed_id, plus the explicit "17 digit numeric
// string in the Steam64 range" requirement this validates. One higher than
// the bare base offset (0:0:0, ...728) itself, which isn't a real assignable
// account - the constant here was off by one and let that reserved ID pass.
const STEAM64_MIN = 76561197960265729n;

function isValidSteamId64(value) {
  if (typeof value !== "string" || !/^\d{17}$/.test(value)) return false;
  try {
    return BigInt(value) >= STEAM64_MIN;
  } catch {
    return false;
  }
}

// Rounds to 2dp and range-checks against the configured min/max (server/lib/
// donationsConfig.js) - returns null for anything invalid or out of range,
// never clamps a bad value into range silently.
function parseAmount(raw, cfg) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const rounded = Math.round(n * 100) / 100;
  if (rounded < cfg.minAmount || rounded > cfg.maxAmount) return null;
  return rounded;
}

// The role the player picked, looked up by id in the configured tiers
// (server/lib/donationsConfig.js). Anything else, including a missing or
// made-up id, gives null so the route refuses before any card is touched.
function findTier(rawId, cfg) {
  if (typeof rawId !== "string") return null;
  const id = rawId.trim().toLowerCase();
  const tiers = cfg && Array.isArray(cfg.tiers) ? cfg.tiers : [];
  return tiers.find((t) => t.id === id) || null;
}

// "monthly" or "lifetime" only.
function parsePlan(raw) {
  return raw === "monthly" || raw === "lifetime" ? raw : null;
}

// What the server charges for a role on a plan. Always comes from config,
// never from the request.
function tierPrice(tier, plan) {
  if (!tier) return null;
  if (plan === "monthly") return tier.monthlyPrice;
  if (plan === "lifetime") return tier.lifetimePrice;
  return null;
}

// Works out which role a stored payment or subscription was for, from its
// amount. Used to label rows that were saved before the role was tracked
// anywhere else. Null when the amount matches no current price.
function tierForAmount(amount, plan, cfg) {
  const n = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(n)) return null;
  const tiers = cfg && Array.isArray(cfg.tiers) ? cfg.tiers : [];
  return tiers.find((t) => tierPrice(t, plan) === n) || null;
}

module.exports = { isValidSteamId64, parseAmount, findTier, parsePlan, tierPrice, tierForAmount, STEAM64_MIN };
