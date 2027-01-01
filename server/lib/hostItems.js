"use strict";

// Item prices and item details from the community host - the same place the
// launcher gets them (11 Nov 2026).
//
// Why: the website used to work these out itself, from its own copy of the
// price sheet (server/data/price-sheet.json, copied out of the launcher in
// September), its own item names and rarities straight from the database, and
// its own CSFloat lookups with their own cache. The launcher does none of
// that the same way, so players saw a different price, pattern or rarity for
// the same item on the two. Now the host answers, with the launcher's own
// code: its read of the inventory, its price sheet and pattern premiums, its
// StatTrak/Souvenir/sticker rules, its CSFloat lookup for anything the sheet
// lacks, and its fixed exchange rates. See the launcher's
// include/csgo_project/web_items.hpp for the host side.
//
// Where it runs: next to the host. The host only answers this machine
// (127.0.0.1) and wants the password from its csgo_project_web_items.cfg.
// In DB_MODE=remote (the cPanel website) every call below goes through the
// VPS's database API (server/db-api), which runs this same file on the VPS,
// so the password stays in the VPS's .env and never in the browser or on
// cPanel. Settings (.env of whichever process runs this):
//   HOST_ITEMS_URL       default http://127.0.0.1:3100
//   HOST_ITEMS_PASSWORD  the password line from csgo_project_web_items.cfg
//
// When the host cannot be reached, the last good answer is used (marked
// stale), and when there is none the callers show "price unavailable"
// rather than a number from somewhere else.

const { callRpc, makeRemoteProxy } = require("./dbApiClient");
const skinsDb = require("./skinsDb");
const { rarityFromWord } = require("./rarity");

const REMOTE_MODE = process.env.DB_MODE === "remote";

const DEFAULT_URL = "http://127.0.0.1:3100";
const TIMEOUT_MS = 6000;
// The host keeps its own answers for 20 s (inventories) and 60 s (items);
// these are only the website's own short memory on top, plus how long a last
// good answer may stand in while the host is down.
const INVENTORY_FRESH_MS = 10 * 1000;
const ITEM_FRESH_MS = 60 * 1000;
const CURRENCIES_FRESH_MS = 60 * 60 * 1000;
const LAST_GOOD_MS = 24 * 60 * 60 * 1000;
const MAX_IDS_PER_ASK = 1000; // the host's own limit (WebItemsService::kMaxIdsPerRequest)
const MAX_REMEMBERED_INVENTORIES = 2000;
const MAX_REMEMBERED_ITEMS = 100000;
// Sorting by price means the host has to price every matching item. It takes
// 1,000 at a time and allows 600 questions a minute for the whole website, so
// 20,000 items is 20 questions. The whole list is far longer, too much to ask for
// each time somebody sorts it. Longer lists need a filter first.
const MAX_VALUE_ORDER_ITEMS = 20000;
// How long the website waits for a sorted list. The host gives up on the whole
// page after 9 s, so this leaves time to show the newest skins instead.
const VALUE_ORDER_TIMEOUT_MS = 5 * 1000;

function hostUrl() {
  return String(process.env.HOST_ITEMS_URL || DEFAULT_URL).replace(/\/+$/, "");
}
function password() {
  return String(process.env.HOST_ITEMS_PASSWORD || "").trim();
}
function isConfigured() {
  return password().length > 0;
}

let warnedNotConfigured = false;

// One request to the host. Plain key=value lines in, JSON out. Throws when
// the host cannot be reached or refuses; the callers decide what to fall
// back to.
async function askHost(fields) {
  if (!isConfigured()) {
    if (!warnedNotConfigured) {
      warnedNotConfigured = true;
      console.warn("hostItems: HOST_ITEMS_PASSWORD is not set in .env - prices and item details from the host are switched off.");
    }
    throw new Error("not_configured");
  }
  const lines = [`password=${password()}`];
  for (const [key, value] of Object.entries(fields)) lines.push(`${key}=${value}`);
  let res;
  try {
    res = await fetch(`${hostUrl()}/v1/stats/web_items`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: lines.join("\n") + "\n",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (e) {
    throw new Error(`host unreachable (${e.message})`, { cause: e });
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // An old host without this route answers 404 with no JSON.
  }
  if (!res.ok || !body || body.ok !== true) {
    const reason = (body && body.error) || `status ${res.status}`;
    throw new Error(`host refused (${reason})`);
  }
  return body;
}

const inventories = new Map(); // steamId -> { at, answer }
const items = new Map(); // item id (string) -> { at, item }
let currencies = null; // { at, list }

function trim(map, max) {
  if (map.size <= max) return;
  // Oldest first: a Map keeps insertion order.
  const extra = map.size - max;
  let i = 0;
  for (const key of map.keys()) {
    if (i++ >= extra) break;
    map.delete(key);
  }
}

function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  trim(map, max);
}

// One player's inventory, exactly as the host reads it for their launcher.
// Answers { ok: true, items, shownCount, totalCents, pendingPrices,
// pricesAvailable, stale } or { ok: false, error }.
async function getInventory(steamId) {
  const id = String(steamId || "");
  if (!/^\d{17}$/.test(id)) return { ok: false, error: "invalid_steam_id" };
  const kept = inventories.get(id);
  if (kept && Date.now() - kept.at < INVENTORY_FRESH_MS) return { ...kept.answer, stale: false };
  try {
    const answer = await askHost({ op: "inventory", steamId: id });
    const value = {
      ok: true,
      items: Array.isArray(answer.items) ? answer.items : [],
      shownCount: Number(answer.shownCount) || 0,
      totalCents: Number(answer.totalCents) || 0,
      pendingPrices: Number(answer.pendingPrices) || 0,
      pricesAvailable: answer.pricesAvailable !== false,
      fetchedAt: Number(answer.fetchedAt) || Math.floor(Date.now() / 1000)
    };
    remember(inventories, id, { at: Date.now(), answer: value }, MAX_REMEMBERED_INVENTORIES);
    return { ...value, stale: false };
  } catch (e) {
    if (e.message !== "not_configured") console.warn(`hostItems: inventory of ${id} not read from the host: ${e.message}`);
    if (kept && Date.now() - kept.at < LAST_GOOD_MS) return { ...kept.answer, stale: true };
    return { ok: false, error: e.message === "not_configured" ? "not_configured" : "host_unreachable" };
  }
}

// The host's description of each item id (any owner): price, name, rarity,
// pattern, wear, stickers. Answers { ok, items: { [id]: hostItem }, stale,
// pricesAvailable, incomplete }. An id the host does not know (deleted) is
// simply absent; incomplete means some could not be asked about at all.
async function getItems(itemIds) {
  const wanted = [];
  const seen = new Set();
  for (const raw of Array.isArray(itemIds) ? itemIds : []) {
    const id = String(raw);
    if (/^\d{1,20}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      wanted.push(id);
    }
  }
  const out = {};
  const now = Date.now();
  const missing = [];
  for (const id of wanted) {
    const kept = items.get(id);
    if (kept && now - kept.at < ITEM_FRESH_MS) out[id] = kept.item;
    else missing.push(id);
  }
  let stale = false;
  let failed = false;
  let incomplete = false;
  let pricesAvailable = true;
  for (let i = 0; i < missing.length; i += MAX_IDS_PER_ASK) {
    const chunk = missing.slice(i, i + MAX_IDS_PER_ASK);
    try {
      // One refusal or timeout is enough: do not wait for it again per chunk.
      if (failed) throw new Error("already_failed");
      const answer = await askHost({ op: "items", ids: chunk.join(",") });
      if (answer.pricesAvailable === false) pricesAvailable = false;
      for (const item of Array.isArray(answer.items) ? answer.items : []) {
        const id = String(item.id);
        out[id] = item;
        remember(items, id, { at: Date.now(), item }, MAX_REMEMBERED_ITEMS);
      }
    } catch (e) {
      if (!failed && e.message !== "not_configured") console.warn(`hostItems: item prices not read from the host: ${e.message}`);
      failed = true;
      for (const id of chunk) {
        const kept = items.get(id);
        if (kept && now - kept.at < LAST_GOOD_MS) {
          out[id] = kept.item;
          stale = true;
        } else {
          incomplete = true;
        }
      }
    }
  }
  const answeredAny = Object.keys(out).length > 0 || wanted.length === 0;
  return { ok: !failed || answeredAny, items: out, stale, incomplete, pricesAvailable: pricesAvailable && !(failed && !answeredAny) };
}

// The launcher's own exchange rates (supported_currencies in the launcher's
// inventory_pricing.cpp): [{ code, name, symbol, rateFromUsd, decimals }], or
// null when the host has never answered.
async function getCurrencies() {
  if (currencies && Date.now() - currencies.at < CURRENCIES_FRESH_MS) return currencies.list;
  try {
    const answer = await askHost({ op: "currencies" });
    const list = Array.isArray(answer.currencies) ? answer.currencies : [];
    currencies = { at: Date.now(), list };
    return list;
  } catch (e) {
    if (e.message !== "not_configured") console.warn(`hostItems: exchange rates not read from the host: ${e.message}`);
    return currencies ? currencies.list : null;
  }
}

// "Highest/Lowest Value" for the Skins Database: every item matching the
// filters, valued by the host, in order. Runs where the database is (the VPS
// in remote mode), so only the ordered ids cross to the website. Answers
// { total, order: [{ itemId, cents }] }, { tooMany: true, limit } when the list
// is too long to price, or null when the host cannot value them. In both of
// the last two the route falls back to newest first and says why.
const valueOrders = new Map(); // filters + sort -> { at, value }
const valueOrdersBeingMade = new Map(); // the same -> promise, so two people asking at once share one
const VALUE_ORDER_FRESH_MS = 60 * 1000;
const MAX_REMEMBERED_ORDERS = 20; // each can hold MAX_VALUE_ORDER_ITEMS items

async function getValueOrder(filters, sort) {
  // Paging through the same sorted list asks for the same order again; it is
  // kept for a minute so every page is cut from one order and the host is
  // not asked to value the whole catalogue for each page.
  const { page, perPage, ...rest } = filters || {};
  void page;
  void perPage;
  const key = JSON.stringify([rest, sort]);
  const kept = valueOrders.get(key);
  if (kept && Date.now() - kept.at < VALUE_ORDER_FRESH_MS) return kept.value;
  let making = valueOrdersBeingMade.get(key);
  if (!making) {
    making = makeValueOrder(filters, sort).finally(() => valueOrdersBeingMade.delete(key));
    valueOrdersBeingMade.set(key, making);
  }
  const value = await making;
  if (value) remember(valueOrders, key, { at: Date.now(), value }, MAX_REMEMBERED_ORDERS);
  return value;
}

async function makeValueOrder(filters, sort) {
  const ids = await skinsDb.listItemIdsUpTo(filters, MAX_VALUE_ORDER_ITEMS);
  if (!ids) return { tooMany: true, limit: MAX_VALUE_ORDER_ITEMS };
  const answer = await getItems(ids);
  // With some prices missing the order would be wrong without anyone knowing.
  if (!answer.ok || !answer.pricesAvailable || answer.incomplete) return null;
  const scored = ids.map((id) => {
    const hostItem = answer.items[String(id)];
    const cents = hostItem && hostItem.priceCents != null ? Number(hostItem.priceCents) : null;
    return { itemId: Number(id), cents };
  });
  // Unpriced items last in both directions; item id breaks ties so a page
  // split never repeats or skips an item.
  scored.sort((a, b) => {
    if (a.cents == null && b.cents == null) return a.itemId - b.itemId;
    if (a.cents == null) return 1;
    if (b.cents == null) return -1;
    return sort === "lowvalue" ? a.cents - b.cents || a.itemId - b.itemId : b.cents - a.cents || a.itemId - b.itemId;
  });
  return { total: scored.length, order: scored, stale: answer.stale };
}

// ---------------------------------------------------------------------------
// Turning a host item into the fields the website's pages already use. Pure
// helpers: never sent over the database API, always run locally.
// ---------------------------------------------------------------------------

// The launcher's rarity words -> the website's names for them, from the one
// list in server/lib/rarity.js.
const raritySlug = rarityFromWord;

const WEAR_ABBR = {
  "Factory New": "FN",
  "Minimal Wear": "MW",
  "Field-Tested": "FT",
  "Well-Worn": "WW",
  "Battle-Scarred": "BS"
};
function wearAbbr(name) {
  return WEAR_ABBR[name] || null;
}

function centsToPrice(cents) {
  return cents == null ? null : Number(cents) / 100;
}

module.exports = REMOTE_MODE
  ? {
      ...makeRemoteProxy(
        "hostItems",
        { getInventory, getItems, getCurrencies, raritySlug, wearAbbr, centsToPrice, isConfigured },
        ["getInventory", "getItems", "getCurrencies"]
      ),
      getValueOrder: (filters, sort) => callRpc("hostItems", "getValueOrder", [filters, sort], VALUE_ORDER_TIMEOUT_MS)
    }
  : { getInventory, getItems, getCurrencies, getValueOrder, raritySlug, wearAbbr, centsToPrice, isConfigured };

// For the tests only: forget every remembered answer.
module.exports._forgetForTests = () => {
  inventories.clear();
  items.clear();
  valueOrders.clear();
  valueOrdersBeingMade.clear();
  currencies = null;
  warnedNotConfigured = false;
};
