"use strict";

// Real Valve/Steam tournament event IDs, the same ones item_instances.
// tournament_event_id actually stores on a Souvenir package (verified
// against the game's own item schema) and the same table
// priceRules.js's souvenirTournamentMultiplier() already switches on for
// pricing - this is just the id->name half of that same real mapping,
// factored out so CSGO Exchange can show/filter by "which tournament did
// this Souvenir drop from" without touching priceRules.js (which stays
// scoped to Skins Database pricing - see this repo's "keep Exchange and the
// Skins Database independently editable" convention, e.g. exchangeDb.js's
// header). Kept as its own small data module rather than exported from
// priceRules.js so a pricing change there can never accidentally alter
// Exchange's tournament list or vice versa.
const TOURNAMENT_EVENTS = {
  1: "DreamHack 2013",
  3: "EMS One Katowice 2014",
  4: "ESL One Cologne 2014",
  5: "DreamHack Winter 2014",
  6: "ESL One Katowice 2015",
  7: "ESL One Cologne 2015",
  8: "DreamHack Cluj-Napoca 2015",
  9: "MLG Columbus 2016",
  10: "ESL One Cologne 2016",
  11: "ELEAGUE Atlanta 2017",
  12: "PGL Krakow 2017",
  13: "ELEAGUE Boston 2018",
  14: "FACEIT London 2018",
  15: "IEM Katowice 2019",
  16: "StarLadder Berlin 2019",
  17: "2020 RMR",
  18: "PGL Stockholm 2021",
  19: "PGL Antwerp 2022",
  20: "IEM Rio 2022",
  21: "BLAST Paris 2023",
  22: "PGL Copenhagen 2024",
  23: "Perfect World Shanghai 2024",
  24: "BLAST.tv Austin 2025",
  25: "StarLadder Budapest 2025"
};

function nameForTournament(tournamentEventId) {
  return Object.hasOwn(TOURNAMENT_EVENTS, tournamentEventId) ? TOURNAMENT_EVENTS[tournamentEventId] : null;
}

// The full option list for the Tournament filter dropdowns, on both the
// Skins Database and CSGO Exchange.
//
// Every event in TOURNAMENT_EVENTS is offered, whether or not this server
// currently owns an item from it. Both dropdowns used to be built purely
// from the ids actually present in item_instances, on a "don't offer a
// filter value that can never match anything" rule - which in practice meant
// the list showed four tournaments out of twenty-one and read as broken. The
// user asked twice for all of them, so the completeness of the list wins over
// that rule; a selection that returns nothing gets the normal "No items
// found" empty state, which is a perfectly clear answer to "does this server
// have anything from Cologne 2016".
//
// `extraIds` (the ids actually seen in the data) are merged in rather than
// replaced by the static table, so a tournament the game added after this
// file was last updated still appears - as "Tournament #99" until someone
// adds its real name above, but present and selectable either way. That also
// means the dropdown still populates sensibly if the DB lookup fails.
function listAllTournaments(extraIds) {
  const ids = new Set(Object.keys(TOURNAMENT_EVENTS).map(Number));
  for (const raw of extraIds || []) {
    const id = Number(raw);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }
  return [...ids]
    .sort((a, b) => a - b)
    .map((id) => ({ id, name: nameForTournament(id) || `Tournament #${id}` }));
}

module.exports = { TOURNAMENT_EVENTS, nameForTournament, listAllTournaments };
