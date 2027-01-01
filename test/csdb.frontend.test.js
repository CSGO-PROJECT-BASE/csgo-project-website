"use strict";

// Frontend coverage for js/csdb.js (Skins Database) - priority #3. Focused
// on the three things flagged as real risk in the source's own comments:
// server-side pagination/filtering actually reaching the network correctly,
// the three-layer race-condition guard in loadPage() (a slow response for a
// filter change the user already moved past must never overwrite a newer
// one), and the load-failure state (which used to be visually
// indistinguishable from a genuine zero-result search - see renderTable's
// own comment on catalogLoadFailed).

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const CSDB_HTML = `<!doctype html><html><body>
  <input id="searchInput" type="search" />
  <input id="minFloat" type="range" min="0" max="1" step="0.000001" value="0" />
  <input id="maxFloat" type="range" min="0" max="1" step="0.000001" value="1" />
  <input id="minValue" value="0.000000" />
  <input id="maxValue" value="1.000000" />
  <span id="wearRangeError" hidden></span>
  <input type="checkbox" id="statTrak" />
  <input type="checkbox" id="souvenir" />
  <input type="checkbox" id="normal" />
  <input id="patternSeed" />
  <select id="raritySelect"><option value="">Any</option><option value="covert">Covert</option></select>
  <select id="itemTypeSelect"><option value="">Any</option><option value="knife">Knife</option></select>
  <select id="collectionSelect"><option value="">Any</option></select>
  <select id="tournamentSelect"><option value="">Any</option></select>
  <select id="sourceSelect"><option value="">Any</option></select>
  <input id="ownerSteamId" />
  <input id="minAge" />
  <input id="maxAge" />
  <select id="sortSelectTop"><option value="lowfloat">Lowest Float</option><option value="highvalue">Highest Value</option></select>
  <select id="perPageSelect"><option value="50">50</option></select>
  <button id="prevPage" type="button"></button>
  <button id="nextPage" type="button"></button>
  <span id="resultsLabel"></span>
  <table id="dbTable"><tbody id="tableBody"></tbody></table>
</body></html>`;

function itemFixture(overrides) {
  return Object.assign(
    {
      itemId: 1,
      weapon: "AK-47",
      skin: "Redline",
      collection: "The Phoenix Collection",
      rarity: "classified",
      wear: "Field-Tested",
      float: 0.21,
      price: 12.5,
      image: "https://cdn/ak47redline.png",
      seed: 123,
      statTrak: false,
      souvenir: false,
      tournament: null,
      originLabel: "Drop",
      owner: { steamId: "76561198000000009", personaName: "Bob", avatarUrl: null },
      acquiredAt: 1700000000,
      stickers: []
    },
    overrides
  );
}

function makeFetchMock(scenario, calls) {
  return async function fetchMock(url) {
    const urlStr = String(url);
    calls.push(urlStr);
    if (urlStr.startsWith("/api/skins/collections")) return { ok: true, json: async () => ({ collections: [] }) };
    if (urlStr.startsWith("/api/skins/stickers")) return { ok: true, json: async () => ({ stickers: [] }) };
    if (urlStr.startsWith("/api/skins/tournaments")) return { ok: true, json: async () => ({ tournaments: [] }) };
    if (urlStr.startsWith("/api/skins/sources")) return { ok: true, json: async () => ({ sources: [] }) };
    if (urlStr.startsWith("/api/fx-rates")) return { ok: true, json: async () => ({ rates: {}, fetchedAt: null, stale: true, source: "none" }) };
    if (urlStr.startsWith("/api/skins?")) {
      return scenario.listResponder(urlStr);
    }
    throw new Error("unmocked fetch: " + urlStr);
  };
}

function defaultListResponder(scenario) {
  return async () => {
    if (scenario.listFails) return { ok: false, status: 500, json: async () => ({ error: "internal_error" }) };
    return {
      ok: true,
      json: async () => ({
        items: scenario.items || [],
        total: scenario.total != null ? scenario.total : (scenario.items || []).length,
        page: scenario.page || 1,
        perPage: scenario.perPage || 50,
        rankOffset: scenario.rankOffset || 0
      })
    };
  };
}

async function setupCsdb(scenario) {
  const calls = [];
  scenario.listResponder = scenario.listResponder || defaultListResponder(scenario);
  const window = await loadClientScript(["util.js", "csdb.js"], {
    html: CSDB_HTML,
    fetch: makeFetchMock(scenario, calls),
    stub(win) {
      win.CSAuth = undefined; // loadCurrentUserProfile() guards on this being present
    }
  });
  await flush();
  await flush();
  return { window, calls };
}

test("the initial page load fetches page 1 and renders the real rows returned", async () => {
  const scenario = { items: [itemFixture({ itemId: 1 }), itemFixture({ itemId: 2, weapon: "M4A4", skin: "Howl" })], total: 2 };
  const { window, calls } = await setupCsdb(scenario);
  const listCall = calls.find((u) => u.startsWith("/api/skins?"));
  assert.ok(listCall.includes("page=1"), "expected the first load to request page 1");
  assert.equal(window.document.querySelectorAll("#tableBody tr").length, 2);
  assert.match(window.document.getElementById("resultsLabel").textContent, /Showing 1-2 of 2 results/);
});

test("changing the rarity filter resets to page 1 and sends the rarity in the request", async () => {
  const scenario = { items: [itemFixture()], total: 1 };
  const { window, calls } = await setupCsdb(scenario);
  calls.length = 0;

  const raritySelect = window.document.getElementById("raritySelect");
  raritySelect.value = "covert";
  raritySelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  await flush();

  const listCall = calls.find((u) => u.startsWith("/api/skins?"));
  assert.ok(listCall, "expected a new request after changing the filter");
  const params = new window.URLSearchParams(listCall.split("?")[1]);
  assert.equal(params.get("rarity"), "covert");
  assert.equal(params.get("page"), "1");
});

test("clicking Next Page requests page 2 and Prev Page is enabled once there", async () => {
  const scenario = { items: [itemFixture()], total: 120, page: 1, perPage: 50 };
  const { window, calls } = await setupCsdb(scenario);
  assert.equal(window.document.getElementById("prevPage").disabled, true, "page 1 must have Prev disabled");
  assert.equal(window.document.getElementById("nextPage").disabled, false);

  scenario.page = 2;
  scenario.rankOffset = 50;
  window.document.getElementById("nextPage").click();
  await flush();

  const listCall = [...calls].reverse().find((u) => u.startsWith("/api/skins?"));
  assert.match(listCall, /page=2/);
  assert.equal(window.document.getElementById("prevPage").disabled, false, "Prev must enable once past page 1");
});

test("Next Page is disabled on the last page", async () => {
  const scenario = { items: [itemFixture()], total: 50, page: 1, perPage: 50 };
  const { window } = await setupCsdb(scenario);
  assert.equal(window.document.getElementById("nextPage").disabled, true, "there is only one page of results");
});

test("a slow, superseded request can never overwrite a newer one that resolved first (out-of-order race guard)", async () => {
  const scenario = { items: [itemFixture({ itemId: 1 })], total: 1 };
  let resolveSlowRequest;
  let callCount = 0;
  scenario.listResponder = async (url) => {
    callCount += 1;
    if (callCount === 2) {
      // The FIRST real filter change (search="slow") - deliberately held
      // open so it resolves AFTER the second one below, simulating a slow
      // network response for a request the user has already moved past.
      await new Promise((resolve) => { resolveSlowRequest = resolve; });
      return { ok: true, json: async () => ({ items: [itemFixture({ itemId: 999, weapon: "STALE" })], total: 1, page: 1, perPage: 50, rankOffset: 0 }) };
    }
    if (callCount === 3) {
      // The SECOND filter change (search="fast") - resolves immediately,
      // before the slow one above does.
      return { ok: true, json: async () => ({ items: [itemFixture({ itemId: 1000, weapon: "FRESH" })], total: 1, page: 1, perPage: 50, rankOffset: 0 }) };
    }
    return defaultListResponder(scenario)(url);
  };
  const { window } = await setupCsdb(scenario);

  const raritySelect = window.document.getElementById("raritySelect");
  raritySelect.value = "covert"; // fires the "slow" request (callCount 2)
  raritySelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  await flush();

  const itemTypeSelect = window.document.getElementById("itemTypeSelect");
  itemTypeSelect.value = "knife"; // fires the "fast" request (callCount 3) before the slow one resolves
  itemTypeSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  await flush();

  // Now let the slow, stale request finally resolve.
  assert.ok(resolveSlowRequest, "expected the slow request to still be pending");
  resolveSlowRequest();
  await flush();

  assert.match(window.document.getElementById("tableBody").textContent, /FRESH/, "the newer request's result must be what's on screen");
  assert.ok(!window.document.getElementById("tableBody").textContent.includes("STALE"), "a stale, superseded response must never overwrite newer results");
});

test("a load failure shows a distinct, actionable error state - not the same 'no results' copy as a genuine empty search", async () => {
  const scenario = { listFails: true };
  const { window } = await setupCsdb(scenario);
  const tableBody = window.document.getElementById("tableBody");
  assert.match(tableBody.textContent, /Could not load the skins database/);
  assert.ok(tableBody.querySelector(".db-retry-btn"), "expected a retry button on a real load failure");
  assert.match(window.document.getElementById("resultsLabel").textContent, /Could not load results/);
});

test("the retry button on a load failure re-fetches and recovers into a normal result state", async () => {
  const scenario = { listFails: true };
  const { window, calls } = await setupCsdb(scenario);
  scenario.listFails = false;
  scenario.items = [itemFixture()];
  scenario.total = 1;

  window.document.querySelector(".db-retry-btn").click();
  await flush();

  assert.equal(window.document.querySelectorAll("#tableBody tr").length, 1);
  assert.ok(calls.filter((u) => u.startsWith("/api/skins?")).length >= 2);
});

test("a genuine zero-match search shows the 'no results' empty state, distinct from a load failure", async () => {
  const scenario = { items: [], total: 0 };
  const { window } = await setupCsdb(scenario);
  const tableBody = window.document.getElementById("tableBody");
  assert.match(tableBody.textContent, /No results found/);
  assert.ok(!tableBody.querySelector(".db-retry-btn"), "a genuine empty search has nothing to retry");
});

test("item names/skin/weapon text is HTML-escaped in the rendered row, never real markup", async () => {
  const scenario = { items: [itemFixture({ weapon: "<img src=x onerror=alert(1)>", skin: "Redline" })], total: 1 };
  const { window } = await setupCsdb(scenario);
  const row = window.document.querySelector("#tableBody tr");
  // The malicious weapon name must never produce a real extra <img> beyond
  // the item's own legitimate swatch image.
  assert.equal(row.querySelectorAll("img").length, 2, "expected only the item swatch + owner avatar images, no injected ones");
  assert.match(row.querySelector(".db-table-weapon").textContent, /<img src=x onerror=alert\(1\)>/);
});
