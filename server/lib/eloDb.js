// Rating, ladders (5v5, Wingman, League), match history, career numbers. Hides
// ratings in placements.

"use strict";

const { getPool, isConfigured } = require("./db");
const { callRpc, makeRemoteProxy } = require("./dbApiClient");
const { rankTierForRating } = require("./rankTier");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const STARTING_RATING = 1000;
const PLACEMENT_MATCH_COUNT = 10;

async function getEloProfile(steamId) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT skill_rating, placement_matches_played FROM player_elo WHERE steam_id = ?",
    [steamId]
  );
  const rating = rows[0] ? Number(rows[0].skill_rating) : STARTING_RATING;
  const placementMatchesPlayed = rows[0] ? Number(rows[0].placement_matches_played) : 0;
  const visible = placementMatchesPlayed >= PLACEMENT_MATCH_COUNT;

  return {
    placementMatchesPlayed,
    placementMatchesRequired: PLACEMENT_MATCH_COUNT,
    ratingVisible: visible,
    skillRating: visible ? rating : null,
    rankTier: visible ? rankTierForRating(rating) : null
  };
}

// The win/loss/matches subquery below GROUP BYs the ENTIRE elo_history
// table (every match, every player, forever) - there's no WHERE to narrow
// it, because the leaderboard needs every player's totals, not one. EXPLAIN
// against the live DB confirms this is already a full scan (286 rows today)
// - not slow yet, but its cost is tied to total matches ever played across
// the whole server, which only ever grows, unlike almost every other query
// in this codebase (which scale with one player's own data or a page of
// results). No index fixes a GROUP BY over an entire table; the real
// long-term answer would be a maintained wins/losses/matches counter
// written incrementally by the game server alongside skill_rating itself
// (same table player_elo already lives in), which is outside this
// website's own codebase to change. Cached here instead, same short-TTL
// in-memory pattern adminDb.isAdmin()/whitelistDb.isWhitelisted() already
// use for a value that's expensive to recompute but doesn't need to be
// live-to-the-second - a rating only moves once a match finishes, so a few
// seconds of staleness on the leaderboard is imperceptible, and this turns
// N concurrent leaderboard page loads into one real query instead of N.
const LEADERBOARD_CACHE_TTL_MS = 30 * 1000;

// One ladder per game mode, the same as the launcher's Rankings page
// (5 Oct 2026). Competitive 5v5 and Wingman 2v2 each have their own rating
// table and their own ten placement matches. League is a team
// ladder and has its own function further down.
const LADDER_TABLES = { competitive: "player_elo", wingman: "player_elo_wingman" };
const leaderboardCache = new Map(); // mode -> { rows, expiresAt }

function ladderMode(mode) {
  return Object.hasOwn(LADDER_TABLES, mode) ? mode : "competitive";
}

// A table the website's database account cannot read yet (the Wingman and
// league tables need sql/migrations/leaderboard_modes_grants.sql run once) or
// that an older database does not have. The page then shows "not available
// yet" for that mode instead of an error for the whole leaderboard.
function isMissingTableOrGrant(e) {
  return Boolean(e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "ER_TABLEACCESS_DENIED_ERROR" || e.code === "ER_BAD_FIELD_ERROR"));
}

// The leaderboard.
async function getLeaderboard(limit, mode) {
  if (!REMOTE_MODE && !isConfigured()) return [];
  const cappedLimit = Math.min(Math.max(Number(limit) || 200, 1), 200);
  const ladder = ladderMode(mode);

  const hit = leaderboardCache.get(ladder);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.rows.slice(0, cappedLimit);
  }

  // This 30s cache absorbs repeat calls either way - in remote mode it's
  // what keeps every leaderboard page view from needing a network round
  // trip to the VPS, not just every DB query (the VPS's own copy of this
  // function has this exact same cache too).
  let shaped;
  if (REMOTE_MODE) {
    shaped = await callRpc("eloDb", "getLeaderboard", [200, ladder]);
  } else {
    const pool = getPool();
    let rows;
    try {
      // The table name comes from LADDER_TABLES above, never from the request.
      [rows] = await pool.query(
        `SELECT CAST(pe.steam_id AS CHAR) AS steam_id, pe.skill_rating, COALESCE(NULLIF(p.display_name, ''), p.persona_name, '') AS persona_name,
                COALESCE(h.wins, 0) AS wins, COALESCE(h.losses, 0) AS losses, COALESCE(h.matches, 0) AS matches
         FROM ${LADDER_TABLES[ladder]} pe
         LEFT JOIN website_players p ON p.steam_id = pe.steam_id
         LEFT JOIN (
           SELECT steam_id,
                  SUM(CASE WHEN rounds_won > rounds_lost THEN 1 ELSE 0 END) AS wins,
                  SUM(CASE WHEN rounds_won < rounds_lost THEN 1 ELSE 0 END) AS losses,
                  COUNT(*) AS matches
           FROM elo_history WHERE mode = ? GROUP BY steam_id
         ) h ON h.steam_id = pe.steam_id
         WHERE pe.placement_matches_played >= ?
         ORDER BY pe.skill_rating DESC, pe.steam_id ASC
         LIMIT 200`,
        [ladder, PLACEMENT_MATCH_COUNT]
      );
    } catch (e) {
      if (ladder === "competitive" || !isMissingTableOrGrant(e)) throw e;
      console.error(`Leaderboard for ${ladder} is not readable yet (${e.code}). Run sql/migrations/leaderboard_modes_grants.sql.`);
      rows = [];
    }
    shaped = rows.map((row) => ({
      steamId: row.steam_id,
      personaName: row.persona_name || null,
      skillRating: Number(row.skill_rating),
      rankTier: rankTierForRating(Number(row.skill_rating)),
      wins: Number(row.wins),
      losses: Number(row.losses),
      matches: Number(row.matches),
      winRate: row.matches > 0 ? Math.round((Number(row.wins) / Number(row.matches)) * 100) : null
    }));
  }
  leaderboardCache.set(ladder, { rows: shaped, expiresAt: Date.now() + LEADERBOARD_CACHE_TTL_MS });
  return shaped.slice(0, cappedLimit);
}

// League: teams, ranked by league points in the season that is
// running now (or the newest one if none is running). Read from the same
// tables the launcher's Team > Leaderboard page uses. Cached like the ladders.
let leagueCache = null; // { value, expiresAt }

// The leaderboard of the league.
async function getLeagueLeaderboard() {
  const empty = { season: null, teams: [] };
  if (!REMOTE_MODE && !isConfigured()) return empty;
  if (leagueCache && leagueCache.expiresAt > Date.now()) return leagueCache.value;

  let value;
  if (REMOTE_MODE) {
    try {
      value = (await callRpc("eloDb", "getLeagueLeaderboard", [])) || empty;
    } catch (e) {
      // The VPS copy of the server folder is older than this one and does not
      // know this call yet. Show an empty league table rather than an error.
      console.error("League leaderboard is not available from the DB API yet:", e.message);
      return empty;
    }
  } else {
    const pool = getPool();
    try {
      const [seasons] = await pool.query(
        `SELECT season_id, name, starts_at, ends_at, status FROM team_seasons
         ORDER BY (status = 'running') DESC, (status = 'finished') DESC, starts_at DESC LIMIT 1`
      );
      if (!seasons.length) {
        value = empty;
      } else {
        const season = seasons[0];
        const [rows] = await pool.query(
          `SELECT t.team_id, t.name, t.tag, sp.points, sp.wins, sp.losses, sp.round_diff, sp.matches_played
           FROM team_season_points sp
           JOIN teams t ON t.team_id = sp.team_id
           WHERE sp.team_season_id = ? AND t.disbanded_at = 0 AND sp.matches_played > 0
           ORDER BY sp.points DESC, sp.round_diff DESC, sp.wins DESC, t.team_id ASC
           LIMIT 200`,
          [season.season_id]
        );
        value = {
          season: { name: season.name || "", status: season.status, startsAt: Number(season.starts_at), endsAt: Number(season.ends_at) },
          teams: rows.map((row) => ({
            teamId: Number(row.team_id),
            name: row.name,
            tag: row.tag || "",
            points: Number(row.points),
            wins: Number(row.wins),
            losses: Number(row.losses),
            roundDiff: Number(row.round_diff),
            matchesPlayed: Number(row.matches_played)
          }))
        };
      }
    } catch (e) {
      if (!isMissingTableOrGrant(e)) throw e;
      console.error(`League leaderboard is not readable yet (${e.code}). Run sql/migrations/leaderboard_modes_grants.sql.`);
      value = empty;
    }
  }
  leagueCache = { value, expiresAt: Date.now() + LEADERBOARD_CACHE_TTL_MS };
  return value;
}

// The launcher never shows a rating, or how much it moved, for a placement
// match: the row says "Placement" instead. The website must not leak those
// numbers either (5 Oct 2026), so they are removed here, on the server, and
// never reach the browser at all.
function hidePlacementRatings(matches) {
  return matches.map((m) => (m.wasPlacementMatch ? { ...m, eloBefore: null, eloAfter: null, eloDelta: null } : m));
}

// A player's matches.
async function getMatchHistory(steamId, limit) {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT match_id, elo_before, elo_after, elo_delta, kills, deaths, damage,
            rounds_won, rounds_lost, disconnected, was_placement_match, timestamp, map_name, mode
     FROM elo_history
     WHERE steam_id = ?
     ORDER BY timestamp DESC
     LIMIT ?`,
    [steamId, Math.min(Math.max(Number(limit) || 20, 1), 100)]
  );
  return hidePlacementRatings(rows.map((row) => ({
    matchId: row.match_id,
    // competitive, wingman or league - the page tags Wingman and League rows.
    mode: row.mode || "competitive",
    // Real CS map (de_mirage, de_inferno, ...) as reported by the game
    // server - only populated on matches played after that server started
    // sending it, so older rows fall back to '' and the client derives a
    // "Map N" slot label from matchId instead (see js/matchHistory.js).
    mapName: row.map_name || "",
    eloBefore: row.elo_before,
    eloAfter: row.elo_after,
    eloDelta: row.elo_delta,
    kills: row.kills,
    deaths: row.deaths,
    damage: row.damage,
    roundsWon: row.rounds_won,
    roundsLost: row.rounds_lost,
    result: row.rounds_won > row.rounds_lost ? "win" : row.rounds_won < row.rounds_lost ? "loss" : "tie",
    disconnected: Boolean(row.disconnected),
    wasPlacementMatch: Boolean(row.was_placement_match),
    timestamp: row.timestamp
  })));
}

// A player's numbers over all matches.
async function getCareerStats(steamId) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS matches,
            COALESCE(SUM(kills), 0) AS kills,
            COALESCE(SUM(deaths), 0) AS deaths,
            COALESCE(SUM(damage), 0) AS damage,
            COALESCE(SUM(rounds_won + rounds_lost), 0) AS rounds,
            COALESCE(SUM(CASE WHEN rounds_won > rounds_lost THEN 1 ELSE 0 END), 0) AS wins,
            COALESCE(SUM(CASE WHEN rounds_won < rounds_lost THEN 1 ELSE 0 END), 0) AS losses
     FROM elo_history
     WHERE steam_id = ? AND mode = 'competitive'`,
    [steamId]
  );
  const row = rows[0] || { matches: 0, kills: 0, deaths: 0, damage: 0, rounds: 0, wins: 0, losses: 0 };
  const matches = Number(row.matches);
  const kills = Number(row.kills);
  const deaths = Number(row.deaths);
  const damage = Number(row.damage);
  const rounds = Number(row.rounds);
  return {
    matches,
    kills,
    deaths,
    wins: Number(row.wins),
    losses: Number(row.losses),
    winRate: matches > 0 ? Math.round((Number(row.wins) / matches) * 100) : null,
    kd: deaths > 0 ? Math.round((kills / deaths) * 100) / 100 : kills > 0 ? kills : 0,
    // Average Damage per Round - the standard CS skill benchmark alongside
    // K/D, used as one of the radar chart axes on the Stats tab.
    adr: rounds > 0 ? Math.round(damage / rounds) : 0
  };
}

const localExports = { getEloProfile, getLeaderboard, getLeagueLeaderboard, getMatchHistory, getCareerStats, hidePlacementRatings };

// In DB_MODE=remote, every export except the two leaderboards proxies to the
// VPS's internal DB API instead of querying MySQL directly. getLeaderboard
// keeps its own wrapper above (see its REMOTE_MODE branch) so the existing
// 30s in-process cache still absorbs repeat calls instead of adding a
// network round trip to every leaderboard page view.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("eloDb", localExports, ["getEloProfile", "getMatchHistory", "getCareerStats"])
  : localExports;
