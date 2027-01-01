"use strict";

// Pictures: the host's saved address first, then Steam, then the stand-in.
// Everything here is made up; no database and no Steam is asked.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const lib = (name) => require.resolve("../server/lib/" + name);
const id = (n) => "7656119800000" + String(1000 + n);
const NEW = "https://avatars.steamstatic.com/abc_full.jpg";
const OLD = "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/ab/abc_full.jpg";
const LIVE = "https://avatars.steamstatic.com/live_full.jpg";
const realError = console.error;

let steamApi, db, adminDb, pictures, card, asked, saved, logged;

beforeEach(() => {
  for (const f of ["steamApi", "playerPicturesDb", "playerPictures", "playerCard", "adminDb"]) delete require.cache[lib(f)];
  steamApi = require(lib("steamApi"));
  db = require(lib("playerPicturesDb"));
  adminDb = require(lib("adminDb"));
  asked = { steam: [], db: 0, options: [] };
  saved = [];
  logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  db.getSavedPictures = async () => { asked.db += 1; return saved; };
  adminDb.searchPlayers = async (steamId) => [{ steamId, personaName: "Our name" }];
  steamApi.getPlayerSummaries = async (ids) => {
    asked.steam.push(...ids);
    return new Map(ids.map((i) => [i, { steamId: i, personaName: "Steam name", avatarUrl: LIVE }]));
  };
  steamApi.getPlayerSummary = async (steamId, options) => {
    asked.options.push(options);
    return { steamId, personaName: "Steam name", avatarUrl: LIVE, profileUrl: "p", countryCode: "GB" };
  };
  pictures = require(lib("playerPictures"));
  card = require(lib("playerCard"));
});
afterEach(() => { console.error = realError; });

test("a saved picture is used, and Steam is asked only for players without one", async () => {
  saved = [{ steamId: id(1), avatarUrl: NEW }, { steamId: id(2), avatarUrl: OLD }];
  const got = await pictures.getPictures([id(1), id(2), id(3), id(1)]);
  assert.equal(got.get(id(1)).avatarUrl, NEW);
  assert.equal(got.get(id(2)).avatarUrl, OLD);
  assert.equal(got.get(id(3)).avatarUrl, LIVE);
  assert.deepEqual(asked.steam, [id(3)]);
});

test("before the column exists every picture comes from Steam, the database rests, and it is logged once", async () => {
  db.getSavedPictures = async () => { asked.db += 1; throw new Error("Unknown column 'steam_avatar_url' in 'SELECT'"); };
  for (let i = 0; i < 3; i++) assert.equal((await pictures.getPictures([id(1)])).get(id(1)).avatarUrl, LIVE);
  assert.equal(asked.db, 1);
  assert.equal(logged.length, 1);
});

test("a slow database does not hold the page", async () => {
  db.getSavedPictures = () => new Promise(() => {});
  const start = Date.now();
  assert.equal((await pictures.getPictures([id(1)])).get(id(1)).avatarUrl, LIVE);
  assert.ok(Date.now() - start < 2500);
});

test("a saved address that is not a Steam picture is never used", async () => {
  const bad = [
    "http://avatars.steamstatic.com/a.jpg", "https://steamstatic.com.evil.example/a.jpg", "javascript:alert(1)",
    "https://other.akamaihd.net/steamcommunity/public/images/avatars/a.jpg", "https://steamcdn-a.akamaihd.net/other/a.jpg",
    "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/../../../../x.jpg",
    "https://steamcdn-a.akamaihd.net.evil.example/steamcommunity/public/images/avatars/a.jpg"
  ];
  saved = bad.map((avatarUrl, i) => ({ steamId: id(i), avatarUrl }));
  const got = await pictures.getPictures(bad.map((_, i) => id(i)));
  for (const [, p] of got) assert.equal(p.avatarUrl, LIVE);
});

test("the older Steam picture server passes the same check as the newer ones", () => {
  assert.equal(steamApi.steamPicture(OLD), OLD);
  assert.equal(steamApi.steamPicture(NEW), NEW);
});

test("one player's card: saved picture, our name, country from Steam's quick lookup, no public page", async () => {
  saved = [{ steamId: id(1), avatarUrl: OLD }];
  const got = await card.getPlayerCard(id(1));
  assert.deepEqual([got.avatarUrl, got.personaName, got.countryCode], [OLD, "Our name", "GB"]);
  assert.deepEqual(asked.options, [{ pages: false }]);
  await card.getPlayerCard(id(2));
  assert.deepEqual(asked.options[1], { pages: true });
});

test("the page rules allow the older picture folder and no wider address on that network", () => {
  const code = require("fs").readFileSync(require.resolve("../server/index.js"), "utf8");
  const line = code.match(/imgSrc: \[(.*)\]/)[1];
  assert.ok(line.includes('"https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/"'));
  assert.equal(line.split("akamai").length, 2);
});
