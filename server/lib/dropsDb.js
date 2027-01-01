"use strict";

// The daily drop limit's data (sql/migrations/supporter_roles.sql):
// drop_daily_usage (running total per player per UK day) and drop_claims
// (what each finished match paid out). Only ever called by the internal DB
// API's game-server routes (server/db-api/index.js) - the game servers ask
// here how many drops a player has left, then record what a match gave.
//
// Counted drops are cases, souvenir packages and sticker capsules. Skins are
// never limited; they are only recorded.

const { getPool, isConfigured } = require("./writeDb");
const { ukDate, allowedDrops } = require("./supporterRoles");

function requireDb() {
  if (!isConfigured()) throw new Error("Write DB is not configured");
}

// How many counted drops this player has had today (UK day).
async function getDailyUsage(steamId, date = ukDate()) {
  requireDb();
  const [rows] = await getPool().query("SELECT drops_used FROM drop_daily_usage WHERE steam_id = ? AND uk_date = ?", [
    steamId,
    date
  ]);
  return rows[0] ? Number(rows[0].drops_used) : 0;
}

// Records one player's payout from one finished match and says how many of
// the counted drops they may actually have. Safe to call twice for the same
// match: the second call changes nothing and returns the first answer, which
// is what lets a game server retry after a network blip.
//
//   claimKey   unique per finished match (the plugin builds it from the
//              match id, server and end time)
//   requested  counted drops the match rolled for this player
//   skins      skins given (recorded, never limited)
//   limit      the daily limit
// -> { allowed, used, limit, duplicate }
//
// HOW TWO SERVERS FINISHING AT ONCE ARE KEPT APART. Every claim for a player
// first locks that player's row for today in drop_daily_usage, so claims for
// the same player run one after another and can never both spend the same
// remaining allowance. Nothing else is locked: drop_claims is only read
// normally and then inserted into, so claims for different players never
// wait on each other (locking reads on drop_claims caused deadlocks when ten
// servers finished at the same moment in testing).
async function claimDrops(params) {
  // A deadlock is still possible in theory under heavy load; InnoDB rolls the
  // loser back cleanly, so trying again is always safe.
  for (let attempt = 1; ; attempt++) {
    try {
      return await claimOnce(params);
    } catch (e) {
      if (e && (e.code === "ER_LOCK_DEADLOCK" || e.code === "ER_LOCK_WAIT_TIMEOUT") && attempt < 4) continue;
      throw e;
    }
  }
}

// Counts today's drops once, however often it is asked.
async function claimOnce({ claimKey, steamId, result, requested, skins, role, server, limit, date = ukDate() }) {
  requireDb();
  const conn = await getPool().getConnection();
  const now = Math.floor(Date.now() / 1000);
  try {
    // Make sure today's row exists before the transaction, so the lock below
    // is a plain row lock.
    await conn.query(
      "INSERT IGNORE INTO drop_daily_usage (steam_id, uk_date, drops_used, updated_at) VALUES (?, ?, 0, ?)",
      [steamId, date, now]
    );

    // READ COMMITTED: no gap locks, so claims for different players (and
    // the unique-key check on drop_claims) never block each other.
    await conn.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await conn.beginTransaction();
    const [usage] = await conn.query(
      "SELECT drops_used FROM drop_daily_usage WHERE steam_id = ? AND uk_date = ? FOR UPDATE",
      [steamId, date]
    );
    const usedBefore = usage[0] ? Number(usage[0].drops_used) : 0;

    const [existing] = await conn.query("SELECT allowed, uk_date FROM drop_claims WHERE claim_key = ? AND steam_id = ?", [
      claimKey,
      steamId
    ]);
    if (existing[0]) {
      await conn.commit();
      const sameDay = existing[0].uk_date === date;
      return {
        allowed: Number(existing[0].allowed),
        used: sameDay ? usedBefore : await getDailyUsage(steamId, existing[0].uk_date),
        limit,
        duplicate: true
      };
    }

    const allowed = allowedDrops(requested, usedBefore, limit);
    await conn.query(
      "UPDATE drop_daily_usage SET drops_used = drops_used + ?, updated_at = ? WHERE steam_id = ? AND uk_date = ?",
      [allowed, now, steamId, date]
    );
    await conn.query(
      `INSERT INTO drop_claims (claim_key, steam_id, uk_date, role, result, requested, allowed, skins, server, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [claimKey, steamId, date, role || "player", result, requested, allowed, skins || 0, server || "", now]
    );
    await conn.commit();
    return { allowed, used: usedBefore + allowed, limit, duplicate: false };
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      // The connection is going back to the pool either way.
    }
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { getDailyUsage, claimDrops };
