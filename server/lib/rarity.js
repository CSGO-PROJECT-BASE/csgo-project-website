"use strict";

// The one list of rarity names (19 Dec 2026), in the launcher's own order.
//
// The number in item_definitions.rarity is the launcher's RarityTier
// (launcher/include/csgo_project/models.hpp): 0 Consumer, 1 Industrial,
// 2 Mil-Spec, 3 Restricted, 4 Classified, 5 Covert, 6 Gold (knives and
// gloves), 7 Contraband (the M4A4 | Howl). Four files here each kept their
// own list of seven, with "contraband" sitting in Gold's place. That is why
// knives and gloves were called Contraband, and why the Howl, number 7, fell
// off the end and was called Consumer.
const RARITY_SLUGS = ["consumer", "industrial", "mil-spec", "restricted", "classified", "covert", "gold", "contraband"];
// No prototype, so a made-up name such as "constructor" is unknown too.
const RARITY_INDEX = Object.freeze(
  Object.assign(Object.create(null), Object.fromEntries(RARITY_SLUGS.map((slug, i) => [slug, i])))
);

// The launcher's words for the same eight, as the community host sends them.
const SLUG_FOR_WORD = {
  Consumer: "consumer",
  Industrial: "industrial",
  "Mil-Spec": "mil-spec",
  Restricted: "restricted",
  Classified: "classified",
  Covert: "covert",
  Gold: "gold",
  Contraband: "contraband"
};

// item_definitions.rarity -> its name here.
function rarityFromNumber(number) {
  return RARITY_SLUGS[number] || "consumer";
}

// The launcher's word -> its name here.
function rarityFromWord(word) {
  return Object.prototype.hasOwnProperty.call(SLUG_FOR_WORD, word) ? SLUG_FOR_WORD[word] : "consumer";
}

// For ORDER BY, low to high. Gold is the top tier in the launcher, above
// Contraband, although its number is lower (Contraband was added later).
const RARITY_ORDER_SQL = "(CASE id.rarity WHEN 6 THEN 7 WHEN 7 THEN 6 ELSE id.rarity END)";

module.exports = { RARITY_SLUGS, RARITY_INDEX, RARITY_ORDER_SQL, rarityFromNumber, rarityFromWord };
