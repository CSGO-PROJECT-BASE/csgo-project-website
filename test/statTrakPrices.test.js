"use strict";

// StatTrak at market prices (20 Dec 2026, the owner). The website must give the
// same value as the launcher for the same item. The expected numbers in
// fixtures/launcher-prices-20dec2026.json were made by the launcher's own
// pricing code (src/inventory_pricing.cpp, update after 2.4.6) from the same
// price sheet, for items picked to cover every case: a StatTrak with its own
// row, a StatTrak row below the normal price, guns and knives without a
// StatTrak row, vanilla knives, Doppler phases, gloves, souvenirs, pattern
// items and the new CS2 cases.

const test = require("node:test");
const assert = require("node:assert/strict");
const itemPricing = require("../server/lib/itemPricing");
const priceSheet = require("../server/lib/priceSheet");
const SHEET = require("../server/data/price-sheet.json");
const LAUNCHER = require("./fixtures/launcher-prices-20dec2026.json");

function websiteCents(item) {
  return itemPricing.computeSortValueCents({
    displayName: item.name,
    rarity: item.knife ? "gold" : "covert",
    floatValue: item.float || null,
    defIndex: 0,
    paintKit: item.paintKit,
    paintSeed: item.seed,
    itemId: item.itemId,
    statTrak: item.statTrak,
    souvenir: item.souvenir,
    tournamentEventId: 0,
    stickerDefs: []
  });
}

test("the website gives the launcher's value for every sample item", () => {
  const different = LAUNCHER.filter((item) => (websiteCents(item) || 0) !== item.launcherCents)
    .map((item) => `${item.case}: ${item.name} website ${websiteCents(item)} launcher ${item.launcherCents}`);
  assert.deepEqual(different, []);
});

test("the samples cover every kind of item", () => {
  const cases = new Set(LAUNCHER.map((item) => item.case));
  for (const kind of ["gun, own StatTrak row", "StatTrak row below normal", "gun, no StatTrak row",
    "knife, no StatTrak row", "knife, own StatTrak row", "Doppler, StatTrak", "gloves with a stray count",
    "souvenir", "vanilla knife, StatTrak", "pattern item, StatTrak", "case"]) {
    assert.ok(cases.has(kind), kind);
  }
});

const ST = "StatTrak\u2122 ";

test("a StatTrak row below the normal price is lifted to the normal price", () => {
  const below = LAUNCHER.filter((item) => item.case === "StatTrak row below normal");
  assert.ok(below.length > 0);
  for (const item of below) {
    const wear = ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"][
      [0.07, 0.15, 0.38, 0.45, 1].findIndex((top) => item.float < top)];
    const star = item.knife ? "\u2605 " : "";
    const normal = SHEET[`${star}${item.name} (${wear})`];
    assert.ok(SHEET[`${star}${ST}${item.name} (${wear})`] < normal, item.name);
    assert.equal(websiteCents(item), normal, item.name);
  }
});

test("without a StatTrak row: a gun is normal x1.50, a knife normal x1.35", () => {
  const item = { displayName: "Karambit | Slaughter", rarity: "gold", wear: "Factory New", statTrak: true };
  assert.equal(priceSheet.statTrakKeyFor(item), "\u2605 StatTrak\u2122 Karambit | Slaughter (Factory New)");
  assert.equal(priceSheet.statTrakCents({ ...item, displayName: "No Such | Knife" }, 50000), 67500);
  assert.equal(priceSheet.statTrakCents({ displayName: "No Such | Gun", rarity: "covert", wear: "Factory New", statTrak: true }, 1000), 1500);
  assert.equal(priceSheet.statTrakCents({ displayName: "No Such | Gun", rarity: "covert", wear: "Factory New", statTrak: true }, 0), 0);
});

test("gloves, souvenirs, cases and Doppler phases have no StatTrak row of their own", () => {
  assert.equal(priceSheet.statTrakPriced({ displayName: "Sport Gloves | Vice", wear: "Field-Tested", statTrak: true }), false);
  assert.equal(priceSheet.statTrakPriced({ displayName: "AWP | Asiimov", wear: "Field-Tested", statTrak: true, souvenir: true }), false);
  assert.equal(priceSheet.statTrakPriced({ displayName: "Genesis Case", wear: null, statTrak: true }), false);
  assert.equal(priceSheet.statTrakKeyFor({ displayName: "Karambit | Doppler (Phase 2)", rarity: "gold", wear: "Factory New", statTrak: true }), null);
});

test("the new CS2 cases have their real names and prices", () => {
  assert.equal(SHEET["Genesis Case"], 7);
  assert.equal(SHEET["Dead Hand Case"], 73);
  assert.equal(SHEET["Kilowatt Case"], 14);
  assert.equal(SHEET["Fever Case"], 53);
  assert.equal(SHEET["Sealed Genesis Terminal"], undefined); // one row each, under the new name
  // Items still stored under the old terminal names keep a price.
  assert.equal(priceSheet.priceForItem({ displayName: "Sealed Genesis Terminal", wear: null }), 7);
  assert.equal(priceSheet.priceForItem({ displayName: "Sealed Dead Hand Terminal", wear: null }), 73);
  assert.equal(itemPricing.computeSortValueCents({ displayName: "Sealed Dead Hand Terminal", rarity: "common",
    floatValue: null, statTrak: false, souvenir: false, stickerDefs: [] }), 73);
  const images = require("../server/data/other-item-images.json").byName;
  assert.ok(images["Genesis Case"] && images["Dead Hand Case"]);
});

test("every StatTrak row in the sheet is spelled the way the website looks it up", () => {
  const rows = Object.keys(SHEET).filter((key) => key.includes(ST) && key.includes(" | "));
  assert.ok(rows.length > 4000, `${rows.length} StatTrak rows`);
  for (const key of rows) {
    const knife = key.startsWith("\u2605 ");
    const rest = key.slice(knife ? 2 : 0).slice(ST.length);
    const wear = rest.match(/ \((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/);
    const name = wear ? rest.slice(0, -wear[0].length) : rest;
    assert.equal(priceSheet.statTrakKeyFor({ displayName: name, rarity: knife ? "gold" : "covert",
      wear: wear ? wear[1] : "Field-Tested", statTrak: true }), wear || !knife ? key : `\u2605 ${ST}${name}`, key);
  }
});
