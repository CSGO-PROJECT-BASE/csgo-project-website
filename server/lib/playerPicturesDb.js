"use strict";

// The Steam picture addresses the host saves (23 Dec 2026): players column
// steam_avatar_url, read through the website_players view like everything
// else about players. Empty means the host knows none.
//
// The view only has the column after the new host is live AND
// sql/migrations/website_players_view_pictures.sql has been run. Until then
// this query fails, and playerPictures.js carries on without it.
const { getPool, isConfigured } = require("./db");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";
const MOST_AT_ONCE = 500;

// A player we have no name for is left out, so Steam is asked for both.
// Plain objects, not a Map: the answer travels over the DB API as JSON.
async function getSavedPictures(steamIds) {
  if (!isConfigured()) return [];
  const ids = (Array.isArray(steamIds) ? steamIds : []).filter((id) => /^\d{17}$/.test(id)).slice(0, MOST_AT_ONCE);
  if (!ids.length) return [];
  const [rows] = await getPool().query(
    "SELECT CAST(steam_id AS CHAR) AS steam_id, steam_avatar_url FROM website_players " +
      "WHERE steam_id IN (?) AND steam_avatar_url <> '' AND COALESCE(NULLIF(display_name, ''), persona_name) <> ''",
    [ids]
  );
  return rows.map((row) => ({ steamId: row.steam_id, avatarUrl: row.steam_avatar_url }));
}

const localExports = { getSavedPictures };

module.exports = REMOTE_MODE ? makeRemoteProxy("playerPicturesDb", localExports, ["getSavedPictures"]) : localExports;
