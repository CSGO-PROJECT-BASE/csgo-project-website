"use strict";

// Frontend coverage for js/exchange.js (CSGO Exchange) - priority #4.
// Structurally close to js/csdb.js (same server-side pagination + race-
// condition guard pattern, tested in test/csdb.frontend.test.js) but with
// its own distinct filter shapes worth covering on their own: Condition is
// a multi-select of toggle buttons (not checkboxes) OR'd together, and
// Quality is three independently-checkable checkboxes also OR'd together -
// both are real, previously-fixed bugs in this exact codebase (a single-
// value quality filter used to be mutually exclusive; it isn't any more).

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const EXCHANGE_HTML = `<!doctype html><html><body>
  <input id="exchSearchInput" type="search" />
  <select id="exchItemTypeSelect" class="exch-select"><option value="">Any</option></select>
  <select id="exchRaritySelect" class="exch-select"><option value="">Any</option></select>
  <select id="exchSortSelect" class="exch-select"><option value="newid">Newest</option></select>
  <select id="exchPerPageSelect"><option value="36">36</option></select>
  <div class="exch-filter-section" data-filter="condition">
    <button type="button" class="exch-wear-btn" data-abbr="FN" aria-pressed="false">FN</button>
    <button type="button" class="exch-wear-btn" data-abbr="BS" aria-pressed="false">BS</button>
  </div>
  <div class="exch-filter-section" data-filter="quality">
    <label><input type="checkbox" value="stattrak" /></label>
    <label><input type="checkbox" value="souvenir" /></label>
    <label><input type="checkbox" value="normal" /></label>
  </div>
  <button id="exchPrevPage" type="button"></button>
  <button id="exchNextPage" type="button"></button>
  <span id="exchResultsLabel"></span>
  <div id="exchGrid"></div>
  <div id="exchEmptyState" hidden>
    <span id="exchEmptyTitle"></span>
    <span id="exchEmptyBody"></span>
    <button id="exchRetryBtn" type="button" hidden>Retry</button>
  </div>
</body></html>`;

function itemFixture(overrides) {
  return Object.assign(
    {
      definitionId: 1,
      copyCount: 3,
      itemType: "Skin",
      displayName: "AK-47 | Redline",
      image: "https://cdn/ak47.png",
      rarity: "classified",
      collection: "The Phoenix Collection",
      weapon: "AK-47",
      skin: "Redline",
      hasFloat: true,
      statTrakCopies: 0,
      souvenirCopies: 0
    },
    overrides
  );
}

function makeFetchMock(scenario, calls) {
  return async function fetchMock(url) {
    const urlStr = String(url);
    calls.push(urlStr);
    if (urlStr.startsWith("/api/exchange?")) return scenario.listResponder(urlStr);
    // Every dropdown-populating endpoint - none of this fixture's selects
    // need real options for these tests, but populateSelect() still fires
    // for any that happen to exist in the DOM.
    if (/^\/api\/exchange\/(weapons|collections|tournaments|sources|stickers)/.test(urlStr)) {
      return { ok: true, json: async () => ({ weapons: [], collections: [], tournaments: [], sources: [], stickers: [] }) };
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
        perPage: scenario.perPage || 36
      })
    };
  };
}

async function setupExchange(scenario) {
  const calls = [];
  scenario.listResponder = scenario.listResponder || defaultListResponder(scenario);
  const window = await loadClientScript(["util.js", "exchange.js"], {
    html: EXCHANGE_HTML,
    fetch: makeFetchMock(scenario, calls)
  });
  await flush();
  await flush();
  return { window, calls };
}

function lastParams(calls) {
  const call = [...calls].reverse().find((u) => u.startsWith("/api/exchange?"));
  return new URLSearchParams(call.split("?")[1]);
}

test("the initial load fetches page 1 and renders one tile per grouped definition", async () => {
  const scenario = { items: [itemFixture({ definitionId: 1 }), itemFixture({ definitionId: 2, displayName: "M4A4 | Howl" })], total: 2 };
  const { window, calls } = await setupExchange(scenario);
  assert.equal(lastParams(calls).get("page"), "1");
  assert.equal(window.document.querySelectorAll("#exchGrid > *").length, 2);
});

test("selecting two Condition buttons ORs them together as one comma-separated value, not two separate requests", async () => {
  const scenario = { items: [itemFixture()], total: 1 };
  const { window, calls } = await setupExchange(scenario);

  window.document.querySelector('.exch-wear-btn[data-abbr="FN"]').click();
  await flush();
  window.document.querySelector('.exch-wear-btn[data-abbr="BS"]').click();
  await flush();

  const params = lastParams(calls);
  assert.equal(params.get("conditions"), "FN,BS");
});

test("checking two Quality checkboxes ORs them together, matching the fixed (not mutually-exclusive) behavior", async () => {
  const scenario = { items: [itemFixture()], total: 1 };
  const { window, calls } = await setupExchange(scenario);

  window.document.querySelector('input[value="stattrak"]').click();
  await flush();
  window.document.querySelector('input[value="souvenir"]').click();
  await flush();

  const params = lastParams(calls);
  const qualities = new Set(params.get("quality").split(","));
  assert.deepEqual(qualities, new Set(["stattrak", "souvenir"]));
});

test("clicking Next Page requests page 2; Prev Page is disabled on page 1", async () => {
  const scenario = { items: [itemFixture()], total: 100, page: 1, perPage: 36 };
  const { window, calls } = await setupExchange(scenario);
  assert.equal(window.document.getElementById("exchPrevPage").disabled, true);
  assert.equal(window.document.getElementById("exchNextPage").disabled, false);

  scenario.page = 2;
  window.document.getElementById("exchNextPage").click();
  await flush();

  assert.equal(lastParams(calls).get("page"), "2");
});

test("a stale, superseded response can never overwrite a newer request's results", async () => {
  let resolveSlow;
  let callCount = 0;
  const scenario = {};
  scenario.listResponder = async () => {
    callCount += 1;
    if (callCount === 2) {
      await new Promise((resolve) => { resolveSlow = resolve; });
      return { ok: true, json: async () => ({ items: [itemFixture({ definitionId: 1, weapon: "STALE", skin: "RESULT" })], total: 1, page: 1, perPage: 36 }) };
    }
    if (callCount === 3) {
      return { ok: true, json: async () => ({ items: [itemFixture({ definitionId: 2, weapon: "FRESH", skin: "RESULT" })], total: 1, page: 1, perPage: 36 }) };
    }
    return defaultListResponder(scenario)();
  };
  const { window } = await setupExchange(scenario);

  window.document.querySelector('.exch-wear-btn[data-abbr="FN"]').click(); // slow request (2)
  await flush();
  window.document.querySelector('.exch-wear-btn[data-abbr="BS"]').click(); // fast request (3), resolves first
  await flush();

  resolveSlow();
  await flush();

  const gridText = window.document.getElementById("exchGrid").textContent;
  assert.match(gridText, /FRESH/);
  assert.ok(!gridText.includes("STALE"), "a stale, superseded response must never overwrite newer results");
});

test("a load failure shows the error empty-state with a working retry, distinct from a genuine empty result", async () => {
  const scenario = { listFails: true };
  const { window, calls } = await setupExchange(scenario);
  const emptyState = window.document.getElementById("exchEmptyState");
  assert.equal(emptyState.hidden, false);
  assert.match(window.document.getElementById("exchEmptyTitle").textContent, /Could not load items/);
  assert.equal(window.document.getElementById("exchRetryBtn").hidden, false);

  scenario.listFails = false;
  scenario.items = [itemFixture()];
  scenario.total = 1;
  window.document.getElementById("exchRetryBtn").click();
  await flush();

  assert.equal(emptyState.hidden, true);
  assert.equal(window.document.querySelectorAll("#exchGrid > *").length, 1);
  assert.ok(calls.filter((u) => u.startsWith("/api/exchange?")).length >= 2);
});

test("a genuine zero-match result shows the plain empty state, with no retry button", async () => {
  const scenario = { items: [], total: 0 };
  const { window } = await setupExchange(scenario);
  assert.equal(window.document.getElementById("exchEmptyState").hidden, false);
  assert.match(window.document.getElementById("exchEmptyTitle").textContent, /No items found/);
  assert.equal(window.document.getElementById("exchRetryBtn").hidden, true);
});
