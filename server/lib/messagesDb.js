"use strict";

// Messages and tickets for players with no Discord (22 Dec 2026,
// sql/migrations/player_messages.sql). Built like server/lib/banAppealsDb.js.
//
// HOW IT WORKS
//   1. A signed-in player (or someone doing the website join check) opens a
//      ticket or answers one on /messages.html (server/routes/messages.js).
//   2. Every minute the Discord bot (cogs/player_messages.py) asks the
//      internal DB API (POST /bot/rpc) for new tickets and new player
//      messages, opens a staff ticket channel and copies the words in
//      (listForBot, markTicketOpen, markRelayed).
//   3. Staff press Reply in that channel (staffReply). The player sees it on
//      the page. Staff may also send a notice to a player (staffNotice).
//   4. The bot tells the host how many unread messages a player has
//      (unreadFor), for the count on the launcher's Messages button. Never
//      the words.
//
// THE RULES
//   * A player only ever sees their own threads, and staff show as "Staff".
//   * One open ticket at a time (the open_slot column is unique, so even 30
//     sends at once make one), and at most 3 new tickets in 24 hours.
//   * At most MAX_OPEN_TICKETS website tickets open in all (Discord allows 500
//     channels in a server): over that, players are asked to try later. The
//     last places are kept for players who already have a game account: a
//     player with none can only open one while fewer than NEWCOMER_PLACES are
//     open (round 3, 23 Dec 2026). The count and the new ticket happen under
//     one database lock, so 300 at once still stop at the limit.
//   * At most TICKETS_PER_CONNECTION_A_DAY new tickets from one internet
//     connection in 24 hours, whoever is signed in (only a scrambled form of
//     the address is kept, never the address).
//   * At most 30 messages from a player in 24 hours, 2,000 characters each.
//   * A closed thread can be read but not answered.

const writeDb = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";
const DAY = 24 * 60 * 60;
const MAX_BODY = 2000;
const MAX_TOPIC = 80;
const MAX_STAFF_NAME = 64;
const TICKETS_A_DAY = 3;
const POSTS_A_DAY = 30;
const MAX_OPEN_TICKETS = 40;
const NEWCOMER_PLACES = 30;
const TICKETS_PER_CONNECTION_A_DAY = 5;
const OPEN_LOCK = "cs_player_threads_open";
const TOPICS = ["Signing in or my code", "Bug or crash", "Report a player", "My account or items", "Something else"];

let warnedNoTable = false;

function now() {
  return Math.floor(Date.now() / 1000);
}

function noTable(e) {
  return e && (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146);
}

function migrationNeeded() {
  const err = new Error("migration_needed: run sql/migrations/player_messages.sql");
  err.code = "MIGRATION_NEEDED";
  err.migration = "sql/migrations/player_messages.sql";
  return err;
}

function bad(why) {
  const err = new Error(`bad request: ${why}`);
  err.status = 400;
  return err;
}

function steamArg(value) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!/^7656119[0-9]{10}$/.test(id)) throw bad("steam id");
  return id;
}

function idArg(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 4294967295) throw bad("thread id");
  return n;
}

function droppedChar(code) {
  return (
    (code < 32 && code !== 10) ||
    code === 127 ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function cleanText(value, max) {
  const text = String(value == null ? "" : value).replace(/\r\n?/g, "\n");
  let out = "";
  for (const ch of text) {
    if (!droppedChar(ch.codePointAt(0))) out += ch;
  }
  return out.replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

function hasWords(text) {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length >= 2;
}

function pool() {
  if (!writeDb.isConfigured()) throw new Error("Write DB is not configured");
  return writeDb.getPool();
}

async function q(sql, args, conn) {
  try {
    const [rows] = await (conn || pool()).query(sql, args);
    return rows;
  } catch (e) {
    if (noTable(e)) {
      if (!warnedNoTable) {
        warnedNoTable = true;
        console.warn("messagesDb: the player_threads tables are missing. Run sql/migrations/player_messages.sql.");
      }
      throw migrationNeeded();
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// The player's side (the website page)
// ---------------------------------------------------------------------------

// -> { ready, threads: [{ id, kind, topic, status, createdAt, unread, posts: [{ fromStaff, text, at }] }], canOpen, unread }
async function getThreads(steamIdIn) {
  const steamId = steamArg(steamIdIn);
  let threads;
  try {
    threads = await q(
      "SELECT id, kind, topic, status, created_at, updated_at, player_read_at FROM player_threads " +
        "WHERE steam_id = ? ORDER BY updated_at DESC, id DESC LIMIT 30",
      [steamId]
    );
  } catch (e) {
    if (e.code === "MIGRATION_NEEDED") return { ready: false, threads: [], canOpen: false, unread: 0, topics: TOPICS };
    throw e;
  }
  const ids = threads.map((t) => Number(t.id));
  const posts = ids.length
    ? await q(
        "SELECT thread_id, from_staff, body, created_at FROM player_thread_posts WHERE thread_id IN (?) ORDER BY id ASC",
        [ids]
      )
    : [];
  let unread = 0;
  const out = threads.map((t) => {
    const mine = posts.filter((p) => Number(p.thread_id) === Number(t.id));
    const readAt = Number(t.player_read_at) || 0;
    const fresh = mine.filter((p) => Number(p.from_staff) === 1 && Number(p.created_at) > readAt).length;
    unread += fresh;
    return {
      id: Number(t.id),
      kind: String(t.kind),
      topic: String(t.topic || ""),
      status: String(t.status),
      createdAt: Number(t.created_at) || 0,
      unread: fresh,
      posts: mine.map((p) => ({ fromStaff: Number(p.from_staff) === 1, text: String(p.body), at: Number(p.created_at) || 0 }))
    };
  });
  const openTicket = out.some((t) => t.kind === "ticket" && t.status !== "closed");
  const recent = out.filter((t) => t.kind === "ticket" && t.createdAt > now() - DAY).length;
  // Round 3: how many are open in all, so the page can say "busy" before anybody types.
  const openTickets = await openCount();
  return { ready: true, threads: out, canOpen: !openTicket && recent < TICKETS_A_DAY, unread, topics: TOPICS, openTickets };
}

async function postsToday(steamId) {
  const [row] = await q(
    "SELECT COUNT(*) AS n FROM player_thread_posts p JOIN player_threads t ON t.id = p.thread_id " +
      "WHERE t.steam_id = ? AND p.from_staff = 0 AND p.created_at > ?",
    [steamId, now() - DAY]
  );
  return Number(row && row.n) || 0;
}

// -> { ok, id } or { ok: false, error: "empty" | "too_long" | "open_already" | "too_many" | "busy" }
function tooLong(value) {
  return [...String(value == null ? "" : value).replace(/\r\n?/g, "\n").trim()].length > MAX_BODY;
}

async function openCount(conn) {
  const [open] = await q("SELECT COUNT(*) AS n FROM player_threads WHERE kind = 'ticket' AND status <> 'closed'", [], conn);
  return Number(open && open.n) || 0;
}

/** How many places a player may use: all of them with a game account, fewer without. */
function placesFor(hasAccount) {
  return hasAccount ? MAX_OPEN_TICKETS : NEWCOMER_PLACES;
}

/** Runs fn(conn) holding one database lock, so counting and adding a ticket can't overlap. */
async function underOpenLock(fn) {
  const conn = await pool().getConnection();
  let held = false;
  try {
    const [rows] = await conn.query("SELECT GET_LOCK(?, 5) AS got", [OPEN_LOCK]);
    held = Number(rows && rows[0] && rows[0].got) === 1;
    if (!held) throw new Error("messages: the open-ticket lock was busy for 5 seconds");
    return await fn(conn);
  } finally {
    if (held) {
      try {
        await conn.query("SELECT RELEASE_LOCK(?)", [OPEN_LOCK]);
      } catch (e) {
        console.warn("messagesDb: releasing the lock failed:", e.message);
      }
    }
    conn.release();
  }
}

// opts: { from: a 32-letter scramble of the connection's address, hasAccount: has a game account }
async function openTicket(steamIdIn, topicIn, textIn, optsIn) {
  const steamId = steamArg(steamIdIn);
  const opts = optsIn && typeof optsIn === "object" ? optsIn : {};
  const from = typeof opts.from === "string" && /^[0-9a-f]{32}$/.test(opts.from) ? opts.from : "";
  const topic = TOPICS.includes(topicIn) ? topicIn : TOPICS[TOPICS.length - 1];
  if (tooLong(textIn)) return { ok: false, error: "too_long" };
  const text = cleanText(textIn, MAX_BODY);
  if (!hasWords(text)) return { ok: false, error: "empty" };
  const state = await getThreads(steamId);
  if (!state.ready) throw migrationNeeded();
  if (state.threads.some((t) => t.kind === "ticket" && t.status !== "closed")) return { ok: false, error: "open_already" };
  if (!state.canOpen || (await postsToday(steamId)) >= POSTS_A_DAY) return { ok: false, error: "too_many" };
  const made = await underOpenLock(async (conn) => {
    if ((await openCount(conn)) >= placesFor(opts.hasAccount === true)) return { ok: false, error: "busy" };
    if (from) {
      const [row] = await q("SELECT COUNT(*) AS n FROM player_threads WHERE opened_from = ? AND created_at > ?", [from, now() - DAY], conn);
      if ((Number(row && row.n) || 0) >= TICKETS_PER_CONNECTION_A_DAY) return { ok: false, error: "too_many" };
    }
    const at = now();
    try {
      const result = await q(
        "INSERT INTO player_threads (steam_id, kind, topic, status, created_at, updated_at, player_read_at, open_slot, opened_from) " +
          "VALUES (?, 'ticket', ?, 'new', ?, ?, ?, ?, ?)",
        [steamId, topic.slice(0, MAX_TOPIC), at, at, at, steamId, from || null],
        conn
      );
      return { ok: true, id: Number(result.insertId), at };
    } catch (e) {
      if (e && (e.code === "ER_DUP_ENTRY" || e.errno === 1062)) return { ok: false, error: "open_already" };
      throw e;
    }
  });
  if (!made.ok) return made;
  const { id, at } = made;
  // The first message is copied into the ticket when the bot opens it, so it
  // counts as relayed from the start.
  await q("INSERT INTO player_thread_posts (thread_id, from_staff, body, created_at, relayed) VALUES (?, 0, ?, ?, 1)", [id, text, at]);
  return { ok: true, id };
}

// -> { ok } or { ok: false, error: "empty" | "too_long" | "closed" | "not_yours" | "too_many" }
async function reply(steamIdIn, threadIdIn, textIn) {
  const steamId = steamArg(steamIdIn);
  const threadId = idArg(threadIdIn);
  if (tooLong(textIn)) return { ok: false, error: "too_long" };
  const text = cleanText(textIn, MAX_BODY);
  if (!hasWords(text)) return { ok: false, error: "empty" };
  const rows = await q("SELECT CAST(steam_id AS CHAR) AS steam_id, status FROM player_threads WHERE id = ?", [threadId]);
  if (!rows.length || String(rows[0].steam_id) !== steamId) return { ok: false, error: "not_yours" };
  if (rows[0].status === "closed") return { ok: false, error: "closed" };
  if ((await postsToday(steamId)) >= POSTS_A_DAY) return { ok: false, error: "too_many" };
  const at = now();
  await q("INSERT INTO player_thread_posts (thread_id, from_staff, body, created_at) VALUES (?, 0, ?, ?)", [threadId, text, at]);
  await q("UPDATE player_threads SET updated_at = ? WHERE id = ?", [at, threadId]);
  return { ok: true };
}

// The player has seen the page, with staff messages up to `upTo` (seconds,
// the newest one shown). A staff message that lands while the page loads is
// newer, so it stays unread. -> { updated }
async function markRead(steamIdIn, upToIn) {
  const steamId = steamArg(steamIdIn);
  const upTo = Math.min(Math.max(Math.floor(Number(upToIn) || 0), 0), now());
  if (!upTo) return { updated: 0 };
  // Round 3: player_seen_at is when they read it, so the bot sends the new count (0)
  // however long after the answer came they read it.
  const result = await q("UPDATE player_threads SET player_read_at = ?, player_seen_at = ? WHERE steam_id = ? AND player_read_at < ?", [
    upTo,
    now(),
    steamId,
    upTo
  ]);
  return { updated: Number(result.affectedRows) || 0 };
}

/** The newest staff message on a getThreads() answer, in seconds (0 if none). */
function newestStaffAt(state) {
  let newest = 0;
  for (const t of (state && state.threads) || []) {
    for (const p of t.posts || []) if (p.fromStaff && p.at > newest) newest = p.at;
  }
  return newest;
}

// ---------------------------------------------------------------------------
// The bot's side (POST /bot/rpc on the VPS only)
// ---------------------------------------------------------------------------

// New tickets (no channel yet) and player messages not yet copied into their
// ticket, oldest first. -> { tickets: [...], posts: [...] }
async function listForBot(limitIn) {
  const limit = Math.min(Math.max(Number(limitIn) || 10, 1), 20);
  const tickets = await q(
    "SELECT t.id, CAST(t.steam_id AS CHAR) AS steam_id, t.topic, t.created_at, " +
      "(SELECT body FROM player_thread_posts p WHERE p.thread_id = t.id ORDER BY p.id ASC LIMIT 1) AS first_body " +
      "FROM player_threads t WHERE t.status = 'new' AND t.kind = 'ticket' ORDER BY t.created_at ASC, t.id ASC LIMIT ?",
    [limit]
  );
  const posts = await q(
    "SELECT p.id, p.thread_id, p.body, p.created_at, CAST(t.steam_id AS CHAR) AS steam_id, " +
      "CAST(t.ticket_channel_id AS CHAR) AS channel_id FROM player_thread_posts p JOIN player_threads t ON t.id = p.thread_id " +
      "WHERE p.relayed = 0 AND p.from_staff = 0 AND t.status = 'open' ORDER BY p.id ASC LIMIT ?",
    [limit]
  );
  // Round 3: so the bot can tell staff when players are being turned away.
  const openTickets = await openCount();
  return {
    openTickets,
    maxOpen: MAX_OPEN_TICKETS,
    newcomerPlaces: NEWCOMER_PLACES,
    tickets: tickets.map((t) => ({
      id: Number(t.id),
      steamId: String(t.steam_id),
      topic: String(t.topic || ""),
      text: String(t.first_body || ""),
      createdAt: Number(t.created_at) || 0
    })),
    posts: posts.map((p) => ({
      id: Number(p.id),
      threadId: Number(p.thread_id),
      steamId: String(p.steam_id),
      channelId: String(p.channel_id || ""),
      text: String(p.body),
      createdAt: Number(p.created_at) || 0
    }))
  };
}

// The bot opened the ticket channel. -> { updated }
async function markTicketOpen(threadIdIn, channelIdIn) {
  const threadId = idArg(threadIdIn);
  const channelId = typeof channelIdIn === "string" ? channelIdIn.trim() : "";
  if (!/^[0-9]{5,20}$/.test(channelId)) throw bad("channel id");
  const result = await q("UPDATE player_threads SET status = 'open', ticket_channel_id = ? WHERE id = ? AND status = 'new'", [
    channelId,
    threadId
  ]);
  return { updated: Boolean(result.affectedRows) };
}

// The bot copied these player messages into their ticket. -> { updated }
async function markRelayed(idsIn) {
  const ids = (Array.isArray(idsIn) ? idsIn : []).slice(0, 50).map(idArg);
  if (!ids.length) return { updated: 0 };
  const result = await q("UPDATE player_thread_posts SET relayed = 1 WHERE id IN (?) AND from_staff = 0", [ids]);
  return { updated: Number(result.affectedRows) || 0 };
}

// Staff answered in the ticket. reply: { text, staffName, close } -> { ok, steamId }
async function staffReply(threadIdIn, replyIn) {
  const threadId = idArg(threadIdIn);
  const r = replyIn && typeof replyIn === "object" ? replyIn : {};
  const text = cleanText(r.text, MAX_BODY);
  if (!hasWords(text)) throw bad("text");
  const rows = await q("SELECT CAST(steam_id AS CHAR) AS steam_id, status FROM player_threads WHERE id = ?", [threadId]);
  if (!rows.length) throw bad("no such thread");
  const at = now();
  await q("INSERT INTO player_thread_posts (thread_id, from_staff, staff_name, body, created_at, relayed) VALUES (?, 1, ?, ?, ?, 1)", [
    threadId,
    cleanText(r.staffName, MAX_STAFF_NAME) || "staff",
    text,
    at
  ]);
  await q("UPDATE player_threads SET updated_at = ?" + (r.close === true ? ", status = 'closed', open_slot = NULL" : "") + " WHERE id = ?", [
    at,
    threadId
  ]);
  return { ok: true, steamId: String(rows[0].steam_id) };
}

// Staff closed the ticket without a last word. -> { updated, steamId }
async function closeThread(threadIdIn) {
  const threadId = idArg(threadIdIn);
  const result = await q("UPDATE player_threads SET status = 'closed', open_slot = NULL WHERE id = ? AND status <> 'closed'", [threadId]);
  const rows = await q("SELECT CAST(steam_id AS CHAR) AS steam_id FROM player_threads WHERE id = ?", [threadId]);
  return { updated: Boolean(result.affectedRows), steamId: rows.length ? String(rows[0].steam_id) : "" };
}

// Staff tell a player something (a warning, a ban notice, an appeal answer).
// notice: { steamId, title, text, staffName } -> { ok, id }
async function staffNotice(noticeIn) {
  const n = noticeIn && typeof noticeIn === "object" ? noticeIn : {};
  const steamId = steamArg(n.steamId);
  const text = cleanText(n.text, MAX_BODY);
  if (!hasWords(text)) throw bad("text");
  const at = now();
  const result = await q(
    "INSERT INTO player_threads (steam_id, kind, topic, status, created_at, updated_at) VALUES (?, 'notice', ?, 'closed', ?, ?)",
    [steamId, cleanText(n.title, MAX_TOPIC) || "A message from staff", at, at]
  );
  await q("INSERT INTO player_thread_posts (thread_id, from_staff, staff_name, body, created_at, relayed) VALUES (?, 1, ?, ?, ?, 1)", [
    Number(result.insertId),
    cleanText(n.staffName, MAX_STAFF_NAME) || "staff",
    text,
    at
  ]);
  return { ok: true, id: Number(result.insertId) };
}

// Unread staff messages per player, for the launcher's count. Only players
// with something changed since `since` (seconds). -> [{ steamId, unread }]
async function unreadFor(sinceIn) {
  const since = Math.max(Number(sinceIn) || 0, 0);
  const rows = await q(
    "SELECT CAST(t.steam_id AS CHAR) AS steam_id, " +
      "SUM(CASE WHEN p.from_staff = 1 AND p.created_at > t.player_read_at THEN 1 ELSE 0 END) AS unread " +
      "FROM player_threads t JOIN player_thread_posts p ON p.thread_id = t.id " +
      "WHERE t.steam_id IN (SELECT steam_id FROM player_threads WHERE updated_at > ? OR player_seen_at > ?) " +
      "GROUP BY t.steam_id LIMIT 500",
    [since, since]
  );
  return rows.map((r) => ({ steamId: String(r.steam_id), unread: Number(r.unread) || 0 }));
}

async function messagesReady() {
  await q("SELECT id FROM player_threads LIMIT 1", []);
  return true;
}

const PLAYER_METHODS = ["getThreads", "openTicket", "reply", "markRead"];

const localExports = {
  getThreads,
  openTicket,
  reply,
  markRead,
  listForBot,
  markTicketOpen,
  markRelayed,
  staffReply,
  closeThread,
  staffNotice,
  unreadFor,
  messagesReady,
  cleanText,
  newestStaffAt,
  TOPICS,
  MAX_BODY,
  TICKETS_A_DAY,
  POSTS_A_DAY,
  MAX_OPEN_TICKETS,
  NEWCOMER_PLACES,
  TICKETS_PER_CONNECTION_A_DAY,
  placesFor
};

// On cPanel (DB_MODE=remote) the page's calls go through the VPS's internal DB
// API ("messagesDb" on its /rpc list). The bot's calls only run on the VPS.
module.exports = REMOTE_MODE ? makeRemoteProxy("messagesDb", localExports, PLAYER_METHODS) : localExports;
