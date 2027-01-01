"use strict";

// Pure-logic coverage for the Tournament filter's option list
// (server/lib/tournamentEvents.js) - no DB needed, same pattern as
// itemOrigins/skinsQuery/wear's own tests.
//
// These exist because the dropdown regressed once already in the opposite
// direction: it was built purely from the tournament ids present in
// item_instances, so it showed four events out of twenty-one and read as
// broken. The list must stay complete.

const test = require("node:test");
const assert = require("node:assert/strict");
const tournamentEvents = require("../server/lib/tournamentEvents");

test("listAllTournaments offers every known event, not just owned ones", () => {
  const list = tournamentEvents.listAllTournaments([]);
  const knownIds = Object.keys(tournamentEvents.TOURNAMENT_EVENTS).map(Number);
  assert.equal(list.length, knownIds.length);
  for (const id of knownIds) {
    assert.ok(list.some((t) => t.id === id), `event ${id} missing from the dropdown list`);
  }
});

test("listAllTournaments needs no data at all to produce a full list", () => {
  // The DB lookup failing (or returning nothing) must not empty the dropdown.
  assert.deepEqual(tournamentEvents.listAllTournaments(undefined), tournamentEvents.listAllTournaments([]));
  assert.ok(tournamentEvents.listAllTournaments(undefined).length > 0);
});

test("every option carries a real name where one is known", () => {
  const list = tournamentEvents.listAllTournaments([]);
  assert.equal(list.find((t) => t.id === 1).name, "DreamHack 2013");
  assert.equal(list.find((t) => t.id === 21).name, "BLAST Paris 2023");
  for (const t of list) {
    assert.ok(t.name && !/^Tournament #/.test(t.name), `event ${t.id} fell back to a placeholder name`);
  }
});

test("the four CS2 Majors with souvenir packages have the game's own names", () => {
  assert.equal(tournamentEvents.nameForTournament(22), "PGL Copenhagen 2024");
  assert.equal(tournamentEvents.nameForTournament(23), "Perfect World Shanghai 2024");
  assert.equal(tournamentEvents.nameForTournament(24), "BLAST.tv Austin 2025");
  assert.equal(tournamentEvents.nameForTournament(25), "StarLadder Budapest 2025");
});

test("the souvenir sticker list knows the stickers of those four Majors", () => {
  const events = Object.values(require("../server/data/souvenir-sticker-kits.json"));
  for (const id of [22, 23, 24, 25]) {
    assert.ok(events.includes(id), `no souvenir stickers listed for event ${id}`);
  }
});

test("an id seen in the data but not in the table still gets an option", () => {
  // How a tournament the game adds later shows up before anyone updates
  // TOURNAMENT_EVENTS - unnamed, but present and selectable.
  const list = tournamentEvents.listAllTournaments([99]);
  const added = list.find((t) => t.id === 99);
  assert.ok(added, "an unknown-but-owned tournament id must still be offered");
  assert.equal(added.name, "Tournament #99");
});

test("ids already in the table aren't duplicated by the data", () => {
  const list = tournamentEvents.listAllTournaments([1, 1, 21]);
  assert.equal(list.filter((t) => t.id === 1).length, 1);
  assert.equal(list.length, Object.keys(tournamentEvents.TOURNAMENT_EVENTS).length);
});

test("options come back in ascending id order", () => {
  const ids = tournamentEvents.listAllTournaments([99, 22]).map((t) => t.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
});

test("junk ids from the data are ignored, not turned into options", () => {
  const before = tournamentEvents.listAllTournaments([]).length;
  const after = tournamentEvents.listAllTournaments([0, -3, 1.5, null, "abc", undefined]);
  assert.equal(after.length, before);
});

test("nameForTournament returns null for unknown and inherited keys", () => {
  assert.equal(tournamentEvents.nameForTournament(9999), null);
  assert.equal(tournamentEvents.nameForTournament("constructor"), null);
  assert.equal(tournamentEvents.nameForTournament("__proto__"), null);
  assert.equal(tournamentEvents.nameForTournament(undefined), null);
});
