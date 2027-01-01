"use strict";

// A handful of item_definitions.display_name rows in the shared game DB are
// stored double-UTF-8-encoded (e.g. "AUG | Flame JÃ¶rmungandr" instead of
// "AUG | Flame Jörmungandr") - some earlier write path took an already-
// UTF-8 string, treated its bytes as Latin-1, and re-encoded that as UTF-8
// again. It reads back valid UTF-8 (MySQL/mysql2 never sees an encoding
// error), so nothing before this ever objects - it just quietly breaks
// every name-based lookup (skin image, price sheet) for that item AND
// prints garbled text everywhere the name is shown, since nothing else in
// this game's data (or scripts/sync-item-data.js's ByMykel source) spells
// the name that way.
//
// Repaired here, at read time, rather than in the DB: the DB is shared
// with the app and other tooling, and this way every consumer (image
// lookup, price lookup, the API response, the Skins Database, admin views)
// gets the same corrected name for free just by going through skinsDb.js /
// inventoryDb.js's row mapping.
function repairMojibakeName(name) {
  if (!name) return name;
  // A genuine double-UTF-8-encoding can only ever mis-decode into
  // codepoints U+0080..U+00FF (every UTF-8 continuation/lead byte, misread
  // as Latin-1, lands in that range). A string with any character above
  // U+00FF (™, ♥, real CJK that was never mangled, ...) is already correct
  // - Buffer's latin1 encoder would silently truncate those to garbage
  // instead of throwing, so they must never reach it.
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) > 0xff) return name;
  }
  let repaired;
  try {
    repaired = Buffer.from(name, "latin1").toString("utf8");
  } catch (e) {
    return name;
  }
  // No actual change, or the byte reinterpretation wasn't valid UTF-8
  // (U+FFFD replacement character) - not a mojibake case, leave it alone
  // rather than risk corrupting a string that just happens to be all
  // Latin-1-range characters already (accented-but-correct names).
  if (repaired === name || repaired.includes("�")) return name;
  return repaired;
}

module.exports = { repairMojibakeName };
