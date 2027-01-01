"use strict";

// Backs the "About" card on the profile page. "Joined" reads players.created_at
// (populated by the game server, same as everything else in eloDb.js) - it's
// read-only here. Country/age/favorite map/play style have no such source, so
// they're self-reported into website_player_profile, a website-owned table on
// the write pool (see sql/migrations/website_extensions.sql for the grant it needs).
const { getPool, isConfigured } = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const MAX_TEXT_LEN = 32;

async function getJoinedAt(steamId) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query("SELECT created_at FROM website_players WHERE steam_id = ?", [steamId]);
  return rows[0] ? Number(rows[0].created_at) : null;
}

async function getAboutOverrides(steamId) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT country, favorite_map, play_style FROM website_player_profile WHERE steam_id = ?",
    [steamId]
  );
  if (!rows[0]) return null;
  return {
    country: rows[0].country || null,
    favoriteMap: rows[0].favorite_map || null,
    playStyle: rows[0].play_style || null
  };
}

function sanitizeText(value) {
  return String(value == null ? "" : value).trim().slice(0, MAX_TEXT_LEN);
}

// 22 Dec 2026: the profile no longer asks for an age. It was shown publicly
// and nothing used it, and players can be as young as 13. Any age sent is
// ignored; the ages already stored are cleared by
// sql/migrations/clear_profile_ages.sql once the owner says yes.

async function upsertAbout(steamId, fields) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const pool = getPool();
  const favoriteMap = sanitizeText(fields.favoriteMap);
  const playStyle = sanitizeText(fields.playStyle);
  const now = Math.floor(Date.now() / 1000);
  await pool.query(
    `INSERT INTO website_player_profile (steam_id, favorite_map, play_style, updated_at)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE favorite_map = VALUES(favorite_map),
       play_style = VALUES(play_style), updated_at = VALUES(updated_at)`,
    [steamId, favoriteMap, playStyle, now]
  );
}

const localExports = { getJoinedAt, getAboutOverrides, upsertAbout };

// In DB_MODE=remote, every export here proxies to the VPS's internal DB API
// instead of querying MySQL directly - see server/lib/dbApiClient.js.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("profileDb", localExports, ["getJoinedAt", "getAboutOverrides", "upsertAbout"])
  : localExports;
