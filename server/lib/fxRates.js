"use strict";

// Live USD exchange rates for the currency selector on the Skins Database
// and Inventory pages (js/util.js's CURRENCIES table used to be the only
// source of these, hardcoded and never refreshed - see the site audit this
// came out of). js/util.js keeps its hardcoded table as the last-resort
// fallback (symbol/decimals never change and stay there either way); this
// module is the live source that overrides just the `rate` field when it's
// reachable.
//
// open.er-api.com is exchangerate-api.com's free, keyless tier - no
// API key to configure or leak, updates once a day, and comfortably covers
// every code CURRENCIES needs. Same shape of resilience as
// discordWidget.js's roster fetch: an in-memory cache first, a disk-
// persisted last-known-good snapshot so a restart doesn't throw away real
// rates for the hardcoded fallback, and the hardcoded fallback only as the
// final resort.
const fs = require("fs");
const path = require("path");

const RATES_API_URL = "https://open.er-api.com/v6/latest/USD";
// Provider updates once every 24h - re-fetching more often than that would
// only ever get the same answer back. 12h keeps this comfortably ahead of
// that without being a second guess at their schedule.
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;

const CODES = ["EUR", "GBP", "CAD", "AUD", "JPY", "CNY", "BRL", "RUB"];

const PERSIST_PATH = path.join(__dirname, "..", "data", "fx-rates-cache.json");

function persist(rates, fetchedAt) {
  fs.writeFile(PERSIST_PATH, JSON.stringify({ rates, fetchedAt }), (err) => {
    if (err) console.warn("fxRates: failed to persist rate cache:", err.message);
  });
}

function readPersisted() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PERSIST_PATH, "utf8"));
    if (!parsed.rates || typeof parsed.fetchedAt !== "number") return null;
    return parsed;
  } catch {
    return null; // No file yet, or it's corrupt - nothing to fall back to.
  }
}

let cache = null; // { rates, fetchedAt, expiresAt, stale, source }

async function fetchLiveRates() {
  const res = await fetch(RATES_API_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const body = await res.json();
  if (body.result !== "success" || !body.rates) throw new Error("unexpected response shape");
  const rates = {};
  for (const code of CODES) {
    if (typeof body.rates[code] === "number") rates[code] = body.rates[code];
  }
  return rates;
}

// Returns { rates, fetchedAt, stale, source }. `rates` only ever has the
// codes CODES lists (a subset, if the provider is ever missing one) -
// callers should merge this over their own static fallback rather than
// replace it outright, same pattern as the callers of livePrice.js.
async function getRates() {
  if (cache && cache.expiresAt > Date.now()) {
    return cache;
  }

  try {
    const rates = await fetchLiveRates();
    const fetchedAt = Date.now();
    cache = { rates, fetchedAt, expiresAt: fetchedAt + CACHE_TTL_MS, stale: false, source: "live" };
    persist(rates, fetchedAt);
    return cache;
  } catch (e) {
    console.warn("fxRates: live rate fetch failed, falling back:", e.message);

    // A live cache we already had (just past its TTL) is a better answer
    // than the disk snapshot, which is a better answer than nothing -
    // ranked freshest-available rather than jumping straight to "unknown".
    if (cache) {
      return { ...cache, stale: true };
    }
    const persisted = readPersisted();
    if (persisted) {
      cache = { rates: persisted.rates, fetchedAt: persisted.fetchedAt, expiresAt: Date.now() + CACHE_TTL_MS, stale: true, source: "disk-cache" };
      return cache;
    }
    // Nothing live and nothing persisted (e.g. first boot with no network
    // reachability) - callers fall back to their own hardcoded rates.
    return { rates: {}, fetchedAt: null, stale: true, source: "none" };
  }
}

module.exports = { getRates, CODES };
