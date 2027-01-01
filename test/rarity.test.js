"use strict";

// The rarity names (19 Dec 2026). Knives and gloves used to be called
// Contraband and the Howl Consumer, because the website's list had seven
// names for the launcher's eight numbers.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dbPath = require.resolve("../server/lib/db");
let calls = [];
let rows = [];
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params: params || [] });
        if (sql.includes("COUNT(*) AS total")) return [[{ total: rows.length }]];
        if (sql.includes("item_stickers")) return [[]];
        return [rows];
      }
    })
  }
};

const rarity = require("../server/lib/rarity");
const skinsDb = require("../server/lib/skinsDb");
const exchangeDb = require("../server/lib/exchangeDb");
const hostItems = require("../server/lib/hostItems");
const priceSheet = require("../server/lib/priceSheet");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const NAMES = ["consumer", "industrial", "mil-spec", "restricted", "classified", "covert", "gold", "contraband"];

test.beforeEach(() => {
  calls = [];
  rows = [];
});

test("each database number has the launcher's name: 6 is Gold, 7 is Contraband", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(rarity.rarityFromNumber), NAMES);
  assert.equal(rarity.rarityFromNumber(99), "consumer");
});

test("the host's word and the database's number give the same name for every rarity", () => {
  const words = ["Consumer", "Industrial", "Mil-Spec", "Restricted", "Classified", "Covert", "Gold", "Contraband"];
  words.forEach((word, number) => assert.equal(hostItems.raritySlug(word), rarity.rarityFromNumber(number)));
  assert.equal(hostItems.raritySlug("constructor"), "consumer");
});

test("a knife comes out gold and the Howl contraband, on both pages", async () => {
  rows = [
    { item_id: 1, definition_id: 1, display_name: "Karambit | Fade", rarity: 6, item_type: 0 },
    { item_id: 2, definition_id: 2, display_name: "M4A4 | Howl", rarity: 7, item_type: 0 }
  ];
  for (const db of [skinsDb, exchangeDb]) {
    const { items } = await db.listItems({});
    assert.deepEqual(items.map((i) => i.rarity), ["gold", "contraband"]);
  }
});

test("the filters follow: gold is 6, contraband is 7, consumer is 0, and a made-up one finds nothing", async () => {
  for (const db of [skinsDb, exchangeDb]) {
    for (const [name, number] of [["gold", 6], ["contraband", 7], ["consumer", 0], ["nonsense", -1], ["constructor", -1]]) {
      calls = [];
      await db.listItems({ rarity: name });
      const count = calls.find((c) => /COUNT\(/.test(c.sql));
      assert.match(count.sql, /id\.rarity = \?/);
      assert.equal(count.params.at(-1), number, name);
    }
    calls = [];
    await db.listItems({ rarity: "" });
    assert.doesNotMatch(calls[0].sql, /id\.rarity = \?/, "no rarity chosen means any");
  }
});

test("sorting by rarity puts gold on top and the Howl just under it, as the launcher does", async () => {
  rows = [{ item_id: 1, definition_id: 1, display_name: "Karambit | Fade", rarity: 6, item_type: 0 }];
  await exchangeDb.listItems({ sort: "highrarity" });
  assert.ok(calls.some((c) => c.sql.includes("CASE id.rarity WHEN 6 THEN 7 WHEN 7 THEN 6 ELSE id.rarity END) DESC")));
});

test("the star in a price name belongs to knives and gloves only", () => {
  const { prices } = require("../server/data/price-sheet.json");
  const sheet = prices || require("../server/data/price-sheet.json");
  const names = Object.keys(sheet);
  assert.ok(names.some((n) => n.startsWith("\u2605 ")), "the price list marks knives with a star");
  assert.ok(!names.some((n) => n.startsWith("\u2605 M4A4 | Howl")), "and never the Howl");
  assert.equal(typeof priceSheet.priceForItem, "function");
});

test("both filter menus offer every rarity, and every one has a colour and a name", () => {
  const util = read("js/util.js");
  const css = read("css/components.css");
  for (const page of ["views/pages/csdb.ejs", "views/pages/exchange.ejs"]) {
    const html = read(page);
    for (const name of NAMES) assert.ok(html.includes(`<option value="${name}">`), `${page} ${name}`);
  }
  for (const name of NAMES) {
    const key = name.includes("-") ? `'${name}'` : name;
    assert.equal(util.split(`    ${key}: '`).length - 1, 2, `${name} needs a colour and a name`);
    assert.ok(css.includes(`.cs-rarity-opt--${name} {`));
  }
});

test("stickers and patches carry the game's own grade", () => {
  const stickers = require("../server/data/sticker-catalog.json");
  const byName = (n) => Object.values(stickers).find((s) => s.name === n).rarity;
  assert.equal(byName("Sticker | Aces High"), "mil-spec");
  assert.equal(byName("Sticker | Aces High (Holo)"), "restricted");
  assert.equal(byName("Sticker | Lucky 13 (Foil)"), "classified");
  assert.equal(byName("Sticker | device (Gold) | Krakow 2017"), "covert");
  assert.ok(!Object.values(stickers).some((s) => s.rarity === "contraband"));
});
