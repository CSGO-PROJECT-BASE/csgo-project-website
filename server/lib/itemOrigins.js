"use strict";

// The one place item provenance vocabulary is defined. Everything that
// filters by, validates, or displays an item's source goes through here:
// the Skins Database and CSGO Exchange Source dropdowns (populated from
// /api/skins/sources and /api/exchange/sources), the query validation in
// server/routes/skins.js and server/lib/exchangeDb.js, and the label shown
// on each item (server-side, so no client file needs its own copy - there
// used to be four near-identical maps across js/csdb.js, js/exchange.js,
// server/routes/skins.js and server/lib/exchangeDb.js, drifting apart by
// hand every time the game's data model moved).
//
// TWO SEPARATE VOCABULARIES, deliberately not merged:
//
//   FILTER_SOURCES       - item_instances.origin. What created an item.
//                          This is the Source filter, and only these values
//                          are accepted from a client.
//   HISTORY_REASON_LABELS - ownership_history.reason. Why an item changed
//                          hands. A different column with a wider, older
//                          vocabulary that still legitimately contains the
//                          pre-mint names. Never offered as a filter.

// item_instances.origin, post-minting-migration. The mint economy replaced
// most of the pre-mint vocabulary: trade/trade_up/case_opening are no longer
// written and no longer match any row, so they were removed from the
// dropdown entirely rather than left in place returning empty pages.
//
// 'drop' is the exception and is deliberately still here: the game still
// drops guns to players, so it's a live origin with real rows behind it, not
// a leftover of the migration. It was removed with the rest of the pre-mint
// names in the first pass of this cleanup and re-added on request - don't
// prune it again on the assumption it's dead like its former neighbours.
//
// 'pre_mint_retired' was removed at the user's direct request (it is not a
// source anyone browses BY - it just means "this predates the mint system",
// which is a fact about the migration rather than a way an item came to
// exist). Removed from this list, not special-cased downstream: that is what
// makes it disappear from both dropdowns, stop being accepted from a client,
// and stop being labelled anywhere. Consequence worth knowing rather than
// discovering: any item still carrying that origin reads "Unknown" in the
// Skins Database owner tooltip and the Exchange detail modal, because
// labelForOrigin() below deliberately doesn't invent labels for values it
// wasn't told about.
//
// Labels drop the redundant "Mint" prefix - every mint source in this list
// carries it, so repeating it in all four labels said nothing. "Trade-Up"
// keeps the hyphen the rest of the app already uses.
//
// Order is the dropdown's order.
const FILTER_SOURCES = [
  { value: "mint_unbox", label: "Unbox" },
  { value: "mint_purchase", label: "Purchase" },
  { value: "mint_tradeup", label: "Trade-Up" },
  { value: "mint_red_tradeup", label: "Red Trade-Up" },
  { value: "drop", label: "Drop" },
  { value: "season_reward", label: "Season Reward" }
];

const SOURCE_LABELS = new Map(FILTER_SOURCES.map((s) => [s.value, s.label]));

// Whether a value is one this server is willing to filter on. Callers treat
// a false here as "no source filter requested" rather than an error, so a
// bookmarked URL or saved filter still carrying a retired value (?source=
// container) loads the unfiltered page instead of 400ing at someone who did
// nothing wrong.
function isValidSource(value) {
  return typeof value === "string" && SOURCE_LABELS.has(value);
}

// Display label for an item_instances.origin value, or null if it isn't one
// this build knows about. Null rather than a guessed prettified string: a
// value showing up here that isn't in FILTER_SOURCES means the game added
// another origin and this file needs updating, and "Unknown" in the UI is a
// clearer signal of that than a plausible-looking label invented on the fly.
function labelForOrigin(value) {
  return SOURCE_LABELS.get(value) || null;
}

// ownership_history.reason - the item-transfer log, NOT the Source filter.
// Deliberately still carries the pre-mint names: this column is a permanent
// historical record, and a transfer recorded years ago as 'trade' should
// keep reading "Traded" rather than degrading to "Unknown" just because the
// mint migration changed what item_instances.origin can contain.
//
// The consumed_* reasons are recorded on the item that got spent as an
// input to a trade-up/unbox, not on the one produced.
const HISTORY_REASON_LABELS = {
  drop: "Drop",
  purchased: "Purchased",
  trade: "Traded",
  trade_up: "Trade-Up Contract",
  case_opening: "Case Opening",
  launcher: "Unknown",
  market_sale: "Market Sale",
  admin_spawn: "Admin Spawn",
  migration: "Migration",
  mint_purchase: "Purchase",
  mint_unbox: "Unbox",
  mint_tradeup: "Trade-Up",
  mint_red_tradeup: "Red Trade-Up",
  season_reward: "Season Reward",
  consumed_tradeup: "Consumed (Trade-Up)",
  consumed_red_tradeup: "Consumed (Red Trade-Up)",
  consumed_unbox: "Consumed (Unboxed)"
};

function labelForHistoryReason(value) {
  if (typeof value !== "string") return null;
  return Object.hasOwn(HISTORY_REASON_LABELS, value) ? HISTORY_REASON_LABELS[value] : null;
}

module.exports = {
  FILTER_SOURCES,
  isValidSource,
  labelForOrigin,
  HISTORY_REASON_LABELS,
  labelForHistoryReason
};
