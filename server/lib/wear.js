// Float number to wear name.

"use strict";

const BANDS = [
  { max: 0.07, name: "Factory New", abbr: "FN" },
  { max: 0.15, name: "Minimal Wear", abbr: "MW" },
  { max: 0.38, name: "Field-Tested", abbr: "FT" },
  { max: 0.45, name: "Well-Worn", abbr: "WW" },
  { max: Infinity, name: "Battle-Scarred", abbr: "BS" }
];

function wearForFloat(floatValue) {
  if (typeof floatValue !== "number" || Number.isNaN(floatValue)) return null;
  return BANDS.find((b) => floatValue < b.max) || BANDS[BANDS.length - 1];
}

// BANDS itself is also exported (read-only use only, please) - CSGO
// Exchange's Condition filter (server/lib/exchangeDb.js) needs the same
// wear-band boundaries wearForFloat() uses internally to turn a picked
// exterior (Factory New, etc.) back into a float range, and duplicating
// the five cutoffs there would risk the two drifting apart.
module.exports = { wearForFloat, BANDS };
