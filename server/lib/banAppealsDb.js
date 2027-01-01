"use strict";

// Ban appeals (11 Dec 2026, sql/migrations/ban_appeals.sql).
//
// HOW IT WORKS
//   1. A banned player signs in with Steam on /appeal.html (server/routes/
//      appeal.js). Banned accounts can't use the rest of the site, so that
//      sign-in only lets them see their own ban and send an appeal.
//   2. submitAppeal() saves the appeal with status "new".
//   3. Every minute the Discord bot (cogs/ban_appeals.py) asks the internal
//      DB API for new appeals (POST /bot/rpc -> listNewAppeals), opens a staff
//      ticket for each one and says so (markAppealTicket -> status "open").
//   4. Staff press Accept or Deny in the ticket and type a message for the
//      player (decideAppeal -> "accepted" or "denied"). The player sees the
//      message the next time they open /appeal.html. Accepting does NOT lift
//      the ban by itself: staff still lift it in the admin launcher, where a
//      lift reason is required (rule of 11 Dec 2026).
//
// THE RULES
//   * Only an account with an active ban (not lifted, not run out) can appeal.
//   * One appeal waiting at a time.
//   * After a "denied", the player can appeal again 30 days later. After an
//     "accepted" that staff have not acted on yet, 7 days later.
//
// Bans are read with the read-only pool (server/lib/db.js, the same account
// whitelistDb.js uses for player_bans). Appeals are saved with the write pool
// (server/lib/writeDb.js, cs_website_write).

const readDb = require("./db");
const writeDb = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";

const DAY = 24 * 60 * 60;
const WAIT_AFTER_DENIED = 30 * DAY;
const WAIT_AFTER_ACCEPTED = 7 * DAY;
const MIN_ANSWER_LETTERS = 30;
const MIN_ANSWER_WORDS = 6;
const MAX_ANSWER = 2000;
const MAX_EXTRA = 1000;
const MAX_DISCORD = 40;
const MAX_REPLY = 1000;
const MAX_STAFF_NAME = 64;
const WAITING = ["new", "open"];
const STATUSES = new Set(["new", "open", "accepted", "denied"]);

let warnedNoTable = false;

function now() {
  return Math.floor(Date.now() / 1000);
}

function noTable(e) {
  return e && (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146);
}

function migrationNeeded() {
  const err = new Error("migration_needed: run sql/migrations/ban_appeals.sql");
  err.code = "MIGRATION_NEEDED";
  err.migration = "sql/migrations/ban_appeals.sql";
  return err;
}

function warnNoTable() {
  if (warnedNoTable) return;
  warnedNoTable = true;
  console.warn(
    "banAppealsDb: the ban_appeals table is missing. Run sql/migrations/ban_appeals.sql on the database host " +
      "(\"Make the ban appeals table - run on the host VPS.bat\"). Until then the appeal page says appeals are closed."
  );
}

function bad(why) {
  const err = new Error(`bad request: ${why}`);
  err.status = 400;
  return err;
}

function isSteamId(value) {
  return typeof value === "string" && /^7656119[0-9]{10}$/.test(value);
}

function steamArg(value) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!isSteamId(id)) throw bad("steam id");
  return id;
}

function idArg(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 4294967295) throw bad("appeal id");
  return n;
}

// Plain text only: no control characters or the invisible ones that can flip
// text backwards or hide words. Line breaks are kept (at most two in a row).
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

function oneLine(value, max) {
  return cleanText(value, max * 2).replace(/\s+/g, " ").trim().slice(0, max);
}

function letterCount(text) {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length;
}

function wordCount(text) {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

// What the player typed -> what is saved, or an error code the page explains.
//   "answer_short"  the main answer is too thin to judge
function checkForm(form) {
  const f = form && typeof form === "object" ? form : {};
  const answer = cleanText(f.answer, MAX_ANSWER);
  const extra = cleanText(f.extra, MAX_EXTRA);
  const discordName = oneLine(f.discordName, MAX_DISCORD);
  if (letterCount(answer) < MIN_ANSWER_LETTERS || wordCount(answer) < MIN_ANSWER_WORDS) {
    return { error: "answer_short" };
  }
  return { answer, extra, discordName };
}

function banRow(row) {
  return {
    banId: String(row.ban_id),
    reason: String(row.reason || ""),
    scope: String(row.scope || "all"),
    createdAt: Number(row.created_at) || 0,
    expiresAt: Number(row.expires_at) || 0
  };
}

function appealRow(row) {
  return {
    id: Number(row.id),
    status: STATUSES.has(row.status) ? row.status : "new",
    createdAt: Number(row.created_at) || 0,
    decidedAt: Number(row.decided_at) || 0,
    staffReply: String(row.staff_reply || "")
  };
}

// The player's active bans, newest first.
async function activeBans(steamId) {
  if (!readDb.isConfigured()) throw new Error("Read DB is not configured");
  const [rows] = await readDb
    .getPool()
    .query(
      "SELECT CAST(ban_id AS CHAR) AS ban_id, reason, scope, created_at, expires_at FROM player_bans " +
        "WHERE steam_id = ? AND lifted_at = 0 AND (expires_at = 0 OR expires_at > ?) " +
        "ORDER BY created_at DESC, ban_id DESC LIMIT 5",
      [steamId, now()]
    );
  return rows.map(banRow);
}

// The player's newest appeal, or null. Throws MIGRATION_NEEDED with no table.
async function latestAppeal(steamId) {
  if (!writeDb.isConfigured()) throw new Error("Write DB is not configured");
  try {
    const [rows] = await writeDb
      .getPool()
      .query(
        "SELECT id, status, created_at, decided_at, staff_reply FROM ban_appeals WHERE steam_id = ? " +
          "ORDER BY created_at DESC, id DESC LIMIT 1",
        [steamId]
      );
    return rows.length ? appealRow(rows[0]) : null;
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// When this player may send their next appeal (0 = now), going by their newest one.
function nextAllowedAt(latest) {
  if (!latest) return 0;
  if (WAITING.includes(latest.status)) return 0;
  const from = latest.decidedAt || latest.createdAt;
  return from + (latest.status === "denied" ? WAIT_AFTER_DENIED : WAIT_AFTER_ACCEPTED);
}

// Everything the appeal page shows for one player.
// -> { ready, bans: [...], latest: {...} | null, waiting, canAppeal, nextAllowedAt }
async function getAppealState(steamIdIn) {
  const steamId = steamArg(steamIdIn);
  const bans = await activeBans(steamId);
  let latest = null;
  let ready = true;
  try {
    latest = await latestAppeal(steamId);
  } catch (e) {
    if (e.code !== "MIGRATION_NEEDED") throw e;
    warnNoTable();
    ready = false;
  }
  const waiting = Boolean(latest && WAITING.includes(latest.status));
  const next = nextAllowedAt(latest);
  return {
    ready,
    bans,
    latest,
    waiting,
    canAppeal: ready && bans.length > 0 && !waiting && next <= now(),
    nextAllowedAt: next
  };
}

// Saves one appeal.
// -> { ok: true, id } or { ok: false, error } with error one of:
//    not_banned, waiting, too_soon, answer_short, closed (no table yet)
async function submitAppeal(steamIdIn, form) {
  const steamId = steamArg(steamIdIn);
  const checked = checkForm(form);
  if (checked.error) return { ok: false, error: checked.error };

  const state = await getAppealState(steamId);
  if (!state.ready) return { ok: false, error: "closed" };
  if (!state.bans.length) return { ok: false, error: "not_banned" };
  if (state.waiting) return { ok: false, error: "waiting" };
  if (state.nextAllowedAt > now()) return { ok: false, error: "too_soon" };

  const ban = state.bans[0];
  try {
    // "WHERE NOT EXISTS" in the same statement, so two quick presses of Send
    // can't leave two appeals waiting.
    const [result] = await writeDb.getPool().query(
      `INSERT INTO ban_appeals (steam_id, ban_id, ban_reason, discord_name, answer, extra, status, created_at)
       SELECT ?, ?, ?, ?, ?, ?, 'new', ? FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM ban_appeals WHERE steam_id = ? AND status IN ('new', 'open'))`,
      [steamId, ban.banId, ban.reason.slice(0, 255), checked.discordName, checked.answer, checked.extra, now(), steamId]
    );
    if (!result || !result.affectedRows) return { ok: false, error: "waiting" };
    return { ok: true, id: Number(result.insertId) };
  } catch (e) {
    if (noTable(e)) {
      warnNoTable();
      return { ok: false, error: "closed" };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// For the Discord bot only (server/db-api/index.js, POST /bot/rpc)
// ---------------------------------------------------------------------------

function botPool() {
  if (!writeDb.isConfigured()) throw new Error("Write DB is not configured");
  return writeDb.getPool();
}

// Steam names for the ticket, best effort: an outage just leaves them blank.
async function steamNames(ids) {
  if (!ids.length) return new Map();
  try {
    const steamApi = require("./steamApi");
    const found = await steamApi.getPlayerSummaries(ids);
    const out = new Map();
    for (const id of ids) {
      const s = found.get(id);
      if (s && s.personaName) out.set(id, String(s.personaName));
    }
    return out;
  } catch (e) {
    console.warn("banAppealsDb: Steam names for the appeal tickets could not be read:", e.message);
    return new Map();
  }
}

// Appeals the bot has not opened a ticket for yet, oldest first.
// Each one carries the player's bans as they are NOW (one may have been
// lifted or run out since the appeal was sent) and how many earlier appeals
// they sent.
async function listNewAppeals(limitIn) {
  const limit = Math.min(Math.max(Number(limitIn) || 10, 1), 20);
  let rows;
  try {
    [rows] = await botPool().query(
      // Steam IDs are too big for a JavaScript number (76561198000000302 comes
      // back as ...300), so they are read as text.
      "SELECT id, CAST(steam_id AS CHAR) AS steam_id, CAST(ban_id AS CHAR) AS ban_id, ban_reason, discord_name, answer, extra, created_at FROM ban_appeals " +
        "WHERE status = 'new' ORDER BY created_at ASC, id ASC LIMIT ?",
      [limit]
    );
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
  const ids = [...new Set(rows.map((r) => String(r.steam_id)))];
  const names = await steamNames(ids);
  const out = [];
  for (const row of rows) {
    const steamId = String(row.steam_id);
    const [earlier] = await botPool().query(
      "SELECT status, COUNT(*) AS n FROM ban_appeals WHERE steam_id = ? AND id < ? GROUP BY status",
      [steamId, row.id]
    );
    const before = { accepted: 0, denied: 0, other: 0 };
    for (const e of earlier) {
      const n = Number(e.n) || 0;
      if (e.status === "accepted") before.accepted += n;
      else if (e.status === "denied") before.denied += n;
      else before.other += n;
    }
    let bans = [];
    try {
      bans = await activeBans(steamId);
    } catch (e) {
      console.warn("banAppealsDb: could not read the bans for appeal " + row.id + ":", e.message);
    }
    out.push({
      id: Number(row.id),
      steamId,
      steamName: names.get(steamId) || "",
      banId: String(row.ban_id),
      banReason: String(row.ban_reason || ""),
      discordName: String(row.discord_name || ""),
      answer: String(row.answer || ""),
      extra: String(row.extra || ""),
      createdAt: Number(row.created_at) || 0,
      activeBans: bans,
      earlierAppeals: before
    });
  }
  return out;
}

// The bot opened the ticket. -> { updated }
async function markAppealTicket(idIn, channelIdIn) {
  const id = idArg(idIn);
  const channelId = typeof channelIdIn === "string" ? channelIdIn.trim() : "";
  if (!/^[0-9]{5,20}$/.test(channelId)) throw bad("channel id");
  try {
    const [result] = await botPool().query(
      "UPDATE ban_appeals SET status = 'open', ticket_channel_id = ?, ticket_opened_at = ? WHERE id = ? AND status = 'new'",
      [channelId, now(), id]
    );
    return { updated: Boolean(result && result.affectedRows) };
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// Staff pressed Accept or Deny.
//   decision: { decision: "accepted" | "denied", reply, staffName }
// -> { updated, status, steamId }  (updated false = it was already decided;
//    status is then the decision already made)
async function decideAppeal(idIn, decisionIn) {
  const id = idArg(idIn);
  const d = decisionIn && typeof decisionIn === "object" ? decisionIn : {};
  if (d.decision !== "accepted" && d.decision !== "denied") throw bad("decision");
  const reply = cleanText(d.reply, MAX_REPLY);
  if (letterCount(reply) < 3) throw bad("reply");
  const staffName = oneLine(d.staffName, MAX_STAFF_NAME) || "staff";
  try {
    const pool = botPool();
    const [result] = await pool.query(
      "UPDATE ban_appeals SET status = ?, decided_at = ?, decided_by = ?, staff_reply = ? " +
        "WHERE id = ? AND status IN ('new', 'open')",
      [d.decision, now(), staffName, reply, id]
    );
    const [rows] = await pool.query("SELECT CAST(steam_id AS CHAR) AS steam_id, status FROM ban_appeals WHERE id = ?", [id]);
    if (!rows.length) throw bad("no such appeal");
    return { updated: Boolean(result && result.affectedRows), status: String(rows[0].status), steamId: String(rows[0].steam_id) };
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// 23 Dec 2026 review: the bot checks for a ban newer than the appeal before
// Accept lifts anything. Its saved ticket may be gone (an old ticket, a lost
// data file), so it asks here for the appeal's own facts.
// -> { steamId, createdAt, status }
async function appealFacts(idIn) {
  const id = idArg(idIn);
  try {
    const [rows] = await botPool().query(
      "SELECT CAST(steam_id AS CHAR) AS steam_id, status, created_at FROM ban_appeals WHERE id = ?", [id]);
    if (!rows.length) throw bad("no such appeal");
    return { steamId: String(rows[0].steam_id), createdAt: Number(rows[0].created_at) || 0, status: String(rows[0].status) };
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// For /cs appeals status in Discord: true when the table is there.
async function appealsReady() {
  try {
    await botPool().query("SELECT id FROM ban_appeals LIMIT 1");
    return true;
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

const localExports = {
  getAppealState,
  submitAppeal,
  listNewAppeals,
  markAppealTicket,
  decideAppeal,
  appealFacts,
  appealsReady,
  checkForm,
  nextAllowedAt,
  WAIT_AFTER_DENIED,
  WAIT_AFTER_ACCEPTED,
  MAX_ANSWER,
  MAX_EXTRA,
  MAX_DISCORD
};

// On cPanel (DB_MODE=remote) the page's two calls go through the VPS's
// internal DB API, which has "banAppealsDb" on its /rpc list. The bot's calls
// only ever run on the VPS, through /bot/rpc.
module.exports = REMOTE_MODE ? makeRemoteProxy("banAppealsDb", localExports, ["getAppealState", "submitAppeal"]) : localExports;
