"use strict";

// SOCIAL POST REWARD (18 Nov 2026): a day of Supporter for posting about
// CS:GO Project.
//
// A player who posts on social media with #csgoproject claims it in the
// Discord (cogs/social_rewards.py in the bot). The bot checks the post, the
// host gives the 5 cases, and the bot calls grantSocialDay here through
// /bot/rpc. That writes one row in social_post_days (sql/migrations/
// social_post_reward.sql) lasting 24 hours.
//
// An active row counts as a running Supporter membership: donationsDb.js
// adds it to what getRoleSummary and listRoleHolders read. So everything that
// already asks the website who is a Supporter - the Discord roles, the
// launcher, the game servers - sees it with no changes of its own. A paying
// Supporter+ keeps Supporter+ (the higher role wins, as always), and a
// charged-back account gets nothing, the same rule as paid memberships.
//
// One row per player per UK day (the UNIQUE key is the guard, not a check
// somebody remembered to make). The bot sends the post's own reference with
// each claim, so if it sends the same claim twice the second answer is
// "already done" rather than an error.
//
// Staff can take a day back (the Remove button under a claimed post):
// revokeSocialDay marks the row revoked and the role goes at the next sync.

const { getPool, isConfigured } = require("./writeDb");
const { ukDate } = require("./supporterRoles");

// The lower paid tier's id. The website still stores "donator" for what
// players see as Supporter (renamed 5 Oct 2026).
const SOCIAL_ROLE = "donator";
const DAY_SECONDS = 24 * 60 * 60;
const POST_REF = /^[A-Za-z0-9:._-]{4,120}$/;
const MIGRATION = "sql/migrations/social_post_reward.sql";

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function migrationNeeded() {
  const err = new Error(`social_post_days is missing - run ${MIGRATION}`);
  err.code = "MIGRATION_NEEDED";
  err.migration = MIGRATION;
  return err;
}

function badRequest(what) {
  const err = new Error(what);
  err.status = 400;
  return err;
}

function isMissingTable(e) {
  return Boolean(e && (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146));
}

// Rows that count as a running Supporter membership right now, shaped like
// donation_subscriptions rows so supporterRoles.js treats them the same way.
// With steamId: that player's (zero or one row). Without: everyone's.
// Before the migration has been run this answers [] so memberships keep
// working exactly as they did.
async function activeMembershipRows(steamId) {
  if (!isConfigured()) return [];
  const pool = getPool();
  const now = nowSeconds();
  try {
    const [rows] = steamId
      ? await pool.query(
          `SELECT CAST(steam_id AS CHAR) AS steamId FROM social_post_days
           WHERE steam_id = ? AND revoked_at = 0 AND expires_at > ? LIMIT 1`,
          [steamId, now]
        )
      : await pool.query(
          `SELECT DISTINCT CAST(steam_id AS CHAR) AS steamId FROM social_post_days
           WHERE revoked_at = 0 AND expires_at > ?`,
          [now]
        );
    return rows.map((r) => ({ steamId: String(r.steamId), role: SOCIAL_ROLE, status: "active", social: true }));
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

// When this player's current social day ends (seconds), or 0.
async function activeUntil(steamId) {
  if (!isConfigured()) return 0;
  try {
    const [rows] = await getPool().query(
      `SELECT MAX(expires_at) AS until FROM social_post_days
       WHERE steam_id = ? AND revoked_at = 0 AND expires_at > ?`,
      [steamId, nowSeconds()]
    );
    return rows[0] && rows[0].until ? Number(rows[0].until) : 0;
  } catch (e) {
    if (isMissingTable(e)) return 0;
    throw e;
  }
}

// One day of Supporter for one claimed post.
//   -> { ok: true, expiresAt, already: false }   given now
//   -> { ok: true, expiresAt, already: true }    this same post was already given
//   -> { ok: false, error: "already_today" }     a different post already claimed today
async function grantSocialDay(steamId, postRef) {
  if (!POST_REF.test(String(postRef || ""))) throw badRequest("bad post reference");
  if (!isConfigured()) {
    const err = new Error("database not configured");
    err.code = "NOT_CONFIGURED";
    throw err;
  }
  const pool = getPool();
  const now = nowSeconds();
  const day = ukDate();
  try {
    const [result] = await pool.query(
      `INSERT IGNORE INTO social_post_days (steam_id, uk_day, post_ref, granted_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, 0)`,
      [steamId, day, postRef, now, now + DAY_SECONDS]
    );
    if (result && result.affectedRows > 0) {
      return { ok: true, expiresAt: now + DAY_SECONDS, already: false };
    }
    const [rows] = await pool.query(
      "SELECT post_ref, expires_at FROM social_post_days WHERE steam_id = ? AND uk_day = ? LIMIT 1",
      [steamId, day]
    );
    if (rows[0] && rows[0].post_ref === postRef) {
      return { ok: true, expiresAt: Number(rows[0].expires_at), already: true };
    }
    return { ok: false, error: "already_today" };
  } catch (e) {
    if (isMissingTable(e)) throw migrationNeeded();
    throw e;
  }
}

// Staff took a claimed post's reward back. -> { ok: true, revoked: <rows> }
async function revokeSocialDay(steamId, postRef) {
  if (!POST_REF.test(String(postRef || ""))) throw badRequest("bad post reference");
  if (!isConfigured()) return { ok: true, revoked: 0 };
  try {
    const [result] = await getPool().query(
      "UPDATE social_post_days SET revoked_at = ? WHERE steam_id = ? AND post_ref = ? AND revoked_at = 0",
      [nowSeconds(), steamId, postRef]
    );
    return { ok: true, revoked: (result && result.affectedRows) || 0 };
  } catch (e) {
    if (isMissingTable(e)) throw migrationNeeded();
    throw e;
  }
}

module.exports = {
  SOCIAL_ROLE,
  DAY_SECONDS,
  activeMembershipRows,
  activeUntil,
  grantSocialDay,
  revokeSocialDay
};
