// Pictures and names from Steam. Fails when several test runs go at once.

"use strict";

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

// Steam names and pictures (23 Dec 2026). A stand-in answers for Steam:
// nothing here leaves this PC, and every player and key is made up.
const FILE = require.resolve("../server/lib/steamApi");
const KEY = "MADEUPKEY0123456789";
const id = (n) => "7656119800000" + String(1000 + n);
const PIC = "https://avatars.steamstatic.com/abc_full.jpg";

let steam;
let lookup;
let page;
let asked;
let logged;
let atOnce;
let mostAtOnce;
let shift;
let timers;
const real = { setTimeout: global.setTimeout, fetch: global.fetch, now: Date.now, error: console.error, key: process.env.STEAM_API_KEY };

const pageXml = (name, pic) =>
  `<?xml version="1.0"?><profile><steamID><![CDATA[${name}]]></steamID><avatarFull><![CDATA[${pic}]]></avatarFull></profile>`;

beforeEach(() => {
  delete require.cache[FILE];
  steam = require(FILE);
  process.env.STEAM_API_KEY = KEY;
  asked = { lookup: 0, page: 0 };
  logged = [];
  atOnce = 0;
  mostAtOnce = 0;
  shift = 0;
  timers = [];
  global.setTimeout = (...args) => {
    const timer = real.setTimeout(...args);
    timers.push(timer);
    return timer;
  };
  Date.now = () => real.now() + shift;
  console.error = (...args) => logged.push(require("util").format(...args));
  lookup = (ids) => Response.json({ response: { players: ids.map((i) => ({ steamid: i, personaname: "Key " + i.slice(-4), avatarfull: PIC })) } });
  page = (i) => new Response(pageXml("Page " + i.slice(-4), PIC));
  global.fetch = async (address) => {
    const url = new URL(address);
    if (url.hostname === "api.steampowered.com") {
      asked.lookup += 1;
      return lookup(url.searchParams.get("steamids").split(","));
    }
    assert.equal(url.hostname, "steamcommunity.com");
    asked.page += 1;
    atOnce += 1;
    mostAtOnce = Math.max(mostAtOnce, atOnce);
    try {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return await page(url.pathname.split("/")[2]);
    } finally {
      atOnce -= 1;
    }
  };
});

afterEach(async () => {
  // A long list leaves players waiting for their turn. Their timer must not go
  // off in a later test, where its questions would be counted as that test's.
  await new Promise((resolve) => real.setTimeout(resolve, 20));
  for (const timer of timers) clearTimeout(timer);
  global.setTimeout = real.setTimeout;
  global.fetch = real.fetch;
  Date.now = real.now;
  console.error = real.error;
  if (real.key === undefined) delete process.env.STEAM_API_KEY;
  else process.env.STEAM_API_KEY = real.key;
});

const refused = () => new Response("Forbidden", { status: 403 });

test("when Steam's lookup answers, the public pages are never asked", async () => {
  const got = await steam.getPlayerSummaries([id(1), id(2)]);
  assert.equal(got.get(id(1)).personaName, "Key 1001");
  assert.equal(got.get(id(2)).avatarUrl, PIC);
  assert.deepEqual(asked, { lookup: 1, page: 0 });
});

test("a refused, missing or broken lookup still gives a name and picture from the public page", async () => {
  const ways = [refused, () => new Response("", { status: 429 }), () => Response.json({ response: { players: [] } }), () => new Response("<html>"), () => { throw new TypeError("fetch failed"); }];
  for (const [n, way] of ways.entries()) {
    lookup = way;
    shift += 2 * 60 * 1000;
    const got = await steam.getPlayerSummary(id(n));
    assert.equal(got.personaName, "Page " + (1000 + n));
    assert.equal(got.avatarUrl, PIC);
  }
  delete process.env.STEAM_API_KEY;
  shift += 2 * 60 * 1000;
  assert.equal((await steam.getPlayerSummary(id(50))).personaName, "Page 1050");
});

test("after a failed lookup it is left alone for a minute, then comes back by itself", async () => {
  const working = lookup;
  lookup = refused;
  await steam.getPlayerSummary(id(1));
  await steam.getPlayerSummary(id(2));
  assert.equal(asked.lookup, 1);
  lookup = working;
  shift += 6 * 60 * 1000;
  assert.equal((await steam.getPlayerSummary(id(1))).personaName, "Key 1001");
});

test("the last known name and picture are kept when everything fails", async () => {
  await steam.getPlayerSummary(id(1));
  lookup = refused;
  page = refused;
  shift += 30 * 60 * 60 * 1000;
  assert.equal((await steam.getPlayerSummary(id(1))).personaName, "Key 1001");
});

test("nothing known: a list answers without that player, one player throws as before", async () => {
  lookup = refused;
  page = () => new Response("", { status: 500 });
  assert.equal((await steam.getPlayerSummaries([id(1)])).size, 0);
  await assert.rejects(steam.getPlayerSummary(id(1)));
  assert.equal(asked.page, 1, "a page that failed is not asked again straight away");
  shift += 11 * 60 * 1000;
  await steam.getPlayerSummaries([id(1)]);
  assert.equal(asked.page, 2);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

test("200 players do not hold the page up, and Steam is asked very gently", async () => {
  lookup = refused;
  const order = [];
  const answer = page;
  page = (i) => { order.push(i); return answer(i); };
  const everyone = Array.from({ length: 200 }, (_, n) => id(n));
  const from = real.now();
  const got = await steam.getPlayerSummaries(everyone);
  assert.ok(real.now() - from < 2200, "waited " + (real.now() - from) + " ms");
  // The top of the list first, and one quick question kept back.
  assert.deepEqual(order, everyone.slice(0, 4));
  assert.equal(got.size, 4);
  assert.ok(mostAtOnce <= 2, "at once: " + mostAtOnce);
  // Your own picture goes ahead of the 196 still waiting, straight away.
  assert.equal((await steam.getPlayerSummary(id(900))).avatarUrl, PIC);
  assert.equal(order.length, 5);
});

test("after the first five it is one question every 3 seconds", async () => {
  lookup = refused;
  await steam.getPlayerSummaries(Array.from({ length: 50 }, (_, n) => id(n)));
  const first = asked.page;
  shift += 30 * 1000;
  await steam.getPlayerSummaries([id(900)]); // wakes the queue
  await tick();
  assert.ok(asked.page - first <= 6, "asked " + (asked.page - first) + " more");
  assert.ok(mostAtOnce <= 2);
});

test("the top of a second list is asked for before the bottom of the first", async () => {
  lookup = refused;
  const order = [];
  const answer = page;
  page = (i) => { order.push(i); return answer(i); };
  const first = steam.getPlayerSummaries(Array.from({ length: 50 }, (_, n) => id(n)));
  await steam.getPlayerSummaries(Array.from({ length: 5 }, (_, n) => id(500 + n)));
  await first;
  assert.ok(order.includes(id(500)), order.join());
});

for (const [what, way] of [["server errors", () => new Response("", { status: 503 })], ["time-outs", () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); }], ["pages that make no sense", () => new Response("<html>")]]) {
  test("five " + what + " in a row and the public pages are left alone for ten minutes", async () => {
    lookup = refused;
    page = way;
    for (let n = 0; n < 9; n++) {
      await steam.getPlayerSummaries([id(n)]);
      shift += 3100;
    }
    assert.equal(asked.page, 5);
    // After the rest, one more failure means another rest.
    shift += 10 * 60 * 1000;
    await steam.getPlayerSummaries([id(20)]);
    await steam.getPlayerSummaries([id(21)]);
    assert.equal(asked.page, 6);
  });
}

test("a good answer in between starts the count again", async () => {
  lookup = refused;
  const good = page;
  for (let n = 0; n < 12; n++) {
    page = n % 4 === 3 ? good : () => new Response("", { status: 500 });
    await steam.getPlayerSummaries([id(n)]);
    shift += 3100;
  }
  assert.equal(asked.page, 12);
});

test("50 visitors at once make one key lookup, not 50", async () => {
  const answer = lookup;
  lookup = async (ids) => { await tick(); return answer(ids); };
  const got = await Promise.all(Array.from({ length: 50 }, () => steam.getPlayerSummaries([id(1), id(2)])));
  assert.equal(asked.lookup, 1);
  assert.ok(got.every((m) => m.size === 2));
  // Someone new as well: only the new player is asked about.
  lookup = async (ids) => { assert.deepEqual(ids, [id(3)]); return answer(ids); };
  await steam.getPlayerSummaries([id(1), id(3)]);
  assert.equal(asked.lookup, 2);
});

test("50 visitors with a lookup that fails still make one", async () => {
  lookup = async () => { await tick(); return refused(); };
  await Promise.all(Array.from({ length: 50 }, () => steam.getPlayerSummaries([id(1)])));
  assert.equal(asked.lookup, 1);
  assert.equal(asked.page, 1);
});

test("a Steam that never answers does not hold a page up", async () => {
  lookup = () => new Promise(() => {});
  const from = real.now();
  assert.equal((await steam.getPlayerSummaries([id(1), id(2), id(3)])).size, 0);
  assert.ok(real.now() - from < 2200);
});

test("when Steam says too many, the public pages are left alone for ten minutes", async () => {
  lookup = refused;
  page = () => new Response("", { status: 429 });
  await steam.getPlayerSummaries(Array.from({ length: 50 }, (_, n) => id(n)));
  const before = asked.page;
  assert.ok(before <= 2);
  await steam.getPlayerSummaries([id(70)]);
  assert.equal(asked.page, before);
});

test("only Steam's own picture addresses are used, and names are plain text", async () => {
  lookup = refused;
  const bad = ["http://avatars.steamstatic.com/a.jpg", "https://evil.example/a.jpg", "https://steamstatic.com.evil.example/a.jpg", "https://evilsteamstatic.com/a.jpg", "javascript:alert(1)", "https://a@b.steamstatic.com/x.jpg", ""];
  for (const [n, pic] of bad.entries()) {
    shift += 3100;
    page = () => new Response(pageXml("Bad" + String.fromCharCode(7, 10) + " <b>name</b> " + "x".repeat(200), pic));
    const got = await steam.getPlayerSummary(id(n));
    assert.equal(got.avatarUrl, null, pic);
    assert.equal(got.personaName.length, 64);
    assert.ok(got.personaName.startsWith("Bad <b>name</b>"));
  }
  shift += 3100;
  page = () => new Response(pageXml("Снежный барс 雪豹", "https://avatars.fastly.steamstatic.com/a_full.jpg"));
  const good = await steam.getPlayerSummary(id(80));
  assert.equal(good.personaName, "Снежный барс 雪豹");
  assert.equal(good.avatarUrl, "https://avatars.fastly.steamstatic.com/a_full.jpg");
});

test("the log gives the reason once in a while and never the key", async () => {
  const leaky = Object.assign(new TypeError("failed https://api.steampowered.com/?key=" + KEY), { cause: { code: "ECONNREFUSED", message: KEY } });
  const ways = [refused, () => { throw leaky; }, () => new Response("not json " + KEY), () => { throw new Error(KEY); }];
  const reasons = [/status 403/, /ECONNREFUSED/, /could not be read/, /could not be read/];
  for (const [n, way] of ways.entries()) {
    lookup = way;
    logged = [];
    shift += 11 * 60 * 1000;
    await steam.getPlayerSummary(id(n));
    shift += 2 * 60 * 1000;
    await steam.getPlayerSummary(id(n + 100));
    assert.equal(logged.length, 1);
    assert.match(logged[0], reasons[n]);
    assert.ok(!logged.join().includes(KEY) && !/https?:/.test(logged.join()));
  }
});

// ---- whose name is shown: ours first, Steam's only when we have none ----

const lib = (rel) => require.resolve(path.join("..", "server", rel));
function inject(rel, exports) {
  require.cache[lib(rel)] = { id: lib(rel), filename: lib(rel), loaded: true, exports };
}

function cardWith(steamAnswer, dbAnswer) {
  inject("lib/steamApi", { getPlayerSummary: steamAnswer });
  inject("lib/adminDb", { searchPlayers: dbAnswer });
  delete require.cache[lib("lib/playerCard")];
  return require("../server/lib/playerCard").getPlayerCard(id(1));
}

test("one player: our name wins, Steam gives the picture, and either can fail", async () => {
  const down = async () => { throw new Error("no"); };
  const fromSteam = async () => ({ steamId: id(1), personaName: "From Steam", avatarUrl: PIC });
  const inDb = async (q) => [{ steamId: id(2), personaName: "Someone else" }, { steamId: q, personaName: "Known here" }];
  assert.deepEqual(await cardWith(fromSteam, inDb), { steamId: id(1), personaName: "Known here", avatarUrl: PIC });
  assert.equal((await cardWith(down, inDb)).personaName, "Known here");
  for (const none of [down, async () => [], async () => [{ steamId: id(1), personaName: null }]]) {
    assert.equal((await cardWith(fromSteam, none)).personaName, "From Steam");
  }
  assert.deepEqual(await cardWith(down, down), { steamId: id(1), personaName: null, avatarUrl: null, profileUrl: null, countryCode: null });
});

test("every list shows our name first, and Steam's only when we have none", async () => {
  const express = require("express");
  const pass = (req, res, next) => { req.session = { steamId: id(1) }; next(); };
  inject("lib/authMiddleware", { requireAuthApi: pass, requireWhitelistApi: pass, requireAdminApi: pass, requireAuth: pass, requireWhitelist: pass, requireAdmin: pass });
  inject("lib/steamApi", {
    getPlayerSummary: async (i) => ({ steamId: i, personaName: "Steam name", avatarUrl: PIC }),
    getPlayerSummaries: async (ids) => new Map(ids.map((i) => [i, { steamId: i, personaName: "Steam name", avatarUrl: PIC }]))
  });
  const two = [{ steamId: id(2), personaName: "Ours" }, { steamId: id(3), personaName: null }];
  // Loaded fresh, so it uses the stand-in for Steam above.
  delete require.cache[lib("lib/playerPictures")];
  inject("lib/playerPicturesDb", { getSavedPictures: async () => [] });
  inject("lib/friendsDb", { listFriendLinks: async () => two, searchPlayers: async () => two });
  inject("lib/chatDb", { listConversations: async () => two });
  inject("lib/eloDb", { getLeaderboard: async () => two });
  inject("lib/exchangeDb", { getDefinitionOwnership: async () => ({ rows: two.map((p) => ({ owner_steam_id: p.steamId, persona_name: p.personaName })) }) });
  inject("lib/skinsDb", { getItemHistory: async () => ({ history: two.map((p) => ({ new_owner: p.steamId, new_owner_name: p.personaName, previous_owner: p.steamId, previous_owner_name: p.personaName })), lastSale: null }) });
  const app = express();
  for (const name of ["friends", "chat", "stats", "exchange", "skins"]) {
    delete require.cache[lib("routes/" + name)];
    app.use("/" + name, require("../server/routes/" + name));
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const get = async (p) => (await real.fetch("http://127.0.0.1:" + server.address().port + p)).json();
    const names = {
      friends: (await get("/friends")).friends.map((p) => p.personaName),
      search: (await get("/friends/search?q=o")).players.map((p) => p.personaName),
      chat: (await get("/chat/conversations")).conversations.map((p) => p.personaName),
      leaderboard: (await get("/stats/leaderboard")).players.map((p) => p.personaName),
      owners: (await get("/exchange/definitions/1/owners")).owners.map((o) => o.owner.personaName),
      history: (await get("/skins/1/history")).history.map((h) => h.newOwner.personaName),
      before: (await get("/skins/1/history")).history.map((h) => h.previousOwner.personaName)
    };
    for (const [where, got] of Object.entries(names)) assert.deepEqual(got, ["Ours", "Steam name"], where);
  } finally {
    server.close();
  }
});
