"use strict";

// Single source of truth for the item-classification facts that
// server/lib/skinsDb.js and server/lib/exchangeDb.js both need to tell real
// weapon skins apart from the shared game DB's item_type=0 mislabels
// (vanilla weapons, Autograph Capsules, sticker-sheet rows, etc). Both files
// used to carry their own copy of GLOVE_WEAPON_NAMES/glovesWhereFragment/
// gloveParams - byte-identical, but with no code link between them, so a
// future CS2 glove release could get added to one file's list and silently
// never make it into the other's, splitting Skins Database and Exchange's
// Item Type filters. Pulling the shared facts out here means there's exactly
// one list to update.
//
// The two files' surrounding query-building logic (which item_types each
// one scopes to, which containers each one exempts) stays independent by
// design - see exchangeDb.js's and skinsDb.js's own header comments for why
// - only the parts that were already identical move here.

// The exact set of weapon names (the part of display_name before " | ")
// that are gloves rather than knives - both share item_type=0 and
// collection_name='Knives & Gloves' in the shared game DB, so this is the
// only thing that actually tells them apart. Verified against every such
// row this server currently owns (grep of item_definitions' INSERT block),
// not guessed from Valve's public schema, since a private server's exact
// owned set is what the Item Type filter needs to split correctly.
const GLOVE_WEAPON_NAMES = [
  "Bloodhound Gloves",
  "Broken Fang Gloves",
  "Driver Gloves",
  "Hand Wraps",
  "Hydra Gloves",
  "Moto Gloves",
  "Specialist Gloves",
  "Sport Gloves"
];

const KNIVES_GLOVES_COLLECTION = "Knives & Gloves";

function glovesWhereFragment() {
  return `(${GLOVE_WEAPON_NAMES.map(() => "id.display_name LIKE ?").join(" OR ")})`;
}
function gloveParams() {
  return GLOVE_WEAPON_NAMES.map((name) => `${name} | %`);
}

// display_name prefixes of the item_type=0 mislabels that are containers,
// not skins, despite sharing item_type=0 with real skins in the shared game
// DB - see skinsDb.js's listItems() header for the full reasoning behind
// each one.
//
// STICKER_DISPLAY_PREFIX is also the one reliable test for telling a REAL
// sticker (item_type=1, or a mislabeled item_type=0 row) apart from a
// container that merely shares its numeric def_index by coincidence -
// server/lib/itemCatalog.js's resolveSticker() looks a def_index up in
// Valve's sticker_kits id space, which is NOT globally unique: a def_index
// also gets reused, independently, by the crates/agents/graffiti/music_kits/
// collectibles/tools id spaces (verified: 1231 such collisions between
// server/data/other-item-images.json and sticker-catalog.json, 251 of them
// landing on a real owned Autograph Capsule/Souvenir Package, 108 on a real
// owned mislabeled sticker capsule - see routes/exchange.js's
// isMislabeledCaseContainer/isMislabeledStickerCapsule and routes/
// inventory.js's identical checks, both gated on this prefix, never on
// whether resolveSticker(def_index) happens to return something).
const STICKER_DISPLAY_PREFIX = "Sticker | ";
const AUTOGRAPH_CAPSULE_DISPLAY_PREFIX = "Autograph Capsule | ";
const STICKER_NAME_PREFIX = `${STICKER_DISPLAY_PREFIX}%`;
const AUTOGRAPH_CAPSULE_NAME_PREFIX = `${AUTOGRAPH_CAPSULE_DISPLAY_PREFIX}%`;

module.exports = {
  GLOVE_WEAPON_NAMES,
  KNIVES_GLOVES_COLLECTION,
  glovesWhereFragment,
  gloveParams,
  STICKER_NAME_PREFIX,
  AUTOGRAPH_CAPSULE_NAME_PREFIX,
  STICKER_DISPLAY_PREFIX,
  AUTOGRAPH_CAPSULE_DISPLAY_PREFIX
};
