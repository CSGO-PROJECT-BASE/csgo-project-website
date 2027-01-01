// NOT USED: an older price list reader. Only itemPricing.js loads it, and
// nothing loads that.

"use strict";

const fs = require("fs");
const path = require("path");
const { resolveDopplerPhase } = require("./itemCatalog");
const {
  wearMultiplierForFloat,
  paintSeedForPricing,
  STATTRAK_GUN_FALLBACK,
  STATTRAK_KNIFE_FALLBACK
} = require("./priceRules");

function loadJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", name), "utf8"));
  } catch (e) {
    console.warn(`priceSheet: could not load ${name} (${e.message}) - falling back to empty.`);
    return fallback;
  }
}

const sheet = loadJson("price-sheet.json", {});
// Pattern (paint-seed) price overrides - ported from the app's own
// assets/pattern_prices.tsv (see scripts/build-pattern-prices.js). Some
// finishes (Case Hardened "blue gems", 100% Fade, Marble Fade "Fire & Ice",
// Crimson Web, Slaughter, Kami) are worth far more - or less - at a specific
// pattern than the generic per-wear price; the app checks this table FIRST
// for those finishes (InventoryPricing::local_cents() tries pattern_cents()
// before sheet_cents()), falling back to the normal sheet price when the
// item's seed has no row here.
const patternPrices = loadJson("pattern-prices.json", {});

function isGlove(name) {
  return name.includes("Gloves") || name.startsWith("Hand Wraps");
}
function isDoppler(name) {
  return name.includes("Doppler");
}

// The two CS2 cases first stored under their terminal names (20 Dec 2026):
// items saved with the old name keep the new case's price.
const RENAMED = { "Sealed Genesis Terminal": "Genesis Case", "Sealed Dead Hand Terminal": "Dead Hand Case" };

// The name of an item in the price list.
function priceKeyFor({ displayName, rarity, wear, defIndex, paintKit }) {
  if (Object.prototype.hasOwnProperty.call(RENAMED, displayName)) return RENAMED[displayName];
  if (isGlove(displayName) && paintKit > 0 && wear) {
    return `GLOVE|${paintKit}|${wear}`;
  }
  if (isDoppler(displayName)) {
    // The DB's own def_index/paint_kit columns are 0 for ~150 of our 154
    // owned Doppler-family items (the phase isn't resolved at insert time),
    // so defIndex > 0 && paintKit > 0 below almost never actually holds for
    // real rows - every Doppler-phase item was silently falling through to
    // the plain name+wear key instead (which the sheet doesn't have; it
    // only has the phase-less base name and the DOPPLER|def|paint keys),
    // meaning practically no Doppler knife/glove ever showed a price. The
    // phase catalog resolves the real pair from the item's own name first,
    // same as the app's doppler_def_paint() does.
    const phase = resolveDopplerPhase(displayName);
    const realDefIndex = phase ? phase.defIndex : defIndex;
    const realPaintKit = phase ? phase.paintKit : paintKit;
    if (realDefIndex > 0 && realPaintKit > 0) {
      return `DOPPLER|${realDefIndex}|${realPaintKit}`;
    }
  }
  if (!wear) {
    // Cases, sticker/autograph capsules, souvenir packages, music kits,
    // agents, etc. have no exterior/float value at all, so the price sheet
    // keys them by the bare display name ("Chroma Case") instead of the
    // "Name (Wear)" format used for actual weapon skins. This used to just
    // return null here, silently pricing out every non-skin item in the
    // game even when the sheet had the price sitting right there under the
    // bare name - verified against the live DB, that was ~42% of all
    // owned items showing no price.
    return displayName || null;
  }
  const star = rarity === "gold" ? "\u2605 " : "";
  // A knife with no finish (a "vanilla" knife) has one price for every wear,
  // under its bare name, as in the launcher's sheet (20 Dec 2026).
  if (star && displayName && !displayName.includes(" | ")) return `${star}${displayName}`;
  return `${star}${displayName} (${wear})`;
}

function priceForItem(item) {
  const key = priceKeyFor(item);
  // `|| null` here would also catch a genuine 0 price (an item the sheet
  // knows about and prices at nothing) and report it as "no price data" -
  // check for the key's presence instead so a real 0 survives.
  if (!key || !Object.prototype.hasOwnProperty.call(sheet, key)) return null;
  return sheet[key];
}

// --- StatTrak at market prices (20 Dec 2026) -----------------------------
// Mirrors InventoryPricing::stattrak_priced / stattrak_sheet_key /
// stattrak_cents / sheet_cents in the launcher's inventory_pricing.cpp.
const STATTRAK = "StatTrak\u2122 ";
const STAR = "\u2605 ";

// Priced as a StatTrak: it counts kills, it is a weapon skin or a knife (has a
// wear), and it is not a souvenir or gloves.
function statTrakPriced(item) {
  return Boolean(item.statTrak) && !item.souvenir && Boolean(item.wear) && !isGlove(item.displayName || "");
}

// Its own sheet row: the market name with StatTrak(TM) in it. None for a
// Doppler phase, which the market does not price apart.
function statTrakKeyFor(item) {
  if (!statTrakPriced(item) || isDoppler(item.displayName || "")) return null;
  const key = priceKeyFor(item);
  if (!key) return null;
  return key.startsWith(STAR) ? STAR + STATTRAK + key.slice(STAR.length) : STATTRAK + key;
}

function sheetCentsForKey(key) {
  const cents = key && Object.prototype.hasOwnProperty.call(sheet, key) ? sheet[key] : 0;
  return cents > 0 ? cents : 0;
}

// A StatTrak's price from the normal price of the same skin: its own row (never
// below normal), else normal times 1.50 for a gun or 1.35 for a knife. 0 when
// neither is known.
function statTrakCents(item, normalCents) {
  const row = sheetCentsForKey(statTrakKeyFor(item));
  if (row > 0) return Math.max(row, normalCents);
  if (!(normalCents > 0)) return 0;
  const knife = item.rarity === "gold" || String(item.displayName || "").startsWith(STAR);
  return Math.round(normalCents * (knife ? STATTRAK_KNIFE_FALLBACK : STATTRAK_GUN_FALLBACK));
}

// The sheet price, StatTrak included. 0 when the sheet has none.
function sheetCentsForItem(item) {
  const normalCents = sheetCentsForKey(priceKeyFor(item));
  return statTrakPriced(item) ? statTrakCents(item, normalCents) : normalCents;
}

function priceForSticker(stickerName) {
  if (!stickerName || !Object.prototype.hasOwnProperty.call(sheet, stickerName)) return null;
  return sheet[stickerName];
}

// Base market hash name used to key a pattern (paint-seed) price override:
// the ordinary sheet key with the trailing " (Wear)" bucket removed, since a
// pattern premium is quoted per pattern rather than per wear. Mirrors
// InventoryPricing::pattern_base_name() - a key that doesn't end in ")"
// (the GLOVE|/DOPPLER| special keys) is left unchanged, same as the app.
function patternBaseName(sheetKey) {
  if (sheetKey && sheetKey.endsWith(")")) {
    const paren = sheetKey.lastIndexOf(" (");
    if (paren !== -1) return sheetKey.slice(0, paren);
  }
  return sheetKey;
}

// Pattern-premium price for this exact seed, already scaled by the item's
// wear, or null. Mirrors InventoryPricing::pattern_cents(). `item` needs
// `paintSeed`, `itemId` and `float` (raw float value) in addition to the
// fields priceForItem() already reads.
//
// 20 Dec 2026, like the launcher: the pattern rows are quoted for the normal
// skin, so a StatTrak one gets the same StatTrak premium as its plain sheet
// price; and a pattern row below the item's own sheet price is not used.
function patternCentsForItem(item) {
  const seed = paintSeedForPricing(item.displayName, item.paintSeed || 0, item.itemId);
  if (!seed) return null;
  const key = priceKeyFor(item);
  if (!key) return null;
  const patternCents = patternPrices[`${patternBaseName(key)}|${seed}`];
  if (!patternCents) return null;
  let rowCents = Math.round(patternCents * wearMultiplierForFloat(item.float));
  const normalCents = sheetCentsForItem(item);
  if (statTrakPriced(item)) {
    const plainCents = sheetCentsForKey(key);
    rowCents =
      plainCents > 0 && normalCents > 0
        ? Math.round((rowCents * normalCents) / plainCents)
        : statTrakCents(item, rowCents);
  }
  if (!(rowCents > 0)) return null;
  return normalCents <= 0 || rowCents >= normalCents ? rowCents : null;
}

// The price InventoryPricing::local_cents() would give: pattern premium
// first (a seed the sheet prices separately is worth more than the base
// skin, and checking the base first would hide that), otherwise the
// per-wear/bare-name sheet price, the StatTrak price for a StatTrak. `item`
// may carry statTrak and souvenir (20 Dec 2026).
function localCentsForItem(item) {
  const pattern = patternCentsForItem(item);
  if (pattern) return pattern;
  // A real 0 in the sheet stays 0, and an item the sheet lacks stays null.
  if (!statTrakPriced(item)) return priceForItem(item);
  const cents = sheetCentsForItem(item);
  return cents > 0 ? cents : priceForItem(item);
}

module.exports = {
  priceForItem,
  priceForSticker,
  patternCentsForItem,
  localCentsForItem,
  statTrakPriced,
  statTrakKeyFor,
  statTrakCents
};
