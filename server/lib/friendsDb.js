// Friend links, and when a friend was last seen.

"use strict";

const { getPool } = require("./db");
const { getPool: getWritePool } = require("./writeDb");
const { isConfigured } = require("./db");
const { makeRemoteProxy } = require("./dbApiClient");
const { escapeLikePattern } = require("./sqlLike");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const ONLINE_WINDOW_SECONDS = 5 * 60;

async function getFriendsPresence(steamId) {
  if (!isConfigured()) return { total: 0, online: 0 };
  const pool = getPool();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN p.last_seen_at >= ? THEN 1 ELSE 0 END) AS online
     FROM friends f
     JOIN website_players p ON p.steam_id = f.friend_steam_id
     WHERE f.steam_id = ? AND f.status = 1`,
    [nowSeconds - ONLINE_WINDOW_SECONDS, steamId]
  );
  const row = rows[0] || { total: 0, online: 0 };
  return { total: Number(row.total) || 0, online: Number(row.online) || 0 };
}

async function searchPlayers(query, excludeSteamId) {
  if (!isConfigured() || !query) return [];
  const pool = getPool();
  const numericId = /^\d+$/.test(query) ? query : "0";
  // 10 Nov 2026 sweep: "auth_token <> ''" is the same rule as whitelistDb.js.
  // Players who have signed in with the launcher are let into the website,
  // so they have to be findable here too, or nobody can add them as a friend.
  const [rows] = await pool.query(
    `SELECT CAST(p.steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name
     FROM website_players p
     WHERE (p.persona_name LIKE CONCAT('%', ?, '%') OR p.display_name LIKE CONCAT('%', ?, '%') OR p.steam_id = ?)
       AND p.steam_id != ?
       AND (
         EXISTS (SELECT 1 FROM invite_redemptions ir WHERE ir.steam_id = p.steam_id)
         OR EXISTS (SELECT 1 FROM admin_whitelist aw WHERE aw.steam_id = p.steam_id)
         OR p.has_launcher = 1
       )
     ORDER BY p.persona_name, p.steam_id
     LIMIT 25`,
    [escapeLikePattern(query), escapeLikePattern(query), numericId, excludeSteamId]
  );
  return rows.map((r) => ({ steamId: r.steam_id, personaName: r.persona_name }));
}

// A player's friends and requests.
async function listFriendLinks(steamId) {
  if (!isConfigured()) return [];
  const pool = getPool();

  const [ownRows] = await pool.query(
    `SELECT CAST(f.friend_steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name, f.status, f.added_at, p.last_seen_at
     FROM friends f JOIN website_players p ON p.steam_id = f.friend_steam_id
     WHERE f.steam_id = ? ORDER BY p.persona_name`,
    [steamId]
  );
  const links = ownRows.map((r) => ({
    steamId: r.steam_id,
    personaName: r.persona_name,
    state: Number(r.status) === 1 ? "accepted" : "outgoing",
    addedAt: r.added_at,
    lastSeenAt: r.last_seen_at
  }));

  const [incomingRows] = await pool.query(
    `SELECT CAST(f.steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name, f.added_at, p.last_seen_at
     FROM friends f JOIN website_players p ON p.steam_id = f.steam_id
     WHERE f.friend_steam_id = ? AND f.status = 0 ORDER BY f.added_at DESC`,
    [steamId]
  );
  for (const r of incomingRows) {
    links.push({
      steamId: r.steam_id,
      personaName: r.persona_name,
      state: "incoming",
      addedAt: r.added_at,
      lastSeenAt: r.last_seen_at
    });
  }
  return links;
}

async function areFriends(steamIdA, steamIdB) {
  if (!isConfigured()) return false;
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT 1 FROM friends WHERE steam_id = ? AND friend_steam_id = ? AND status = 1 LIMIT 1",
    [steamIdA, steamIdB]
  );
  return rows.length > 0;
}

// Sends a friend request, or accepts the one that was already there.
async function sendFriendRequest(fromSteamId, toSteamId) {
  if (fromSteamId === toSteamId) {
    return { ok: false, error: "You cannot send a friend request to yourself." };
  }
  const pool = getPool();
  const writePool = getWritePool();

  const [targetRows] = await pool.query("SELECT 1 FROM website_players WHERE steam_id = ?", [toSteamId]);
  if (!targetRows.length) {
    return { ok: false, error: "That player has not registered with the community yet." };
  }

  // The existing/reverse checks and the resulting write must happen on one
  // locked connection - otherwise two near-simultaneous mutual requests
  // (A->B and B->A) can both read "no reverse pending" before either writes,
  // producing two one-directional rows instead of an auto-accepted
  // friendship. FOR UPDATE locks any row already involving this pair so a
  // concurrent call blocks until this transaction commits or rolls back.
  const conn = await writePool.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query(
      "SELECT status FROM friends WHERE steam_id = ? AND friend_steam_id = ? FOR UPDATE",
      [fromSteamId, toSteamId]
    );
    if (existing.length) {
      await conn.rollback();
      return {
        ok: false,
        error: Number(existing[0].status) === 1
          ? "You are already friends with that player."
          : "A friend request is already pending for that player."
      };
    }

    const [reverse] = await conn.query(
      "SELECT status FROM friends WHERE steam_id = ? AND friend_steam_id = ? AND status = 0 FOR UPDATE",
      [toSteamId, fromSteamId]
    );
    if (reverse.length) {
      const result = await acceptFriendRequestOnConnection(conn, fromSteamId, toSteamId);
      if (result.ok) {
        await conn.commit();
      } else {
        await conn.rollback();
      }
      return result;
    }

    await conn.query("INSERT INTO friends (steam_id, friend_steam_id, status, added_at) VALUES (?, ?, 0, ?)", [
      fromSteamId,
      toSteamId,
      Math.floor(Date.now() / 1000)
    ]);
    await conn.commit();
    return { ok: true };
  } catch (e) {
    return failedFriendWrite(conn, "sendFriendRequest", e);
  } finally {
    conn.release();
  }
}

// A database error inside one of the friend transactions. The raw MySQL
// message used to be handed back as the player-facing error (it went
// straight into the 400 reply), which showed players table and column
// names. It is logged here instead and the player gets a plain sentence.
// The rollback is guarded too: on a dropped connection it throws as well,
// and that used to turn the friendly { ok: false } into a thrown error.
async function failedFriendWrite(conn, where, e) {
  console.error(`friendsDb.${where} failed:`, e && e.message);
  try {
    await conn.rollback();
  } catch {
    // The connection is going back to the pool either way.
  }
  return { ok: false, error: "Something went wrong. Please try again in a moment." };
}

// Shared by acceptFriendRequest and sendFriendRequest's auto-accept path
// (mutual request) - runs on a connection whose transaction the caller owns,
// so the pending-check and the writes are always atomic with whatever else
// the caller locked in the same transaction.
async function acceptFriendRequestOnConnection(conn, ownerSteamId, fromSteamId) {
  const [pending] = await conn.query(
    "SELECT 1 FROM friends WHERE steam_id = ? AND friend_steam_id = ? AND status = 0 FOR UPDATE",
    [fromSteamId, ownerSteamId]
  );
  if (!pending.length) {
    return { ok: false, error: "That friend request is no longer available." };
  }

  const now = Math.floor(Date.now() / 1000);
  await conn.query("UPDATE friends SET status = 1, added_at = ? WHERE steam_id = ? AND friend_steam_id = ?", [
    now,
    fromSteamId,
    ownerSteamId
  ]);
  await conn.query(
    "INSERT INTO friends (steam_id, friend_steam_id, status, added_at) VALUES (?, ?, 1, ?) " +
      "ON DUPLICATE KEY UPDATE status = 1, added_at = VALUES(added_at)",
    [ownerSteamId, fromSteamId, now]
  );
  return { ok: true };
}

async function acceptFriendRequest(ownerSteamId, fromSteamId) {
  const writePool = getWritePool();
  const conn = await writePool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await acceptFriendRequestOnConnection(conn, ownerSteamId, fromSteamId);
    if (result.ok) {
      await conn.commit();
    } else {
      await conn.rollback();
    }
    return result;
  } catch (e) {
    return failedFriendWrite(conn, "acceptFriendRequest", e);
  } finally {
    conn.release();
  }
}

async function removeFriendLink(ownerSteamId, otherSteamId) {
  const writePool = getWritePool();
  await writePool.query(
    "DELETE FROM friends WHERE (steam_id = ? AND friend_steam_id = ?) OR (steam_id = ? AND friend_steam_id = ?)",
    [ownerSteamId, otherSteamId, otherSteamId, ownerSteamId]
  );
  return { ok: true };
}

const localExports = {
  getFriendsPresence,
  searchPlayers,
  listFriendLinks,
  areFriends,
  sendFriendRequest,
  acceptFriendRequest,
  removeFriendLink
};

// In DB_MODE=remote, every export here proxies to the VPS's internal DB API
// instead of querying MySQL directly - see server/lib/dbApiClient.js.
// sendFriendRequest/acceptFriendRequest's transactions (SELECT...FOR UPDATE,
// commit/rollback) stay entirely inside the single RPC call this makes, so
// the concurrency-correctness they exist for is unaffected either way.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("friendsDb", localExports, [
      "getFriendsPresence",
      "searchPlayers",
      "listFriendLinks",
      "areFriends",
      "sendFriendRequest",
      "acceptFriendRequest",
      "removeFriendLink"
    ])
  : localExports;
