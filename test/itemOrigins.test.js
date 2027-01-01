"use strict";

// Pure-logic coverage for the item-provenance vocabulary
// (server/lib/itemOrigins.js) - no DB needed, same pattern as
// skinsQuery.js/wear.js/rankTier.js's own tests.
//
// The point of these tests is to keep the post-minting-migration cleanup
// from quietly regressing: the Source filter must offer only mint-era
// origins, must not re-grow the "Mint" prefix in its labels, and must stay
// separate from the wider ownership_history vocabulary it used to share a
// map with.

const test = require("node:test");
const assert = require("node:assert/strict");
const itemOrigins = require("../server/lib/itemOrigins");

// The pre-mint item_instances.origin values the minting migration retired.
// They no longer match any row, so they must not be selectable or accepted
// from a client - but see the history test below, where the same strings are
// still legitimate in a different column.
//
// 'drop' is NOT in this list on purpose: the game still drops guns, so it
// stayed a live origin through the migration. It's in CURRENT_SOURCES below.
const RETIRED_SOURCES = ["trade", "trade_up", "case_opening"];

const CURRENT_SOURCES = [
  "mint_unbox",
  "mint_purchase",
  "mint_tradeup",
  "mint_red_tradeup",
  "drop",
  "season_reward"
];

// Removed from the Source filter on request - see itemOrigins.js. Unlike the
// retired values above it wasn't killed off by the game (rows may well still
// carry it), it just isn't something this site offers as a way to browse, so
// it has to behave exactly like an unknown origin on every code path.
const REMOVED_SOURCES = ["pre_mint_retired"];

test("FILTER_SOURCES is exactly the six selectable origins", () => {
  assert.deepEqual(
    itemOrigins.FILTER_SOURCES.map((s) => s.value).sort(),
    [...CURRENT_SOURCES].sort()
  );
});

test("pre_mint_retired is gone from every vocabulary", () => {
  for (const value of REMOVED_SOURCES) {
    assert.ok(
      !itemOrigins.FILTER_SOURCES.some((s) => s.value === value),
      `${value} is still an option in FILTER_SOURCES`
    );
    assert.equal(itemOrigins.isValidSource(value), false, `${value} must not be filterable`);
    assert.equal(itemOrigins.labelForOrigin(value), null, `${value} must not be labelled`);
    assert.equal(itemOrigins.labelForHistoryReason(value), null, `${value} must not label a history row`);
  }
});

test("isValidSource rejects every retired pre-mint source", () => {
  for (const value of RETIRED_SOURCES) {
    assert.equal(itemOrigins.isValidSource(value), false, `${value} should not be filterable`);
  }
});

test("isValidSource accepts every current source", () => {
  for (const value of CURRENT_SOURCES) {
    assert.equal(itemOrigins.isValidSource(value), true, `${value} should be filterable`);
  }
});

test("isValidSource rejects non-string and unknown input", () => {
  assert.equal(itemOrigins.isValidSource(undefined), false);
  assert.equal(itemOrigins.isValidSource(null), false);
  assert.equal(itemOrigins.isValidSource(42), false);
  assert.equal(itemOrigins.isValidSource(""), false);
  assert.equal(itemOrigins.isValidSource("container"), false);
  // Object.prototype keys must not resolve as valid sources - the lookup is
  // a Map, not a plain object, specifically so this can't happen.
  assert.equal(itemOrigins.isValidSource("constructor"), false);
  assert.equal(itemOrigins.isValidSource("__proto__"), false);
});

test("no filter label carries the redundant Mint prefix", () => {
  for (const { value, label } of itemOrigins.FILTER_SOURCES) {
    assert.ok(!/^Mint\b/.test(label), `${value}'s label "${label}" still starts with "Mint"`);
    assert.ok(label.length > 0, `${value} has an empty label`);
  }
});

test("the Mint-prefixed origins strip the prefix and keep the rest", () => {
  assert.equal(itemOrigins.labelForOrigin("mint_unbox"), "Unbox");
  assert.equal(itemOrigins.labelForOrigin("mint_purchase"), "Purchase");
  assert.equal(itemOrigins.labelForOrigin("mint_tradeup"), "Trade-Up");
  assert.equal(itemOrigins.labelForOrigin("mint_red_tradeup"), "Red Trade-Up");
  // These two have no prefix to strip and keep their own names.
  assert.equal(itemOrigins.labelForOrigin("drop"), "Drop");
  assert.equal(itemOrigins.labelForOrigin("season_reward"), "Season Reward");
});

test("labelForOrigin returns null for retired and unknown origins", () => {
  for (const value of RETIRED_SOURCES) {
    assert.equal(itemOrigins.labelForOrigin(value), null);
  }
  assert.equal(itemOrigins.labelForOrigin("something_the_game_added_later"), null);
  assert.equal(itemOrigins.labelForOrigin(undefined), null);
});

test("filter labels are unique, so two options can't read identically", () => {
  const labels = itemOrigins.FILTER_SOURCES.map((s) => s.label);
  assert.equal(new Set(labels).size, labels.length);
});

// ownership_history.reason is a different column with a longer memory - a
// transfer recorded as 'trade' before the migration should still read
// "Traded" in the item's history, even though 'trade' is no longer a
// selectable Source. This is the one place the retired strings survive on
// purpose.
test("history reasons still label the retired pre-mint names", () => {
  assert.equal(itemOrigins.labelForHistoryReason("trade"), "Traded");
  assert.equal(itemOrigins.labelForHistoryReason("case_opening"), "Case Opening");
  assert.equal(itemOrigins.labelForHistoryReason("trade_up"), "Trade-Up Contract");
  assert.equal(itemOrigins.labelForHistoryReason("drop"), "Drop");
});

test("history reasons cover the history-only vocabulary", () => {
  assert.equal(itemOrigins.labelForHistoryReason("market_sale"), "Market Sale");
  assert.equal(itemOrigins.labelForHistoryReason("consumed_tradeup"), "Consumed (Trade-Up)");
  assert.equal(itemOrigins.labelForHistoryReason("consumed_red_tradeup"), "Consumed (Red Trade-Up)");
  assert.equal(itemOrigins.labelForHistoryReason("consumed_unbox"), "Consumed (Unboxed)");
});

test("every current source is also labellable as a history reason", () => {
  // An item created by a mint source and then transferred shows up in both
  // columns, so the history map must not fall behind the filter list.
  for (const value of CURRENT_SOURCES) {
    assert.equal(typeof itemOrigins.labelForHistoryReason(value), "string", `${value} missing from HISTORY_REASON_LABELS`);
  }
});

test("labelForHistoryReason returns null for unknown and inherited keys", () => {
  assert.equal(itemOrigins.labelForHistoryReason("not_a_reason"), null);
  assert.equal(itemOrigins.labelForHistoryReason("constructor"), null);
  assert.equal(itemOrigins.labelForHistoryReason("__proto__"), null);
  assert.equal(itemOrigins.labelForHistoryReason(undefined), null);
});
