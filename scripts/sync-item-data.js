#!/usr/bin/env node
"use strict";

/**
 * Regenerates server/data/{skin-images,sticker-catalog,sticker-images,
 * other-item-images}.json from ByMykel/CSGO-API - the same public dataset
 * the desktop app's own ItemImageResolver (src/item_images.cpp) fetches at
 * runtime for item artwork, and the same one tools/generate_item_catalog.js
 * pulls crates/stickers from when building the app's item_catalog.hpp. This
 * is deliberately the SAME upstream source as the app, not a second one -
 * see the "one consistent system" reasoning in the commit this came from.
 *
 * Run from the website repo root:
 *   node scripts/sync-item-data.js
 *
 * Safe to re-run any time upstream adds new items (a new sticker capsule, a
 * new case, ...) - this is a full regeneration, not an incremental patch.
 *
 * skin-images.json's shape here is unchanged from before this script
 * existed (byKey "<defIndex>_<paintKit>" / byName), so server/lib/
 * itemCatalog.js's resolveSkinImage() needs no changes to benefit from it.
 */

const fs = require("fs");
const path = require("path");
const https = require("https");

const BASE = "https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en";
const OUT_DIR = path.join(__dirname, "..", "server", "data");

// Downloads a JSON file.
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`${url} -> HTTP ${res.statusCode}`));
          return;
        }
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(new Error(`${url} -> invalid JSON: ${e.message}`));
          }
        });
      })
      .on("error", reject);
  });
}

function writeJson(name, data) {
  const filePath = path.join(OUT_DIR, name);
  fs.writeFileSync(filePath, JSON.stringify(data));
  console.log(`  wrote ${name}`);
}

async function buildSkinImages() {
  console.log("Fetching skins.json (weapon skins, knives, gloves)...");
  const skins = await fetchJson(`${BASE}/skins.json`);
  const byKey = {};
  const byName = {};
  for (const s of skins) {
    if (!s.name || !s.image) continue;
    byName[s.name] = s.image;
    const defIndex = s.weapon && Number(s.weapon.weapon_id);
    const paintKit = Number(s.paint_index);
    if (defIndex > 0 && paintKit > 0) {
      byKey[`${defIndex}_${paintKit}`] = s.image;
    }
  }
  console.log(`  ${skins.length} skins -> ${Object.keys(byKey).length} byKey, ${Object.keys(byName).length} byName`);
  writeJson("skin-images.json", { byKey, byName });
}

// Makes the list of stickers.
async function buildStickers() {
  console.log("Fetching stickers.json...");
  const stickers = await fetchJson(`${BASE}/stickers.json`);
  const catalog = {};
  const images = {};
  for (const s of stickers) {
    const defIndex = Number(s.def_index);
    if (!Number.isFinite(defIndex) || !s.name) continue;
    const key = String(defIndex);
    // rarity.id looks like "rarity_rare" / "rarity_default" / "rarity_ancient"
    // - stripped down to the slug the rest of the site's rarity CSS expects
    // (the names in server/lib/rarity.js).
    const rarity = mapStickerRarity(s.rarity && s.rarity.id);
    catalog[key] = { name: s.name, rarity };
    if (s.image) images[key] = s.image;
  }
  console.log(`  ${stickers.length} stickers -> ${Object.keys(catalog).length} catalog entries, ${Object.keys(images).length} images`);
  writeJson("sticker-catalog.json", catalog);
  writeJson("sticker-images.json", images);
}

// The game's grade names (rarity_rare and so on) -> the names in
// server/lib/rarity.js: the same steps the launcher uses when it reads
// items_game.txt (tools/generate_item_catalog.js). Every name here used to be
// one step too high, so a Mil-Spec sticker was called Restricted and a Covert
// one Contraband.
function mapStickerRarity(rarityId) {
  switch (rarityId) {
    case "rarity_default": return "consumer";
    case "rarity_common": return "consumer";
    case "rarity_uncommon": return "industrial";
    case "rarity_rare": return "mil-spec";
    case "rarity_mythical": return "restricted";
    case "rarity_legendary": return "classified";
    case "rarity_ancient": return "covert";
    case "rarity_contraband": return "contraband";
    default: return "consumer";
  }
}

// Everything that isn't a weapon skin/knife/glove or a sticker: cases, case
// keys, agents, graffiti, music kits, collectibles (coins/pins/service
// medals/trophies) and tools (Name Tag, Storage Unit, ...). Merged into one
// byName/byDef/byDefEntry index - the
// website's item_definitions rows for these carry their own def_index
// straight from the game server, so byDef (checked first) is the precise
// match; byName is the fallback for rows whose def_index never got
// resolved (see server/lib/itemCatalog.js's resolveOtherItemImage header).
//
// Patches are handled separately below (buildPatches) rather than merged
// in here: they're numbered from Valve's sticker_kits id space, NOT the
// same "items" id space these six categories share - def_index 5128, for
// instance, is BOTH "Finalist at BLAST.tv Austin 2025" (a real collectible)
// and "Patch | PGL (Gold) | Stockholm 2021" (a real patch); merging both
// into one numeric index would make one of them win at random for callers
// that pass a def_index from either namespace.
//
// A def_index is only safe to put in byDef when every item across these
// seven categories that claims it agrees on the SAME image - most of them
// do, but Graffiti's def_index turned out not to be a per-item id at all:
// it's Valve's per-DESIGN tint-group id, shared by every colour of the same
// spray (verified live: 2,111 graffiti.json rows share only 531 distinct
// def_index values), and 37 of those group ids additionally collide with a
// totally unrelated real Case's own def_index (e.g. 4001 is both "CS:GO
// Weapon Case" and every colour of "Sealed Graffiti | Hop"). Trusting byDef
// unconditionally (as itemCatalog.js's resolveOtherItemImage does - checked
// before byName) meant "first occurrence wins" picked ONE colour's (or one
// Case's) image and every other item sharing that id silently inherited
// it - verified against the live data, 1,617 of 2,111 graffiti entries
// (77%) resolved to some other colour's spray or an unrelated Case's box
// art this way, not their own. Tracking every distinct image ever claimed
// for a def_index and dropping that id from byDef/byDefEntry entirely once
// more than one shows up fixes this generically (for Graffiti today, and
// automatically for any other category that turns out to share this shape
// later) without weakening byDef for the ~99% of ids across the other six
// categories that really are one-to-one.
//
// A name is exactly the same kind of risk one level up, and turned out NOT
// to be the safe universal fallback the above used to assume: Service
// Medals and Premier Season Medals give every rank tier of the same year's
// medal the identical bare name ("2016 Service Medal" is 6 real, distinct
// items - one per rank - each with its own def_index and its own picture;
// "Premier Season Two/Three/Four/Five Medal" the same across 36 rank tiers
// each), two Map Coins can share a name across a CS:GO-era and CS2-remaster
// def_index pair ("Agency Map Coin" is both def 1016 and def 5135, visibly
// different art), and Valve's own music_kits.json carries the base "Valve,
// CS:GO" kit under two def_indexes (2 and 70) with two different image
// URLs - 19 names total, verified live. Every one of these already has a
// correct, unambiguous byDef entry (none of the 19 collide by def_index -
// only by name), so this never costs byDef anything; it only matters for a
// row whose own def_index didn't resolve (0), which is exactly when
// itemCatalog.js's resolveOtherItemImage() falls back to byName - and
// "first occurrence wins" there would silently hand that row some OTHER
// rank's medal art, or the wrong era's coin, forever. Same fix, same
// reasoning, one level up: track every distinct image claimed per NAME
// too, and drop the name from byName once it's ambiguous - a row that hits
// this shows no image rather than a guessed, possibly wrong, one.
async function buildOtherItems() {
  const categories = ["crates", "keys", "agents", "graffiti", "music_kits", "collectibles", "tools"];
  console.log(`Fetching ${categories.join(", ")}...`);
  const results = await Promise.all(categories.map((c) => fetchJson(`${BASE}/${c}.json`)));

  const byName = {};
  const byDef = {};
  const byDefEntry = {};
  const imagesByDef = new Map(); // defIndex -> Set of every distinct image claimed for it
  const imagesByName = new Map(); // name -> Set of every distinct image claimed for it
  let total = 0;
  results.forEach((items, i) => {
    total += items.length;
    for (const item of items) {
      if (!item.name || !item.image) continue;
      // First occurrence wins on a name collision across categories (rare -
      // categories are otherwise disjoint) rather than last, so an earlier,
      // more specific category isn't silently overwritten by a later one.
      // (Ambiguous ones - see header - get deleted again below regardless
      // of which occurrence "won" here.)
      if (!(item.name in byName)) byName[item.name] = item.image;
      if (!imagesByName.has(item.name)) imagesByName.set(item.name, new Set());
      imagesByName.get(item.name).add(item.image);

      const defIndex = Number(item.def_index);
      if (!Number.isFinite(defIndex) || defIndex <= 0) continue;
      if (!imagesByDef.has(defIndex)) imagesByDef.set(defIndex, new Set());
      imagesByDef.get(defIndex).add(item.image);
      if (!(defIndex in byDef)) {
        byDef[defIndex] = item.image;
        byDefEntry[defIndex] = { name: item.name, image: item.image, rarity: mapStickerRarity(item.rarity && item.rarity.id) };
      }
    }
    console.log(`  ${categories[i]}: ${items.length}`);
  });

  let dropped = 0;
  for (const [defIndex, images] of imagesByDef) {
    if (images.size > 1) {
      delete byDef[defIndex];
      delete byDefEntry[defIndex];
      dropped++;
    }
  }

  let droppedNames = 0;
  for (const [name, images] of imagesByName) {
    if (images.size > 1) {
      delete byName[name];
      droppedNames++;
    }
  }

  console.log(
    `  ${total} items total -> ${Object.keys(byName).length} byName, ${Object.keys(byDef).length} byDef ` +
      `(${dropped} ambiguous def_index${dropped === 1 ? "" : "es"} dropped - byName-only for those; ` +
      `${droppedNames} ambiguous name${droppedNames === 1 ? "" : "s"} dropped - byDef-only for those)`
  );
  writeJson("other-item-images.json", { byName, byDef, byDefEntry });
}

// Patches, kept isolated from buildOtherItems() above - see its header.
// server/lib/itemCatalog.js's resolveSticker() reads patchesByDef as its
// fallback: a Patch IS a sticker_kit (meant for an Agent rather than a
// weapon - confirmed against a fresh items_game.txt), and this game
// server's souvenir-sticker generator has been seen picking a Patch id by
// mistake (verified live: item_stickers.sticker_def 5080/5082/.../5128 -
// applied to real owned Souvenir weapons - are all genuine PGL Stockholm
// 2021 Gold team Patch kits, not stickers). Also folded into
// other-item-images.json's byName (string keys can't collide the way
// def_index can) so a patch a player owns as its own inventory row still
// resolves by name.
async function buildPatches() {
  console.log("Fetching patches...");
  const patches = await fetchJson(`${BASE}/patches.json`);
  const patchesByDef = {};
  const otherItemImages = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "other-item-images.json"), "utf8"));
  for (const p of patches) {
    if (!p.name || !p.image) continue;
    if (!(p.name in otherItemImages.byName)) otherItemImages.byName[p.name] = p.image;
    const defIndex = Number(p.def_index);
    if (Number.isFinite(defIndex) && defIndex > 0 && !(defIndex in patchesByDef)) {
      patchesByDef[defIndex] = { name: p.name, image: p.image, rarity: mapStickerRarity(p.rarity && p.rarity.id) };
    }
  }
  console.log(`  patches: ${patches.length} -> ${Object.keys(patchesByDef).length} patchesByDef`);
  writeJson("other-item-images.json", otherItemImages);
  writeJson("patches-by-def.json", patchesByDef);
}

async function main() {
  console.log(`Syncing item image/catalog data from ${BASE} ...`);
  await buildSkinImages();
  await buildStickers();
  await buildOtherItems();
  await buildPatches();
  console.log("Done. Restart the server (or wait for --watch to pick up the change) to serve the new data.");
}

main().catch((e) => {
  console.error("sync-item-data failed:", e.stack || e.message);
  process.exit(1);
});
