// Amounts and Steam IDs.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isValidSteamId64, parseAmount, STEAM64_MIN } = require("../server/lib/donationValidation");

test("isValidSteamId64 accepts a real-shaped SteamID64", () => {
  assert.equal(isValidSteamId64("76561198000000000"), true);
  assert.equal(isValidSteamId64(STEAM64_MIN.toString()), true);
});

test("isValidSteamId64 rejects anything not exactly 17 digits", () => {
  assert.equal(isValidSteamId64("7656119800000000"), false); // 16 digits
  assert.equal(isValidSteamId64("765611980000000000"), false); // 18 digits
  assert.equal(isValidSteamId64(""), false);
});

test("isValidSteamId64 rejects non-numeric or malformed input, including injection attempts", () => {
  assert.equal(isValidSteamId64("7656119800000000a"), false);
  assert.equal(isValidSteamId64("1' OR '1'='1"), false);
  assert.equal(isValidSteamId64(null), false);
  assert.equal(isValidSteamId64(undefined), false);
  assert.equal(isValidSteamId64(76561198000000000), false); // a number, not a string
  assert.equal(isValidSteamId64(["76561198000000000"]), false);
});

test("isValidSteamId64 rejects a 17-digit value below the real Steam64 range", () => {
  // Same digit count as a real SteamID64, but numerically below the fixed
  // base offset (76561197960265728) every real one is built on top of.
  assert.equal(isValidSteamId64("10000000000000000"), false);
});

const CFG = { minAmount: 3, maxAmount: 500 };

test("parseAmount accepts a value inside the configured range", () => {
  assert.equal(parseAmount(10, CFG), 10);
  assert.equal(parseAmount("25.50", CFG), 25.5);
  assert.equal(parseAmount(CFG.minAmount, CFG), CFG.minAmount);
  assert.equal(parseAmount(CFG.maxAmount, CFG), CFG.maxAmount);
});

test("parseAmount rounds to 2 decimal places", () => {
  // Deliberately avoids a .005-style exact midpoint here - 10.005 isn't
  // representable exactly in floating point (it's actually stored a hair
  // above the true midpoint), so Math.round(10.005 * 100) rounds UP to 1001
  // (10.01), not down to 1000 (10) - that's correct rounding behavior given
  // what the float actually holds, not a bug in parseAmount. Using values
  // safely on one side or the other of any midpoint keeps this test
  // asserting real 2dp-rounding behavior instead of a coin flip on how one
  // specific decimal happens to round to binary.
  assert.equal(parseAmount(10.004, CFG), 10);
  assert.equal(parseAmount(10.006, CFG), 10.01);
  assert.equal(parseAmount(10.999, CFG), 11);
});

test("parseAmount rejects amounts outside the configured range", () => {
  assert.equal(parseAmount(2.99, CFG), null);
  assert.equal(parseAmount(500.01, CFG), null);
  assert.equal(parseAmount(0, CFG), null);
  assert.equal(parseAmount(-10, CFG), null);
});

test("parseAmount rejects non-numeric or non-finite input", () => {
  assert.equal(parseAmount("not a number", CFG), null);
  assert.equal(parseAmount(NaN, CFG), null);
  assert.equal(parseAmount(Infinity, CFG), null);
  assert.equal(parseAmount(undefined, CFG), null);
  assert.equal(parseAmount(null, CFG), null);
});

// ---- Donator / Supporter roles ----

const { findTier, parsePlan, tierPrice, tierForAmount } = require("../server/lib/donationValidation");
const donationsConfig = require("../server/lib/donationsConfig");

const TIER_CFG = {
  tiers: [
    { id: "donator", name: "Donator", monthlyPrice: 4, lifetimePrice: 50 },
    { id: "supporter", name: "Supporter", monthlyPrice: 8, lifetimePrice: 80 }
  ]
};

test("findTier returns the configured role for a known id, ignoring case and spaces", () => {
  assert.equal(findTier("supporter", TIER_CFG).name, "Supporter");
  assert.equal(findTier(" Donator ", TIER_CFG).name, "Donator");
});

test("findTier refuses anything that isn't a configured role", () => {
  for (const bad of [undefined, null, "", "admin", 4, { id: "donator" }, "__proto__"]) {
    assert.equal(findTier(bad, TIER_CFG), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test("parsePlan only accepts monthly or lifetime", () => {
  assert.equal(parsePlan("monthly"), "monthly");
  assert.equal(parsePlan("lifetime"), "lifetime");
  assert.equal(parsePlan("once"), null);
  assert.equal(parsePlan(undefined), null);
});

test("tierPrice gives the configured price for each plan", () => {
  const supporter = findTier("supporter", TIER_CFG);
  assert.equal(tierPrice(supporter, "monthly"), 8);
  assert.equal(tierPrice(supporter, "lifetime"), 80);
  assert.equal(tierPrice(supporter, "yearly"), null);
  assert.equal(tierPrice(null, "monthly"), null);
});

test("tierForAmount labels a stored amount with its role, or null when no price matches", () => {
  assert.equal(tierForAmount(4, "monthly", TIER_CFG).id, "donator");
  assert.equal(tierForAmount("8.00", "monthly", TIER_CFG).id, "supporter");
  assert.equal(tierForAmount(80, "lifetime", TIER_CFG).id, "supporter");
  assert.equal(tierForAmount(5, "monthly", TIER_CFG), null);
});

test("the shipped config has Donator at £4/£50 and Supporter at £8/£80", () => {
  const cfg = donationsConfig.getConfig();
  assert.deepEqual(
    cfg.tiers.map((t) => [t.id, t.monthlyPrice, t.lifetimePrice]),
    [
      ["donator", 4, 50],
      ["supporter", 8, 80]
    ]
  );
});
