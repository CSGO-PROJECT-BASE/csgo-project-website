"use strict";

// Live player numbers for the home page (2 Nov 2026).
//
// The launcher's host counts, every minute, how many players are online,
// searching for a match and in a match, and saves each minute in the
// stats_minute table (launcher src/stats_service.cpp). It is the same
// database the website already reads players from, so the website reads the
// newest minute straight from there: no change to the host, and no token.
//
// The total is everyone who has ever signed in to CS:GO Project (the
// players table).
//
// Needs sql/migrations/live_numbers.sql run once (it only lets the website's
// read-only account read stats_minute). Until then only the total shows.

const { getPool, isConfigured } = require("./db");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";

// The host saves a minute every minute. Anything older than this means the
// host is not counting right now, so the live numbers are not shown as
// "right now".
const FRESH_SECONDS = 5 * 60;

let warnedNoAccess = false;

function noAccess(e) {
  return e && (e.code === "ER_TABLEACCESS_DENIED_ERROR" || e.errno === 1142 || e.code === "ER_NO_SUCH_TABLE");
}

// -> { players, online, searching, inMatch, minuteAt, fresh }
// Live figures are null when they can't be read or are too old.
async function getLiveNumbers() {
  const out = { players: null, online: null, searching: null, inMatch: null, minuteAt: null, fresh: false };
  if (!isConfigured()) return out;
  const pool = getPool();
  const [[total]] = await pool.query("SELECT COUNT(*) AS n FROM website_players");
  out.players = Number(total.n) || 0;
  try {
    const [rows] = await pool.query(
      `SELECT minute_at, online, searching, in_match, UNIX_TIMESTAMP() AS now_at
       FROM stats_minute ORDER BY minute_at DESC LIMIT 1`
    );
    const row = rows[0];
    if (row) {
      out.minuteAt = Number(row.minute_at);
      // Both times come from the database, so the website's own clock
      // being a bit out makes no difference.
      out.fresh = Number(row.now_at) - out.minuteAt <= FRESH_SECONDS;
      if (out.fresh) {
        out.online = Number(row.online) || 0;
        out.searching = Number(row.searching) || 0;
        out.inMatch = Number(row.in_match) || 0;
      }
    }
  } catch (e) {
    if (!noAccess(e)) throw e;
    if (!warnedNoAccess) {
      warnedNoAccess = true;
      console.warn(
        "liveNumbersDb: the website can't read stats_minute yet. Run sql/migrations/live_numbers.sql on the " +
          "database host. Until then the home page shows only the total number of players."
      );
    }
  }
  return out;
}

const localExports = { getLiveNumbers, FRESH_SECONDS };

module.exports = REMOTE_MODE
  ? makeRemoteProxy("liveNumbersDb", localExports, ["getLiveNumbers"], { getLiveNumbers: 30 * 1000 })
  : localExports;
