// Rating number to rank name.

"use strict";

const TIERS = ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3", "D1", "D2", "D3", "E1", "E2", "E3"];

function rankTierForRating(rating) {
  if (rating >= 3000) return "Star";
  // 15 tiers (TIERS.length) evenly split the 0-2999 range below Star into
  // 200-point bands, highest tier first - rating 2999 lands in band 0
  // (A1), rating 0 (or negative) lands in the last band (E3). Clamping
  // `rating` into [0, 2999] first means this never needs a separate
  // Math.min against the band count - the highest a clamped rating can
  // produce is already band 0.
  const clamped = Math.min(Math.max(rating, 0), 2999);
  const band = Math.floor((2999 - clamped) / 200);
  return TIERS[band];
}

module.exports = { rankTierForRating };
