"use strict";

// Frontend coverage for js/inventory.js - priority #5. Unlike csdb.js/
// exchange.js, this page loads the whole inventory once and does every
// filter/sort/search entirely client-side (no re-fetch per filter change),
// so the risk here is different: matchesCategory's category rules, and -
// distinctively - three DIFFERENT empty/error states (401 session-expired,
// 403 private inventory, and a generic load failure) that must not collapse
// into one another (js/inventory.js's own DOMContentLoaded catch block is
// explicit about telling these apart).

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const INVENTORY_HTML = `<!doctype html><html><body>
  <a id="inventoryOwnerAvatarLink" href="/pages/profile.html"><img alt="" hidden></a>
  <p id="inventoryLabel">Inventory</p>
  <h1 id="inventoryOwnerName">Loading…</h1>
  <span id="inventoryCount">-</span>
  <button id="inventoryCurrencyTrigger"></button>
  <ul id="inventoryCurrencyList" hidden></ul>
  <span id="inventoryValue">-</span>
  <span id="inventoryCurrencyCode">USD</span>
  <input type="search" id="inventorySearch" />
  <select id="inventoryCategory">
    <option value="all">All</option>
    <option value="container">Containers</option>
    <option value="weapon">Weapons</option>
    <option value="sticker">Stickers</option>
    <option value="knife">Knives</option>
  </select>
  <select id="inventorySort">
    <option value="newid">Newest</option>
    <option value="lowfloat">Float: Low to High</option>
    <option value="highfloat">Float: High to Low</option>
    <option value="priceHigh">Price: High to Low</option>
    <option value="priceLow">Price: Low to High</option>
  </select>
  <section id="inventoryGrid"></section>
  <div id="inventoryLoadMoreSentinel" hidden></div>
  <p id="inventoryEmptyState" hidden><span class="empty-state-title"></span><span class="empty-state-body"></span></p>
  <div id="inventoryDetail" hidden><div class="modal-panel"><button id="inventoryDetailClose"></button><div id="inventoryDetailContent"></div></div></div>
</body></html>`;

function itemFixture(overrides) {
  return Object.assign(
    {
      itemId: 1,
      itemType: "Skin",
      weapon: "AK-47",
      skin: "Redline",
      displayName: "AK-47 | Redline",
      image: "https://cdn/ak47.png",
      rarity: "classified",
      float: 0.21,
      wear: "Field-Tested",
      price: 12.5,
      statTrak: false,
      souvenir: false,
      stickers: []
    },
    overrides
  );
}

function makeFetchMock(scenario) {
  return async function fetchMock(url) {
    const urlStr = String(url);
    if (urlStr.startsWith("/api/inventory")) {
      if (scenario.inventoryError) {
        return { ok: false, status: scenario.inventoryError, json: async () => ({ error: "error" }) };
      }
      return { ok: true, json: async () => ({ items: scenario.items || [], total: (scenario.items || []).length }) };
    }
    if (urlStr.startsWith("/api/fx-rates")) return { ok: true, json: async () => ({ rates: {}, fetchedAt: null, stale: true, source: "none" }) };
    if (urlStr.startsWith("/api/stats/me")) return { ok: true, json: async () => ({ personaName: "Me", avatarUrl: null }) };
    throw new Error("unmocked fetch: " + urlStr);
  };
}

function baseScenario(overrides) {
  return Object.assign({ currentUserSteamId: "76561198000000001", items: [], inventoryError: null }, overrides);
}

async function setupInventory(scenario) {
  const window = await loadClientScript(["util.js", "inventory.js"], {
    html: INVENTORY_HTML,
    fetch: makeFetchMock(scenario),
    stub(win) {
      win.CSAuth = { getCurrentUser: async () => ({ steamId: scenario.currentUserSteamId, personaName: "Me" }) };
    }
  });
  await flush();
  await flush();
  return { window };
}

test("renders one tile per owned item and the correct item count", async () => {
  const scenario = baseScenario({ items: [itemFixture({ itemId: 1 }), itemFixture({ itemId: 2, weapon: "M4A4", skin: "Howl" })] });
  const { window } = await setupInventory(scenario);
  assert.equal(window.document.querySelectorAll(".inventory-tile").length, 2);
  assert.equal(window.document.getElementById("inventoryCount").textContent, "2");
});

test("the category filter narrows to only that category's items (weapons vs knives vs stickers vs containers)", async () => {
  const scenario = baseScenario({
    items: [
      itemFixture({ itemId: 1, itemType: "Skin", weapon: "AK-47" }),
      itemFixture({ itemId: 2, itemType: "Skin", weapon: "Karambit" }),
      itemFixture({ itemId: 3, itemType: "Sticker", weapon: null, skin: null, displayName: "Sticker | Katowice 2014" }),
      itemFixture({ itemId: 4, itemType: "Case", weapon: null, skin: null, displayName: "Chroma Case" })
    ]
  });
  const { window } = await setupInventory(scenario);
  const categorySelect = window.document.getElementById("inventoryCategory");

  categorySelect.value = "knife";
  categorySelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(window.document.querySelectorAll(".inventory-tile").length, 1);
  assert.match(window.document.getElementById("inventoryGrid").textContent, /Karambit/);

  categorySelect.value = "sticker";
  categorySelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(window.document.querySelectorAll(".inventory-tile").length, 1);
  assert.match(window.document.getElementById("inventoryGrid").textContent, /Katowice/);

  categorySelect.value = "container";
  categorySelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.match(window.document.getElementById("inventoryGrid").textContent, /Chroma Case/);
});

test("the search box filters by display name, case-insensitively, without a server round trip", async () => {
  const scenario = baseScenario({
    items: [itemFixture({ itemId: 1, displayName: "AK-47 | Redline" }), itemFixture({ itemId: 2, displayName: "M4A4 | Howl" })]
  });
  const { window } = await setupInventory(scenario);
  const search = window.document.getElementById("inventorySearch");
  search.value = "redline";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));

  assert.equal(window.document.querySelectorAll(".inventory-tile").length, 1);
  assert.match(window.document.getElementById("inventoryGrid").textContent, /Redline/);
});

test("sorting by price puts the highest-value item first", async () => {
  const scenario = baseScenario({
    items: [itemFixture({ itemId: 1, displayName: "Cheap", price: 1 }), itemFixture({ itemId: 2, displayName: "Expensive", price: 999 })]
  });
  const { window } = await setupInventory(scenario);
  const sortSelect = window.document.getElementById("inventorySort");
  sortSelect.value = "priceHigh";
  sortSelect.dispatchEvent(new window.Event("change", { bubbles: true }));

  const tiles = window.document.querySelectorAll(".inventory-tile");
  assert.match(tiles[0].textContent, /Expensive/);
});

test("items with no float (stickers/cases) don't collide with 0 at the front of a float sort", async () => {
  const scenario = baseScenario({
    items: [
      itemFixture({ itemId: 1, displayName: "Has Float", float: 0.5 }),
      itemFixture({ itemId: 2, displayName: "No Float", float: undefined, itemType: "Case" })
    ]
  });
  const { window } = await setupInventory(scenario);
  const sortSelect = window.document.getElementById("inventorySort");
  sortSelect.value = "lowfloat";
  sortSelect.dispatchEvent(new window.Event("change", { bubbles: true }));

  const tiles = window.document.querySelectorAll(".inventory-tile");
  assert.match(tiles[0].textContent, /Has Float/, "the item that actually has a float must sort before one that doesn't");
});

test("an empty inventory shows the plain 'no items' empty state", async () => {
  const scenario = baseScenario({ items: [] });
  const { window } = await setupInventory(scenario);
  const empty = window.document.getElementById("inventoryEmptyState");
  assert.equal(empty.hidden, false);
  assert.match(empty.querySelector(".empty-state-title").textContent, /No items found/);
});

test("a 401 while loading shows the session-expired state, distinct from a generic failure", async () => {
  const scenario = baseScenario({ inventoryError: 401 });
  const { window } = await setupInventory(scenario);
  const empty = window.document.getElementById("inventoryEmptyState");
  assert.equal(empty.hidden, false);
  assert.match(empty.querySelector(".empty-state-title").textContent, /Session expired/);
});

test("a 403 while loading shows the private-inventory state, distinct from session-expired", async () => {
  const scenario = baseScenario({ inventoryError: 403 });
  const { window } = await setupInventory(scenario);
  const empty = window.document.getElementById("inventoryEmptyState");
  assert.equal(empty.hidden, false);
  assert.match(empty.querySelector(".empty-state-title").textContent, /private/i);
});

test("a generic server failure shows a generic retry-oriented message, not the 401/403 copy", async () => {
  const scenario = baseScenario({ inventoryError: 500 });
  const { window } = await setupInventory(scenario);
  const empty = window.document.getElementById("inventoryEmptyState");
  assert.equal(empty.hidden, false);
  const title = empty.querySelector(".empty-state-title").textContent;
  assert.match(title, /Could not load inventory/);
  assert.ok(!/Session expired|private/i.test(title));
});

test("item names are HTML-escaped in the rendered tile", async () => {
  const scenario = baseScenario({ items: [itemFixture({ displayName: "<img src=x onerror=alert(1)> | Evil" })] });
  const { window } = await setupInventory(scenario);
  const tile = window.document.querySelector(".inventory-tile");
  // Only the item's own legitimate swatch <img> should exist - no injected one.
  assert.equal(tile.querySelectorAll("img").length, 1);
  assert.match(tile.querySelector(".inventory-tile-name").textContent, /<img src=x onerror=alert\(1\)>/);
});
