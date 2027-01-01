// NOT USED: an older way to get the last sale price from CSFloat. Only its
// test loads it.

"use strict";

const CSFLOAT_BASE = "https://csfloat.com/api/v1";
const CACHE_TTL_MS = 60 * 60 * 1000;
// A miss (cents === null) used to be cached for the same full hour as a real
// price - covers both "CSFloat genuinely has no listing/sale for this" AND
// "the request timed out/errored/got rate-limited", which are very
// different things. A transient hiccup (one slow response, one rate-limited
// request right after a deploy when every price is a cache miss at once)
// used to poison that item's price - showing no value at all - for
// everyone, for up to an hour, even once CSFloat was fine again. Misses now
// expire in 2 minutes instead, so a real outage still stays capped (no
// hammering CSFloat every request) but self-heals fast; genuine "nothing to
// price" items just get looked up again a few minutes later and still find
// nothing, at negligible extra cost.
const MISS_CACHE_TTL_MS = 2 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;

// The CSFloat key comes from the CSFLOAT_API_KEY line in .env (10 Nov 2026:
// it used to be written into this file, which put it on GitHub). Without it
// there are simply no live prices: items with no price-sheet.json /
// pattern-prices.json entry show no live value, CSFloat is never asked, and
// nothing breaks. Read when used, so a key added to .env works after the
// usual app restart.
function csfloatKey() {
  return String(process.env.CSFLOAT_API_KEY || "").trim();
}
let warnedNoKey = false;

const cache = new Map();

// A Doppler/Gamma Doppler phase or gem ("Karambit | Doppler (Sapphire)")
// has no such market_hash_name on Steam - every phase of a finish sells
// under the one bare name ("★ Karambit | Doppler (Factory New)"), told
// apart only by paint_index, which fetchCheapestListingPrice/
// fetchLastSalePrice below already send as its own query parameter. The
// app's own InventoryPricing::market_hash_name() strips this same suffix
// before building its CSFloat query for exactly that reason (see
// csgo_project/src/inventory_pricing.cpp) - this was missing here,
// so any Doppler-family item with no price-sheet.json entry (the DOPPLER|
// key priceSheet.js tries first) queried CSFloat for a market_hash_name
// that can never exist ("...Doppler (Black Pearl) (Factory New)", two
// parenthetical suffixes) and always came back empty - verified live: this
// is why Survival/Paracord/Nomad/Skeleton Knife's Doppler-family items
// (which have zero DOPPLER| rows in price-sheet.json - see that file's own
// sync notes) never priced at all, understating a player's total value by
// however much those specific knives were actually worth.
const DOPPLER_PHASE_SUFFIX_RE = /\s*\((Phase\s*\d+|Ruby|Sapphire|Black Pearl|Emerald)\)\s*$/i;

function marketHashNameFor({ displayName, rarity, wear, statTrak, souvenir }) {
  const baseName = displayName.replace(DOPPLER_PHASE_SUFFIX_RE, "");
  let prefix = "";
  if (rarity === "gold") prefix += "★ ";
  if (statTrak) prefix += "StatTrak™ ";
  else if (souvenir) prefix = "Souvenir " + prefix;
  return wear ? `${prefix}${baseName} (${wear})` : `${prefix}${baseName}`;
}

// Runs `fn` over `items` with at most `limit` in flight at once, instead of
// firing every request at the same time - the app only ever does this for
// one player's own inventory (tens of items); the website's Skins page can
// have hundreds of players' items in a single request, so an unbounded
// Promise.all here would hammer CSFloat and stall the page on the slowest
// response instead of the average one.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function getJson(url) {
  const res = await fetch(url, {
    headers: { Authorization: csfloatKey() },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!res.ok) {
    return { ok: false, status: res.status, body: null };
  }
  return { ok: true, status: res.status, body: await res.json() };
}

// Cheapest current buy-now listing for the exact market hash name (and paint
// index, when the item has one) - CSFloat's live equivalent of "what would
// it cost me to buy one of these right now". Mirrors the first of
// InventoryPricing::lookup_urls()'s three URLs (the app's is also seed-
// filtered when the finish is pattern-priced; that tier is covered locally
// here by pattern-prices.json instead, which already has the well-known
// high-value seeds priced, so this stays at the wear-level tier).
async function fetchCheapestListingPrice(name, paintKit) {
  let url = `${CSFLOAT_BASE}/listings?limit=1&type=buy_now&sort_by=lowest_price&market_hash_name=${encodeURIComponent(name)}`;
  if (paintKit > 0) url += `&paint_index=${paintKit}`;
  const { ok, status, body } = await getJson(url);
  if (!ok) {
    if (status !== 404) console.warn(`livePrice: CSFloat listings returned ${status} for "${name}"`);
    return null;
  }
  const listings = Array.isArray(body) ? body : body && Array.isArray(body.data) ? body.data : null;
  if (listings && listings[0] && typeof listings[0].price === "number") {
    return listings[0].price;
  }
  return null;
}

// Most recent historic sale - the last-resort tier when nothing is
// currently listed. Mirrors the third of lookup_urls()'s URLs.
async function fetchLastSalePrice(name, paintKit) {
  let url = `${CSFLOAT_BASE}/history/${encodeURIComponent(name)}/sales`;
  if (paintKit > 0) url += `?paint_index=${paintKit}`;
  const { ok, status, body } = await getJson(url);
  if (!ok) {
    if (status !== 404) console.warn(`livePrice: CSFloat sales history returned ${status} for "${name}"`);
    return null;
  }
  if (Array.isArray(body) && body[0] && typeof body[0].price === "number") {
    return body[0].price;
  }
  return null;
}

// The live price the app would show for this item: cheapest current listing
// first, falling back to the most recent sale only when nothing is
// currently listed - mirrors InventoryPriceCache's worker, which tries
// lookup_urls() in order and stops at the first that returns a price.
async function fetchRecentSalePrice(item) {
  if (!csfloatKey()) {
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.warn("livePrice: CSFLOAT_API_KEY is not set in .env - live CSFloat prices are switched off (price sheet prices still work).");
    }
    return null;
  }
  const name = marketHashNameFor(item);
  const paintKit = item.paintKit || 0;
  const cacheKey = `${name}|${paintKit}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.cents;
  }

  let cents = null;
  try {
    cents = await fetchCheapestListingPrice(name, paintKit);
    if (cents == null) {
      cents = await fetchLastSalePrice(name, paintKit);
    }
  } catch (e) {
    console.warn(`livePrice: lookup failed for "${name}":`, e.message);
  }

  cache.set(cacheKey, { cents, expiresAt: Date.now() + (cents == null ? MISS_CACHE_TTL_MS : CACHE_TTL_MS) });
  return cents;
}

module.exports = { fetchRecentSalePrice, mapWithConcurrency };
