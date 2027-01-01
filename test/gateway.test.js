// Tests of the door other programs use to ask the website for answers: only
// with the right token, only for a Steam ID, and read only.

"use strict";


const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = process.env.NODE_ENV || "test";
for (const key of [
  "WHITELIST_DB_HOST",
  "WHITELIST_DB_USER",
  "WHITELIST_DB_NAME",
  "WRITE_DB_HOST",
  "WRITE_DB_USER",
  "WRITE_DB_NAME",
  "SESSION_DB_HOST",
  "SESSION_DB_USER",
  "SESSION_DB_NAME",
  "SESSION_STORE"
]) {
  process.env[key] = "";
}
const TOKEN = "gateway-test-token-xxxxx-0123456789abcdef0123456789";
process.env.GATEWAY_TOKEN = TOKEN;

const ALLOWED = "76561198000000101";
const NOT_ALLOWED = "76561198000000999";

// Stand-ins for the database, set before the routes are loaded.
const whitelistDb = require("../server/lib/whitelistDb");
whitelistDb.isWhitelisted = async (steamId) => steamId === ALLOWED;
whitelistDb.getAccessStatus = async (steamId) => (steamId === ALLOWED ? "allowed" : "no_access");
const skinsDb = require("../server/lib/skinsDb");
const seen = {};
skinsDb.listItems = async (filters) => {
  seen.skins = filters;
  return {
    items: [
      {
        item_id: 42,
        display_name: "AK-47 | Redline",
        def_index: 7,
        paint_kit: 282,
        paint_kit_override: 0,
        float_value: 0.1873,
        paint_seed: 412,
        rarity: "classified",
        collection_name: "The Phoenix Collection",
        stattrak_count: -1,
        souvenir: 0,
        nametag: null,
        tournament_event_id: 0,
        origin: "case",
        created_at: "2026-10-01T12:00:00.000Z",
        owner_steam_id: ALLOWED,
        persona_name: "DemoAce",
        stickers: []
      }
    ],
    total: 1,
    page: 1,
    perPage: 50
  };
};
skinsDb.listCollections = async () => ["The Phoenix Collection"];
const exchangeDb = require("../server/lib/exchangeDb");
exchangeDb.getDefinitionOwnership = async (definitionId) =>
  definitionId === 5
    ? {
        displayName: "AK-47 | Redline",
        hasFloat: true,
        total: 1,
        byWear: { FN: 0, MW: 0, FT: 1, WW: 0, BS: 0 },
        truncated: false,
        rows: [{ item_id: 42, float_value: 0.1873, paint_seed: 412, stattrak_count: -1, souvenir: 0, owner_steam_id: ALLOWED, persona_name: "DemoAce", stickers: [] }]
      }
    : null;
const steamApi = require("../server/lib/steamApi");
steamApi.getPlayerSummaries = async () => new Map();
// Prices come from the community host (server/lib/hostItems.js, 11 Nov
// 2026); none here, so the page shows its items with no prices.
const hostItems = require("../server/lib/hostItems");
hostItems.getItems = async () => ({ ok: true, items: {}, stale: false, pricesAvailable: true });

const app = require("../server/index.js");

let server;
let baseUrl;

test.before(() => {
  server = http.createServer(app);
  server.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
});

function ask(path, { token = TOKEN, steamId = ALLOWED, method = "GET" } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (steamId) headers["X-CS-Steam-Id"] = steamId;
  return fetch(baseUrl + path, { method, headers, redirect: "manual" });
}

test("gateway: no token, no way in", async () => {
  const res = await ask("/api/gateway/skins", { token: null });
  assert.equal(res.status, 401);
});

test("gateway: a wrong token is refused", async () => {
  const res = await ask("/api/gateway/skins", { token: "x".repeat(TOKEN.length) });
  assert.equal(res.status, 401);
});

test("gateway: the player must be a Steam ID", async () => {
  const res = await ask("/api/gateway/skins", { steamId: "12345" });
  assert.equal(res.status, 400);
});

test("gateway: read only", async () => {
  const res = await ask("/api/gateway/skins", { method: "POST" });
  assert.equal(res.status, 405);
});

test("gateway: the website's own Skins Database answer, with no cookie", async () => {
  const res = await ask("/api/gateway/skins?search=redline&sort=lowfloat&perPage=25&statTrak=true");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("set-cookie"), null);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].displayName, "AK-47 | Redline");
  assert.equal(body.items[0].wearAbbr, "FT");
  assert.equal(body.items[0].owner.steamId, ALLOWED);
  assert.equal(seen.skins.search, "redline");
  assert.equal(seen.skins.perPage, 25);
  assert.equal(seen.skins.statTrak, true);
});

test("gateway: filter lists come through too", async () => {
  const res = await ask("/api/gateway/skins/collections");
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).collections, ["The Phoenix Collection"]);
});

test("gateway: the Exchange's current owners", async () => {
  const res = await ask("/api/gateway/exchange/definitions/5/owners");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.owners.length, 1);
  assert.equal(body.byWear.FT, 1);
  assert.equal((await ask("/api/gateway/exchange/definitions/6/owners")).status, 404);
});

test("gateway: a player not on the whitelist sees nothing", async () => {
  const res = await ask("/api/gateway/skins", { steamId: NOT_ALLOWED });
  assert.equal(res.status, 403);
});

test("gateway: nothing else on the site is reachable through it", async () => {
  for (const path of ["/api/gateway/inventory", "/api/gateway/admin/summary"]) {
    const res = await ask(path);
    assert.equal(res.status, 404, `${path} answered ${res.status}`);
  }
  // Sent exactly as written (fetch would tidy the dots away first).
  const raw = await new Promise((resolve, reject) => {
    const req = http.request(
      `${baseUrl}/api/gateway/../admin/summary`,
      { method: "GET", path: "/api/gateway/../admin/summary", headers: { Authorization: `Bearer ${TOKEN}`, "X-CS-Steam-Id": ALLOWED } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(raw, 404);
});

test("gateway: the token does not open the website's own routes", async () => {
  const res = await ask("/api/skins");
  assert.equal(res.status, 401);
});

test("gateway: off when no token is set on the website", async () => {
  const saved = process.env.GATEWAY_TOKEN;
  process.env.GATEWAY_TOKEN = "";
  try {
    const res = await ask("/api/gateway/skins", { token: "" + saved });
    assert.equal(res.status, 401);
  } finally {
    process.env.GATEWAY_TOKEN = saved;
  }
});
