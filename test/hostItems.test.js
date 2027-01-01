"use strict";

// Prices and item details come from the community host, the same place the
// launcher gets them (11 Nov 2026) - server/lib/hostItems.js, and the
// Inventory and Skins Database routes that use it.
//
// A small stand-in for the host's POST /v1/stats/web_items answers here (the
// host side itself, with the launcher's real pricing, is tested in the
// launcher's tools/web_items_tests.cpp). These tests check the website end:
// the password goes in the request body and nowhere else, the website shows
// the host's numbers and details unchanged for the same item on both pages,
// remembers the last good answer when the host is down, and shows "price
// unavailable" rather than a number from anywhere else when it has none.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

process.env.NODE_ENV = process.env.NODE_ENV || "test";
delete process.env.DB_MODE;

const PASSWORD = "host-items-test-password-0123456789abcdef";
const PLAYER = "76561198000000101";

// ---- the stand-in host ------------------------------------------------------

// What the launcher would show for item 4242: a StatTrak Redline with a
// sticker, pattern worked out from the item id (the database's paint_seed is
// 0), rarity healed by the host's catalog to Classified.
const HOST_RIFLE = {
  id: "4242",
  name: "AK-47 | Redline",
  collection: "The Phoenix Collection",
  rarity: "Classified",
  itemType: "Skin",
  statTrak: true,
  statTrakKills: 1342,
  souvenir: false,
  tournamentEventId: 0,
  nameTag: "Old faithful",
  acquiredAt: 1790000000,
  tradeLockUntil: 0,
  isSkin: true,
  floatValue: 0.1873,
  wear: "Field-Tested",
  pattern: 243,
  paintIndex: 282,
  patternTier: 0,
  patternLabel: "",
  priceKnown: true,
  pricePending: false,
  priceCents: 2711,
  image: "https://community.akamai.steamstatic.com/economy/image/redline",
  isStorageUnit: false,
  storedIn: null,
  baseWeapon: false,
  shown: true,
  stickers: [
    { slot: 0, kit: 5001, name: "Sticker | Test Team | Paris 2023", wear: 0, priceCents: 150, image: "https://raw.example.com/not-allowed.png" }
  ]
};
const HOST_KNIFE = {
  ...HOST_RIFLE,
  id: "4243",
  name: "Karambit | Doppler (Sapphire)",
  collection: "Knives & Gloves",
  rarity: "Gold",
  statTrak: false,
  statTrakKills: 0,
  nameTag: "",
  floatValue: 0.07,
  wear: "Minimal Wear",
  pattern: 661,
  priceCents: 512345,
  stickers: []
};
const HOST_UNIT = {
  ...HOST_RIFLE,
  id: "4250",
  name: "Storage Unit",
  collection: "Tools",
  rarity: "Consumer",
  itemType: "Case",
  statTrak: false,
  isSkin: false,
  floatValue: null,
  wear: null,
  pattern: null,
  priceCents: null,
  priceKnown: true,
  isStorageUnit: true,
  storedCount: 1,
  storedValueCents: 9000,
  stickers: [],
  image: ""
};
const HOST_STORED = { ...HOST_RIFLE, id: "4251", name: "M4A1-S | Printstream", storedIn: "4250", shown: false, priceCents: 9000, stickers: [] };
const HOST_STOCK_GUN = { ...HOST_RIFLE, id: "4252", name: "Glock-18", baseWeapon: true, shown: false, priceCents: null, stickers: [] };

let hostRequests = [];
let hostDown = false;
let hostPricesAvailable = true;

function hostAnswer(fields) {
  if (fields.password !== PASSWORD) return { ok: false, error: "unauthorised" };
  if (fields.op === "inventory") {
    if (fields.steamId !== PLAYER) return { ok: true, items: [], shownCount: 0, totalCents: 0, pendingPrices: 0, pricesAvailable: true };
    const items = [HOST_RIFLE, HOST_KNIFE, HOST_UNIT, HOST_STORED, HOST_STOCK_GUN];
    return {
      ok: true,
      steamId: fields.steamId,
      items,
      shownCount: 3,
      // The launcher's total: rifle + knife + what the unit holds.
      totalCents: 2711 + 512345 + 9000,
      pendingPrices: 0,
      pricesAvailable: hostPricesAvailable,
      fetchedAt: 1794400000
    };
  }
  if (fields.op === "items") {
    const all = { 4242: HOST_RIFLE, 4243: HOST_KNIFE, 4251: HOST_STORED };
    const items = String(fields.ids || "")
      .split(",")
      .filter((id) => all[id])
      .map((id) => all[id]);
    return { ok: true, pricesAvailable: hostPricesAvailable, items };
  }
  if (fields.op === "currencies") {
    return {
      ok: true,
      currencies: [
        { code: "USD", name: "US Dollar", symbol: "$", rateFromUsd: 1, decimals: 2 },
        { code: "GBP", name: "British Pound", symbol: "£", rateFromUsd: 0.8, decimals: 2 }
      ]
    };
  }
  return { ok: false, error: "unknown op" };
}

const host = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (hostDown) {
      res.destroy();
      return;
    }
    const fields = {};
    for (const line of body.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) fields[line.slice(0, i)] = line.slice(i + 1);
    }
    hostRequests.push({ method: req.method, url: req.url, fields, authorization: req.headers.authorization });
    const answer = req.url === "/v1/stats/web_items" ? hostAnswer(fields) : null;
    res.writeHead(answer ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer || { ok: false }));
  });
});

// ---- the website's routes, without MySQL ----------------------------------

const whitelistDb = require("../server/lib/whitelistDb");
whitelistDb.isWhitelisted = async () => true;
whitelistDb.getAccessStatus = async () => whitelistDb.STATUS_ALLOWED || "allowed";

const inventoryDb = require("../server/lib/inventoryDb");
inventoryDb.getFloatRanks = async () => ({ 4243: { rank: 1, total: 12 } });
let databaseInventoryAsked = 0;
inventoryDb.listInventory = async () => {
  databaseInventoryAsked++;
  return [
    {
      item_id: 4242,
      float_value: 0.1873,
      paint_seed: 0,
      stattrak_count: 1342,
      nametag: null,
      souvenir: 0,
      tournament_event_id: 0,
      paint_kit_override: 0,
      created_at: 1790000000,
      origin: "case_opening",
      owner_steam_id: PLAYER,
      display_name: "AK-47 | Redline",
      def_index: 7,
      paint_kit: 282,
      // The database's own number for "classified" - shown only when the
      // host cannot be reached at all.
      rarity: "classified",
      item_type: 0,
      collection_name: "The Phoenix Collection",
      stickers: []
    }
  ];
};

const skinsDb = require("../server/lib/skinsDb");
const DB_RIFLE_ROW = {
  item_id: 4242,
  display_name: "AK-47 | Redline",
  def_index: 7,
  paint_kit: 282,
  paint_kit_override: 0,
  float_value: 0.1873,
  paint_seed: 0,
  rarity: "covert",
  collection_name: "The Phoenix Collection",
  stattrak_count: 1342,
  souvenir: 0,
  nametag: null,
  tournament_event_id: 0,
  origin: "case_opening",
  created_at: 1790000000,
  owner_steam_id: PLAYER,
  persona_name: "DemoAce",
  stickers: [{ slot: 0, sticker_def: 5001, wear: 0 }]
};
const DB_KNIFE_ROW = { ...DB_RIFLE_ROW, item_id: 4243, display_name: "Karambit | Doppler (Sapphire)", stattrak_count: -1, stickers: [] };
skinsDb.listItems = async (filters) => ({
  items: filters.sort === "newid" ? [DB_KNIFE_ROW, DB_RIFLE_ROW] : [DB_RIFLE_ROW, DB_KNIFE_ROW],
  total: 2,
  page: 1,
  perPage: 50
});
skinsDb.listItemsByIds = async (ids) => ({
  items: ids.map((id) => (Number(id) === 4242 ? DB_RIFLE_ROW : DB_KNIFE_ROW))
});
let matchingIds = [4242, 4243];
let listReads = 0;
skinsDb.listItemIdsUpTo = async (filters, most) => {
  listReads++;
  return matchingIds.length > most ? null : matchingIds;
};
const steamApi = require("../server/lib/steamApi");
steamApi.getPlayerSummaries = async () => new Map();
// No outside exchange rate service from a test.
const fxRates = require("../server/lib/fxRates");
fxRates.getRates = async () => ({ rates: { GBP: 0.75, BRL: 5.1 }, fetchedAt: Date.now(), stale: false, source: "live" });

const hostItems = require("../server/lib/hostItems");
const inventoryRoutes = require("../server/routes/inventory");
const skinsRoutes = require("../server/routes/skins");
const apiRoutes = require("../server/routes/api");

const app = express();
app.use((req, res, next) => {
  req.session = { steamId: PLAYER };
  next();
});
app.use("/api/inventory", inventoryRoutes);
app.use("/api/skins", skinsRoutes);
app.use("/api", apiRoutes);

let site;
let siteUrl;

test.before(async () => {
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  process.env.HOST_ITEMS_URL = `http://127.0.0.1:${host.address().port}`;
  process.env.HOST_ITEMS_PASSWORD = PASSWORD;
  site = http.createServer(app);
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  siteUrl = `http://127.0.0.1:${site.address().port}`;
});

test.after(() => {
  site.close();
  host.close();
});

test.beforeEach(() => {
  hostItems._forgetForTests();
  hostRequests = [];
  hostDown = false;
  hostPricesAvailable = true;
  databaseInventoryAsked = 0;
  process.env.HOST_ITEMS_PASSWORD = PASSWORD;
});

async function get(path) {
  const res = await fetch(siteUrl + path);
  return { status: res.status, body: await res.json() };
}

// ---- the library -----------------------------------------------------------

test("hostItems: asks the host's web_items route with the password in the body, never a header", async () => {
  const answer = await hostItems.getInventory(PLAYER);
  assert.equal(answer.ok, true);
  assert.equal(hostRequests.length, 1);
  assert.equal(hostRequests[0].method, "POST");
  assert.equal(hostRequests[0].url, "/v1/stats/web_items");
  assert.equal(hostRequests[0].fields.password, PASSWORD);
  assert.equal(hostRequests[0].fields.op, "inventory");
  assert.equal(hostRequests[0].fields.steamId, PLAYER);
  assert.equal(hostRequests[0].authorization, undefined);
});

test("hostItems: no password set means no request at all, and no prices", async () => {
  process.env.HOST_ITEMS_PASSWORD = "";
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const answer = await hostItems.getInventory(PLAYER);
    assert.equal(answer.ok, false);
    assert.equal(answer.error, "not_configured");
    assert.equal(hostRequests.length, 0);
  } finally {
    console.warn = realWarn;
  }
});

test("hostItems: a bad Steam ID is refused before asking", async () => {
  assert.equal((await hostItems.getInventory("123")).ok, false);
  assert.equal(hostRequests.length, 0);
});

test("hostItems: items by id, asked in one go, unknown ids left out", async () => {
  const answer = await hostItems.getItems([4242, "4243", 4242, "999", "not-a-number"]);
  assert.equal(answer.ok, true);
  assert.deepEqual(Object.keys(answer.items).sort(), ["4242", "4243"]);
  assert.equal(hostRequests.length, 1);
  assert.equal(hostRequests[0].fields.ids, "4242,4243,999");
});

test("hostItems: the last good answer stands in while the host is down, marked stale", async () => {
  const first = await hostItems.getItems([4242]);
  assert.equal(first.items["4242"].priceCents, 2711);
  // Forget only the "fresh" window, not the answer itself.
  hostDown = true;
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const realNow = Date.now;
    Date.now = () => realNow() + 5 * 60 * 1000;
    try {
      const later = await hostItems.getItems([4242]);
      assert.equal(later.ok, true);
      assert.equal(later.stale, true);
      assert.equal(later.items["4242"].priceCents, 2711);
      const inventoryWithNothingKept = await hostItems.getInventory(PLAYER);
      assert.equal(inventoryWithNothingKept.ok, false);
      assert.equal(inventoryWithNothingKept.error, "host_unreachable");
    } finally {
      Date.now = realNow;
    }
  } finally {
    console.warn = realWarn;
  }
});

test("hostItems: the launcher's exchange rates", async () => {
  const list = await hostItems.getCurrencies();
  assert.equal(list.find((c) => c.code === "GBP").rateFromUsd, 0.8);
});

test("hostItems: words and numbers", () => {
  assert.equal(hostItems.raritySlug("Gold"), "gold");
  assert.equal(hostItems.raritySlug("Contraband"), "contraband");
  assert.equal(hostItems.raritySlug("Mil-Spec"), "mil-spec");
  assert.equal(hostItems.wearAbbr("Minimal Wear"), "MW");
  assert.equal(hostItems.centsToPrice(2711), 27.11);
  assert.equal(hostItems.centsToPrice(null), null);
});

// ---- the Inventory page ------------------------------------------------------

test("inventory: every number and detail is the host's - the launcher's own", async () => {
  const { status, body } = await get(`/api/inventory?steamId=${PLAYER}`);
  assert.equal(status, 200);
  assert.equal(databaseInventoryAsked, 0, "the database's item list is not used when the host answers");
  const rifle = body.items.find((i) => i.itemId === 4242);
  assert.equal(rifle.displayName, "AK-47 | Redline");
  assert.equal(rifle.weapon, "AK-47");
  assert.equal(rifle.skin, "Redline");
  assert.equal(rifle.price, 27.11);
  assert.equal(rifle.seed, 243, "the launcher's pattern, not the database's 0");
  assert.equal(rifle.rarity, "classified");
  assert.equal(rifle.float, 0.1873);
  assert.equal(rifle.wear, "Field-Tested");
  assert.equal(rifle.wearAbbr, "FT");
  assert.equal(rifle.statTrak, true);
  assert.equal(rifle.statTrakKills, 1342);
  assert.equal(rifle.nametag, "Old faithful");
  assert.equal(rifle.image, HOST_RIFLE.image);
  assert.equal(rifle.stickers.length, 1);
  assert.equal(rifle.stickers[0].name, "Sticker | Test Team | Paris 2023");
  assert.equal(rifle.stickers[0].price, 1.5);
  assert.notEqual(rifle.stickers[0].image, "https://raw.example.com/not-allowed.png", "a picture the page may not load is not used");

  const knife = body.items.find((i) => i.itemId === 4243);
  assert.equal(knife.price, 5123.45);
  assert.equal(knife.rarity, "gold", "knives and gloves are Gold, as in the launcher");
  assert.equal(knife.wearAbbr, "MW", "0.07 is Minimal Wear, as in the launcher");
  assert.equal(knife.floatRank, 1);
  assert.equal(knife.floatRankTotal, 12);
});

test("inventory: stored items and stock guns are left out, the unit's contents are in the total", async () => {
  const { body } = await get(`/api/inventory?steamId=${PLAYER}`);
  const ids = body.items.map((i) => i.itemId).sort();
  assert.deepEqual(ids, [4242, 4243, 4250]);
  assert.equal(body.total, 3);
  const unit = body.items.find((i) => i.itemId === 4250);
  assert.equal(unit.storedCount, 1);
  assert.equal(unit.storedValue, 90);
  assert.equal(unit.price, null);
  assert.equal(body.totalValue, (2711 + 512345 + 9000) / 100);
  assert.equal(body.pricesUnavailable, false);
});

test("inventory: host down with nothing remembered - the items, and 'price unavailable'", async () => {
  hostDown = true;
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const { status, body } = await get(`/api/inventory?steamId=${PLAYER}`);
    assert.equal(status, 200);
    assert.equal(databaseInventoryAsked, 1);
    assert.equal(body.pricesUnavailable, true);
    assert.equal(body.totalValue, null);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].displayName, "AK-47 | Redline");
    assert.equal(body.items[0].price, null, "no price from anywhere else");
  } finally {
    console.warn = realWarn;
  }
});

test("inventory: an old host with no price sheet says so", async () => {
  hostPricesAvailable = false;
  const { body } = await get(`/api/inventory?steamId=${PLAYER}`);
  assert.equal(body.pricesUnavailable, true);
});

// ---- the Skins Database page, and the same item on both pages ---------------

test("skins: the price and details on the Skins Database are the host's", async () => {
  const { status, body } = await get("/api/skins?sort=lowfloat");
  assert.equal(status, 200);
  const rifle = body.items.find((i) => i.itemId === 4242);
  assert.equal(rifle.price, 27.11);
  assert.equal(rifle.seed, 243);
  assert.equal(rifle.rarity, "classified", "the host's healed rarity, not the database's covert");
  assert.equal(rifle.stickers[0].price, 1.5);
  assert.equal(rifle.owner.personaName, "DemoAce");
  assert.equal(body.pricesUnavailable, false);
  assert.equal(hostRequests.filter((r) => r.fields.op === "items").length, 1, "one request for the whole page");
});

test("same item, same answer: the Inventory and the Skins Database agree with each other and with the host", async () => {
  const inventory = (await get(`/api/inventory?steamId=${PLAYER}`)).body.items;
  const skins = (await get("/api/skins")).body.items;
  for (const id of [4242, 4243]) {
    const a = inventory.find((i) => i.itemId === id);
    const b = skins.find((i) => i.itemId === id);
    for (const field of ["displayName", "price", "seed", "rarity", "float", "wear", "wearAbbr", "statTrak", "souvenir"]) {
      assert.deepEqual(a[field], b[field], `item ${id}: ${field} differs between the two pages`);
    }
  }
});

test("skins: highest value is the host's order", async () => {
  const { body } = await get("/api/skins?sort=highvalue");
  assert.deepEqual(
    body.items.map((i) => i.itemId),
    [4243, 4242]
  );
  const low = (await get("/api/skins?sort=lowvalue")).body;
  assert.deepEqual(
    low.items.map((i) => i.itemId),
    [4242, 4243]
  );
});

test("skins: host down - no prices and no value order, nothing crashes", async () => {
  hostDown = true;
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const { status, body } = await get("/api/skins?sort=highvalue");
    assert.equal(status, 200);
    assert.equal(body.pricesUnavailable, true);
    assert.ok(body.items.every((i) => i.price === null));
    assert.equal(body.items[0].displayName, "Karambit | Doppler (Sapphire)", "newest first instead");
  } finally {
    console.warn = realWarn;
  }
});

const itemAsks = () => hostRequests.filter((r) => r.fields.op === "items");

test("skins: a price sort over too many items is not tried, and says so", async () => {
  matchingIds = Array.from({ length: 20001 }, (_, i) => i + 1);
  try {
    const before = itemAsks().length;
    const { status, body } = await get("/api/skins?sort=highvalue&search=toomany");
    assert.equal(status, 200);
    assert.equal(body.valueSortLimit, 20000);
    assert.equal(body.pricesUnavailable, true, "launchers that only know this field still say the newest are first");
    assert.equal(body.items[0].itemId, 4243, "newest first instead");
    assert.ok(body.items.every((i) => i.price !== null), "this page's own prices are still shown");
    assert.ok(itemAsks().length - before <= 1, "the host is only asked about the page being shown");
  } finally {
    matchingIds = [4242, 4243];
  }
});

test("skins: exactly 20,000 items are still sorted, with 20 questions to the host", async () => {
  matchingIds = Array.from({ length: 20000 }, (_, i) => i + 1);
  try {
    const before = itemAsks().length;
    const order = await hostItems.getValueOrder({ search: "justfits" }, "highvalue");
    assert.equal(order.total, 20000);
    assert.equal(itemAsks().length - before, 20);
  } finally {
    matchingIds = [4242, 4243];
  }
});

test("skins: people asking for the same price sort at once share one answer", async () => {
  const before = listReads;
  await Promise.all([1, 2, 3].map(() => hostItems.getValueOrder({ search: "shared" }, "lowvalue")));
  assert.equal(listReads - before, 1);
});

test("skins: a refusal part way stops asking, and no half-priced order is shown", async () => {
  matchingIds = Array.from({ length: 5000 }, (_, i) => i + 500001);
  hostDown = true;
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const before = hostRequests.length;
    assert.equal(await hostItems.getValueOrder({ search: "refused" }, "highvalue"), null);
    assert.ok(hostRequests.length - before <= 1, "one failed question, not five");
  } finally {
    console.warn = realWarn;
    matchingIds = [4242, 4243];
  }
});

test("skins: no price sort note on an ordinary list", async () => {
  const { body } = await get("/api/skins");
  assert.equal(body.valueSortLimit, null);
});

// ---- money -------------------------------------------------------------------

test("fx rates: the launcher's own rates for the launcher's currencies", async () => {
  const { body } = await get("/api/fx-rates");
  assert.equal(body.source, "launcher");
  assert.equal(body.rates.GBP, 0.8);
  assert.ok(body.launcherCodes.includes("GBP"));
  assert.equal(body.rates.BRL, 5.1, "a currency the launcher does not offer keeps its live rate");
});
