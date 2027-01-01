// Saves and reads messages, only between friends.

"use strict";

const { getPool: getWritePool, isConfigured } = require("./writeDb");
const { areFriends } = require("./friendsDb");
const { makeRemoteProxy } = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const MAX_MESSAGE_LENGTH = 2000;

// The messages between two friends.
async function listMessages(steamId, otherSteamId, limit) {
  if (!isConfigured()) return [];
  if (!(await areFriends(steamId, otherSteamId))) return [];

  const pool = getWritePool();
  const [rows] = await pool.query(
    `SELECT message_id, CAST(sender_steam_id AS CHAR) AS sender_steam_id,
            CAST(recipient_steam_id AS CHAR) AS recipient_steam_id, body, sent_at, read_at
     FROM website_chat_messages
     WHERE (sender_steam_id = ? AND recipient_steam_id = ?) OR (sender_steam_id = ? AND recipient_steam_id = ?)
     ORDER BY sent_at DESC
     LIMIT ?`,
    [steamId, otherSteamId, otherSteamId, steamId, Math.min(Math.max(Number(limit) || 50, 1), 200)]
  );
  return rows
    .reverse()
    .map((r) => ({
      messageId: r.message_id,
      senderSteamId: r.sender_steam_id,
      recipientSteamId: r.recipient_steam_id,
      body: r.body,
      sentAt: r.sent_at,
      read: r.read_at != null
    }));
}

// The list of conversations.
async function listConversations(steamId) {
  if (!isConfigured()) return [];

  const pool = getWritePool();
  const [rows] = await pool.query(
    `SELECT CAST(f.friend_steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(p.display_name, ''), p.persona_name) AS persona_name, p.last_seen_at,
            m.body AS last_body, m.sent_at AS last_sent_at, m.sender_steam_id AS last_sender,
            (SELECT COUNT(*) FROM website_chat_messages
              WHERE sender_steam_id = f.friend_steam_id AND recipient_steam_id = f.steam_id AND read_at IS NULL) AS unread
     FROM friends f
     JOIN website_players p ON p.steam_id = f.friend_steam_id
     LEFT JOIN website_chat_messages m ON m.message_id = (
       SELECT message_id FROM website_chat_messages
       WHERE (sender_steam_id = f.steam_id AND recipient_steam_id = f.friend_steam_id)
          OR (sender_steam_id = f.friend_steam_id AND recipient_steam_id = f.steam_id)
       ORDER BY sent_at DESC LIMIT 1
     )
     WHERE f.steam_id = ? AND f.status = 1
     ORDER BY (m.sent_at IS NULL), m.sent_at DESC, p.persona_name`,
    [steamId]
  );
  return rows.map((r) => ({
    steamId: r.steam_id,
    personaName: r.persona_name,
    lastSeenAt: r.last_seen_at,
    lastMessage: r.last_body,
    lastSentAt: r.last_sent_at,
    lastMessageWasMine: r.last_sender != null && String(r.last_sender) === String(steamId),
    unread: Number(r.unread) || 0
  }));
}

async function sendMessage(senderSteamId, recipientSteamId, body) {
  // Without this, an unconfigured write DB falls through to getWritePool()
  // below, which happily hands back a pool built from undefined host/user/
  // db env vars - the query then throws an unhandled connection error
  // instead of the clean { ok: false } every other failure path here returns.
  if (!isConfigured()) return { ok: false, error: "Chat is temporarily unavailable." };
  const trimmed = (body || "").trim();
  if (!trimmed) return { ok: false, error: "Message can't be empty." };
  if (trimmed.length > MAX_MESSAGE_LENGTH) return { ok: false, error: "Message is too long." };
  if (senderSteamId === recipientSteamId) return { ok: false, error: "You can't message yourself." };
  if (!(await areFriends(senderSteamId, recipientSteamId))) {
    return { ok: false, error: "You can only message accepted friends." };
  }

  const writePool = getWritePool();
  const sentAt = Math.floor(Date.now() / 1000);
  const [result] = await writePool.query(
    "INSERT INTO website_chat_messages (sender_steam_id, recipient_steam_id, body, sent_at) VALUES (?, ?, ?, ?)",
    [senderSteamId, recipientSteamId, trimmed, sentAt]
  );
  return {
    ok: true,
    message: { messageId: result.insertId, senderSteamId, recipientSteamId, body: trimmed, sentAt, read: false }
  };
}

async function markRead(steamId, otherSteamId) {
  if (!isConfigured()) return { ok: false, error: "Chat is temporarily unavailable." };
  const writePool = getWritePool();
  await writePool.query(
    "UPDATE website_chat_messages SET read_at = ? WHERE sender_steam_id = ? AND recipient_steam_id = ? AND read_at IS NULL",
    [Math.floor(Date.now() / 1000), otherSteamId, steamId]
  );
  return { ok: true };
}

const localExports = { listMessages, listConversations, sendMessage, markRead };

// In DB_MODE=remote, every export here proxies to the VPS's internal DB API
// instead of querying MySQL directly - see server/lib/dbApiClient.js.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("chatDb", localExports, ["listMessages", "listConversations", "sendMessage", "markRead"])
  : localExports;
