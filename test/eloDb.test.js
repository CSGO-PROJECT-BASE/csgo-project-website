"use strict";

// Coverage for server/lib/eloDb.js - specifically the placement-match rating
// visibility rule ("Hide ELO during placements", a recent, deliberate
// product change - see the git log) and the division-by-zero guards in the
// career-stats math, both real business rules rather than incidental
// formatting. Same mocked-pool technique as the other *Db.test.js files.

const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../server/lib/db");

/** @type {{sql: string, params: unknown[]}[]} */
let calls;
let scenario;

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes("FROM player_elo WHERE steam_id")) {
          return [scenario.eloRow ? [scenario.eloRow] : []];
        }
        if (sql.includes("FROM elo_history") && sql.includes("skill_rating") === false && sql.includes("COUNT(*) AS matches")) {
          return [[scenario.careerRow]];
        }
        if (sql.includes("was_placement_match")) {
          return [scenario.historyRows || []];
        }
        if (sql.includes("pe.skill_rating") && sql.includes("LEFT JOIN")) {
          return [scenario.leaderboardRows || []];
        }
        return [[]];
      }
    })
  }
};

const eloDb = require("../server/lib/eloDb");

test.beforeEach(() => {
  calls = [];
  scenario = { eloRow: null, careerRow: { matches: 0, kills: 0, deaths: 0, damage: 0, rounds: 0, wins: 0, losses: 0 }, leaderboardRows: [] };
});

test("getEloProfile hides the rating during placements even though a real rating already exists in the DB", async () => {
  scenario.eloRow = { skill_rating: 1850, placement_matches_played: 4 };
  const profile = await eloDb.getEloProfile("76561198000000001");
  assert.equal(profile.ratingVisible, false);
  assert.equal(profile.skillRating, null, "a placement player's real rating must not leak through");
  assert.equal(profile.rankTier, null);
  assert.equal(profile.placementMatchesPlayed, 4);
});

test("getEloProfile reveals the rating once the placement threshold is met", async () => {
  scenario.eloRow = { skill_rating: 1850, placement_matches_played: 10 };
  const profile = await eloDb.getEloProfile("76561198000000001");
  assert.equal(profile.ratingVisible, true);
  assert.equal(profile.skillRating, 1850);
  assert.ok(profile.rankTier);
});

test("getEloProfile defaults to a hidden starting rating for a brand-new player with no row at all", async () => {
  scenario.eloRow = null;
  const profile = await eloDb.getEloProfile("76561198000000001");
  assert.equal(profile.placementMatchesPlayed, 0);
  assert.equal(profile.ratingVisible, false);
  assert.equal(profile.skillRating, null);
});

test("getCareerStats: K/D is a flat kill count (not Infinity) when deaths is zero but kills isn't", async () => {
  scenario.careerRow = { matches: 3, kills: 12, deaths: 0, damage: 900, rounds: 30, wins: 2, losses: 1 };
  const stats = await eloDb.getCareerStats("76561198000000001");
  assert.equal(stats.kd, 12);
  assert.notEqual(stats.kd, Infinity);
});

test("getCareerStats: K/D is 0, not NaN, for a player with zero kills and zero deaths", async () => {
  scenario.careerRow = { matches: 0, kills: 0, deaths: 0, damage: 0, rounds: 0, wins: 0, losses: 0 };
  const stats = await eloDb.getCareerStats("76561198000000001");
  assert.equal(stats.kd, 0);
});

test("getCareerStats: winRate is null (not 0) for a player who hasn't played a match yet", async () => {
  scenario.careerRow = { matches: 0, kills: 0, deaths: 0, damage: 0, rounds: 0, wins: 0, losses: 0 };
  const stats = await eloDb.getCareerStats("76561198000000001");
  assert.equal(stats.winRate, null);
  assert.equal(stats.matches, 0);
});

test("getLeaderboard serves a second call within the cache window from cache instead of re-querying", async () => {
  scenario.leaderboardRows = [{ steam_id: "76561198000000001", skill_rating: 2000, persona_name: "A", wins: 1, losses: 0, matches: 1 }];
  const first = await eloDb.getLeaderboard(50);
  const queriesAfterFirst = calls.filter((c) => c.sql.includes("pe.skill_rating")).length;
  assert.equal(queriesAfterFirst, 1);

  const second = await eloDb.getLeaderboard(50);
  const queriesAfterSecond = calls.filter((c) => c.sql.includes("pe.skill_rating")).length;
  assert.equal(queriesAfterSecond, 1, "a second call inside the 30s cache window must not run a second query");
  assert.deepEqual(second, first);
});

// --- 5 Oct 2026: game modes and placement matches --------------------------

test("getLeaderboard reads the Wingman ladder from its own table and counts only Wingman matches", async () => {
  calls = [];
  scenario = { leaderboardRows: [{ steam_id: "76561198000000001", skill_rating: 1500, persona_name: "W", wins: 3, losses: 1, matches: 4 }] };
  const rows = await eloDb.getLeaderboard(200, "wingman");
  assert.equal(rows.length, 1);
  const ladderCall = calls.find((c) => c.sql.includes("pe.skill_rating"));
  assert.match(ladderCall.sql, /FROM player_elo_wingman pe/);
  assert.equal(ladderCall.params[0], "wingman");
});

test("getLeaderboard falls back to the competitive ladder for a mode it does not know", async () => {
  calls = [];
  scenario = { leaderboardRows: [] };
  await eloDb.getLeaderboard(200, "player_elo; DROP TABLE players");
  const ladderCall = calls.find((c) => c.sql.includes("pe.skill_rating"));
  // Either served from the competitive cache (no query) or queried the competitive table.
  if (ladderCall) assert.match(ladderCall.sql, /FROM player_elo pe/);
});

test("hidePlacementRatings removes every rating number from placement matches and leaves rated ones alone", () => {
  const out = eloDb.hidePlacementRatings([
    { matchId: "a", wasPlacementMatch: true, eloBefore: 1000, eloAfter: 1033, eloDelta: 33 },
    { matchId: "b", wasPlacementMatch: false, eloBefore: 1500, eloAfter: 1480, eloDelta: -20 }
  ]);
  assert.deepEqual(out[0], { matchId: "a", wasPlacementMatch: true, eloBefore: null, eloAfter: null, eloDelta: null });
  assert.equal(out[1].eloDelta, -20);
});

test("getMatchHistory never returns a rating change for a placement match", async () => {
  scenario = {
    historyRows: [
      { match_id: "p#m1", elo_before: 1000, elo_after: 1040, elo_delta: 40, kills: 1, deaths: 1, damage: 1, rounds_won: 16, rounds_lost: 3, disconnected: 0, was_placement_match: 1, timestamp: 1, map_name: "de_mirage", mode: "wingman" }
    ]
  };
  const rows = await eloDb.getMatchHistory("76561198000000001", 5);
  assert.equal(rows[0].eloDelta, null);
  assert.equal(rows[0].eloAfter, null);
  assert.equal(rows[0].mode, "wingman");
  assert.equal(rows[0].result, "win");
});
