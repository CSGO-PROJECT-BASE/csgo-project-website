"use strict";

// Patreon memberships in the database (18 Nov 2026).
//
// Two small tables (sql/migrations/patreon.sql): what Patreon last said about
// each patron, and which Patreon account belongs to which Steam account.
//
// A membership only counts once BOTH are known. When they are, the patron
// gets an active row in donation_subscriptions whose id starts "patreon:",
// and everything that already reads memberships (Discord roles, the launcher,
// the game servers) sees a Supporter or Supporter+ without knowing Patreon
// exists. When either goes away - the patron cancels, the payment fails, the
// accounts are unlinked - that row is closed again.
//
// The row id is "patreon:<patreon user>:<role>:<steam id>", so a change of
// tier or of Steam account is a new row and the old one is closed, never a
// row quietly changing hands.

const { getPool, isConfigured } = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");
const donationsDb = require("./donationsDb");
const { ukDate } = require("./supporterRoles");
const { planReconcile } = require("./patreon");
const { giftColumnsReady } = require("./giftColumns");

const REMOTE_MODE = process.env.DB_MODE === "remote";
const ROLES = new Set(["donator", "supporter"]);

function cleanUserId(id) {
  const text = String(id || "");
  if (!/^\d{1,20}$/.test(text)) throw new Error("Not a Patreon user id");
  return text;
}

function cleanSteamId(id) {
  const text = String(id || "");
  if (!/^\d{17}$/.test(text)) throw new Error("Not a Steam id");
  return text;
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// One member from the database.
async function getMember(patreonUserId) {
  if (!isConfigured()) return null;
  const [rows] = await getPool().query(
    `SELECT patreon_user_id, member_id, full_name, role, patron_status, last_charge_status,
            next_charge_date, amount_cents, updated_at
     FROM patreon_members WHERE patreon_user_id = ? LIMIT 1`,
    [cleanUserId(patreonUserId)]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    patreonUserId: r.patreon_user_id,
    memberId: r.member_id,
    fullName: r.full_name,
    role: ROLES.has(r.role) ? r.role : null,
    patronStatus: r.patron_status,
    lastChargeStatus: r.last_charge_status,
    nextChargeDate: r.next_charge_date,
    amountCents: Number(r.amount_cents) || 0,
    updatedAt: Number(r.updated_at)
  };
}

async function getLinkBySteamId(steamId) {
  if (!isConfigured()) return null;
  const [rows] = await getPool().query(
    "SELECT CAST(steam_id AS CHAR) AS steam_id, patreon_user_id, linked_at FROM patreon_links WHERE steam_id = ? LIMIT 1",
    [cleanSteamId(steamId)]
  );
  return rows[0] ? { steamId: rows[0].steam_id, patreonUserId: rows[0].patreon_user_id, linkedAt: Number(rows[0].linked_at) } : null;
}

async function getLinkByPatreonUserId(patreonUserId) {
  if (!isConfigured()) return null;
  const [rows] = await getPool().query(
    "SELECT CAST(steam_id AS CHAR) AS steam_id, patreon_user_id, linked_at FROM patreon_links WHERE patreon_user_id = ? LIMIT 1",
    [cleanUserId(patreonUserId)]
  );
  return rows[0] ? { steamId: rows[0].steam_id, patreonUserId: rows[0].patreon_user_id, linkedAt: Number(rows[0].linked_at) } : null;
}

// Makes the membership rows match what is known right now about one patron.
// Returns the Steam account and role that are live afterwards (either may be
// null).
async function applyMembership(patreonUserId) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const uid = cleanUserId(patreonUserId);
  const [member, link] = await Promise.all([getMember(uid), getLinkByPatreonUserId(uid)]);
  const role = member && member.role ? member.role : null;
  const liveKey = link && role ? `patreon:${uid}:${role}:${link.steamId}` : null;
  const today = ukDate(new Date());
  const pool = getPool();
  // Close every row of this patron's that is not the live one.
  await pool.query(
    `UPDATE donation_subscriptions
     SET status = 'canceled', canceled_date = ?, updated_at = ?
     WHERE square_subscription_id LIKE ? AND status = 'active' AND square_subscription_id <> ?`,
    [today, nowSeconds(), `patreon:${uid}:%`, liveKey || ""]
  );
  if (liveKey) {
    await donationsDb.upsertSubscription({
      role,
      steamId: link.steamId,
      squareSubscriptionId: liveKey,
      amount: (member.amountCents || 0) / 100,
      currency: "GBP",
      status: "active",
      startDate: today,
      canceledDate: null,
      chargedThroughDate: member.nextChargeDate || null,
      // Never on the public thank-you list: Patreon has its own.
      isAnonymous: true,
      showAmount: false
    });
  }
  return { steamId: link ? link.steamId : null, role: liveKey ? role : null };
}

// Saves what Patreon said about a patron, then brings their membership in
// line with it.
async function saveMember({ patreonUserId, memberId, fullName, role, patronStatus, lastChargeStatus, nextChargeDate, amountCents, pledgeStart, notPaying }) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const uid = cleanUserId(patreonUserId);
  const cleanRole = ROLES.has(role) ? role : null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(nextChargeDate || "")) ? nextChargeDate : null;
  await getPool().query(
    `INSERT INTO patreon_members
       (patreon_user_id, member_id, full_name, role, patron_status, last_charge_status, next_charge_date, amount_cents, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       member_id = COALESCE(VALUES(member_id), member_id),
       full_name = COALESCE(VALUES(full_name), full_name),
       role = VALUES(role),
       patron_status = VALUES(patron_status),
       last_charge_status = VALUES(last_charge_status),
       next_charge_date = VALUES(next_charge_date),
       amount_cents = VALUES(amount_cents),
       updated_at = VALUES(updated_at)`,
    [
      uid,
      memberId ? String(memberId).slice(0, 64) : null,
      fullName ? String(fullName).slice(0, 128) : null,
      cleanRole,
      patronStatus ? String(patronStatus).slice(0, 32) : null,
      lastChargeStatus ? String(lastChargeStatus).slice(0, 32) : null,
      date,
      Math.max(0, Math.floor(Number(amountCents) || 0)),
      nowSeconds()
    ]
  );
  // 24 Dec 2026: since when they pay, whether it costs them anything, and that
  // it was Patreon itself that called them a former patron.
  if (await giftColumnsReady()) {
    await getPool().query(
      `UPDATE patreon_members
       SET pledge_start = COALESCE(?, pledge_start), not_paying = COALESCE(?, not_paying), ended_by_patreon = ?
       WHERE patreon_user_id = ?`,
      [
        Number.isInteger(pledgeStart) && pledgeStart > 0 ? pledgeStart : null,
        typeof notPaying === "boolean" ? (notPaying ? 1 : 0) : null,
        patronStatus === "former_patron" ? 1 : 0,
        uid
      ]
    );
  }
  return applyMembership(uid);
}

// One Patreon account per Steam account and the other way round. Linking
// again moves the link; whoever held either side before loses it, and their
// membership rows are closed.
async function linkAccount({ steamId, patreonUserId }) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const steam = cleanSteamId(steamId);
  const uid = cleanUserId(patreonUserId);
  const before = await getLinkBySteamId(steam);
  const pool = getPool();
  await pool.query("DELETE FROM patreon_links WHERE steam_id = ? OR patreon_user_id = ?", [steam, uid]);
  await pool.query("INSERT INTO patreon_links (steam_id, patreon_user_id, linked_at) VALUES (?, ?, ?)", [steam, uid, nowSeconds()]);
  if (before && before.patreonUserId !== uid) await applyMembership(before.patreonUserId);
  return applyMembership(uid);
}

async function unlinkAccount(steamId) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const steam = cleanSteamId(steamId);
  const before = await getLinkBySteamId(steam);
  if (!before) return false;
  await getPool().query("DELETE FROM patreon_links WHERE steam_id = ?", [steam]);
  await applyMembership(before.patreonUserId);
  return true;
}

// What the Shop page shows a signed-in player.
async function getStatus(steamId) {
  const link = await getLinkBySteamId(steamId);
  if (!link) return { linked: false };
  const member = await getMember(link.patreonUserId);
  return {
    linked: true,
    fullName: member ? member.fullName : null,
    role: member ? member.role : null,
    patronStatus: member ? member.patronStatus : null,
    lastChargeStatus: member ? member.lastChargeStatus : null,
    nextChargeDate: member ? member.nextChargeDate : null
  };
}

// ---- pulling the whole member list (lib/patreonSync.js) --------------------

// The member list is sent here a batch at a time (the database API only
// takes small messages). Every batch of one pull carries the same `stamp`, a
// number that marks "seen in this pull". The rules for what gets saved are in
// planReconcile (lib/patreon.js).
const MAX_BATCH = 50;

function cleanStamp(stamp) {
  const n = Number(stamp);
  if (!Number.isInteger(n) || n <= 0) throw new Error("Not a pull stamp");
  return n;
}

// Puts right memberships that do not match what Patreon says.
async function reconcileMembers(listed, stamp) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  if (!Array.isArray(listed) || listed.length > MAX_BATCH) throw new Error(`reconcileMembers takes up to ${MAX_BATCH} members at a time`);
  const mark = cleanStamp(stamp);
  if (listed.length === 0) return { saved: 0, skipped: 0 };
  const ids = listed.map((m) => cleanUserId(m.patreonUserId));
  const pool = getPool();
  const withPaying = await giftColumnsReady();
  const [rows] = await pool.query(
    `SELECT patreon_user_id, role, patron_status, last_charge_status, next_charge_date, amount_cents${withPaying ? ", pledge_start, not_paying" : ""}
     FROM patreon_members WHERE patreon_user_id IN (?)`,
    [ids]
  );
  const current = rows.map((r) => ({
    patreonUserId: r.patreon_user_id,
    role: ROLES.has(r.role) ? r.role : null,
    patronStatus: r.patron_status,
    lastChargeStatus: r.last_charge_status,
    nextChargeDate: r.next_charge_date,
    amountCents: Number(r.amount_cents) || 0,
    ...(withPaying
      ? {
          pledgeStart: r.pledge_start === null ? null : Number(r.pledge_start),
          notPaying: r.not_paying === null ? null : Number(r.not_paying) === 1
        }
      : {})
  }));
  const plan = planReconcile({ current, listed });
  const saved = new Set();
  for (const m of plan.save) {
    await saveMember(m);
    saved.add(String(m.patreonUserId));
  }
  // Mends a membership row that is missing or left open for any reason, for
  // everyone who holds a tier and was not just saved above.
  for (const m of listed) {
    if (m.role && !saved.has(String(m.patreonUserId))) await applyMembership(m.patreonUserId);
  }
  await pool.query("UPDATE patreon_members SET last_seen_sync = ? WHERE patreon_user_id IN (?)", [mark, ids]);
  return { saved: plan.save.length, skipped: plan.skipped };
}

// Called once, after EVERY page of the list was read without a fault. A
// patron we think holds a tier, but who was not on the list at all, has been
// removed on Patreon: they lose it. `listedCount` is how many members the
// pull saw; an empty list changes nothing (that is far more likely to be a
// fault than every member leaving at once).
async function finishReconcile(stamp, listedCount) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const mark = cleanStamp(stamp);
  if (!(Number(listedCount) > 0)) return { cleared: 0 };
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT patreon_user_id FROM patreon_members WHERE role IS NOT NULL AND last_seen_sync <> ? LIMIT 500",
    [mark]
  );
  // "Not on the list" is our own guess that they left, not Patreon's word for
  // it, so ended_by_patreon says 0 (see giftRules.js, saved gifts).
  const guess = (await giftColumnsReady()) ? ", ended_by_patreon = 0" : "";
  for (const r of rows) {
    await pool.query(
      `UPDATE patreon_members SET role = NULL, patron_status = 'former_patron', updated_at = ?${guess} WHERE patreon_user_id = ?`,
      [nowSeconds(), r.patreon_user_id]
    );
    await applyMembership(r.patreon_user_id);
  }
  return { cleared: rows.length };
}

// The creator's keys once Patreon has renewed them. Patreon swaps both keys
// each time, so the newest pair has to be kept somewhere that outlives a
// restart of the website: here.
const TOKEN_SETTING = "creator_tokens";

async function getCreatorTokens() {
  if (!isConfigured()) return null;
  const [rows] = await getPool().query("SELECT value FROM patreon_settings WHERE name = ? LIMIT 1", [TOKEN_SETTING]);
  if (!rows[0]) return null;
  try {
    const t = JSON.parse(rows[0].value);
    return t && t.accessToken && t.refreshToken ? { accessToken: String(t.accessToken), refreshToken: String(t.refreshToken), expiresAt: Number(t.expiresAt) || 0 } : null;
  } catch {
    return null;
  }
}

async function saveCreatorTokens({ accessToken, refreshToken, expiresAt }) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  if (!accessToken || !refreshToken) throw new Error("saveCreatorTokens needs both keys");
  const value = JSON.stringify({ accessToken: String(accessToken), refreshToken: String(refreshToken), expiresAt: Number(expiresAt) || 0 });
  await getPool().query(
    `INSERT INTO patreon_settings (name, value, updated_at) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)`,
    [TOKEN_SETTING, value, nowSeconds()]
  );
  return true;
}

const localExports = {
  getMember,
  getLinkBySteamId,
  getLinkByPatreonUserId,
  applyMembership,
  saveMember,
  linkAccount,
  unlinkAccount,
  getStatus,
  reconcileMembers,
  finishReconcile,
  getCreatorTokens,
  saveCreatorTokens
};

// The names the website may call on the VPS. The same list is in
// server/db-api/index.js's ALLOWLIST.
const REMOTE_METHODS = ["saveMember", "linkAccount", "unlinkAccount", "getStatus", "reconcileMembers", "finishReconcile", "getCreatorTokens", "saveCreatorTokens"];

module.exports = REMOTE_MODE ? makeRemoteProxy("patreonDb", localExports, REMOTE_METHODS) : localExports;
module.exports.REMOTE_METHODS = REMOTE_METHODS;
