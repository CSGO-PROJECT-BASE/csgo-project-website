"use strict";

// The CSFloat key comes from .env only (10 Nov 2026). Without it there are no
// live prices and CSFloat is never asked; nothing crashes.

const test = require("node:test");
const assert = require("node:assert/strict");

const realFetch = global.fetch;
let asked;

test.beforeEach(() => {
  asked = [];
  global.fetch = async (url, opts) => {
    asked.push({ url: String(url), auth: opts && opts.headers && opts.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ data: [{ price: 1234 }] }) };
  };
});
test.after(() => {
  global.fetch = realFetch;
});

const item = { displayName: "AK-47 | Redline", rarity: "classified", wear: "Field-Tested", paintKit: 282 };

test("with no CSFLOAT_API_KEY there are no live prices and CSFloat is not asked", async () => {
  delete process.env.CSFLOAT_API_KEY;
  const livePrice = require("../server/lib/livePrice");
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await livePrice.fetchRecentSalePrice(item), null);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(asked.length, 0);
});

test("with CSFLOAT_API_KEY set, CSFloat is asked with that key", async () => {
  process.env.CSFLOAT_API_KEY = "test-key-not-real";
  try {
    const livePrice = require("../server/lib/livePrice");
    assert.equal(await livePrice.fetchRecentSalePrice({ ...item, wear: "Minimal Wear" }), 1234);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].auth, "test-key-not-real");
  } finally {
    delete process.env.CSFLOAT_API_KEY;
  }
});
