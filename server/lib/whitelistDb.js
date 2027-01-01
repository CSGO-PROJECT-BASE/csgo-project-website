// Is this Steam account a member, an admin or banned. Remembers for a short
// time.

"use strict";

const { getPool, isConfigured } = require("./db");
const { callRpc } = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

const CACHE_TTL_MS = Number(process.env.WHITELIST_CACHE_TTL_MS) || 30 * 1000;

const STALE_GRACE_MS = 5 * 60 * 1000;

const cache = new Map();

let warnedNotConfigured = false;

async function queryIsRedeemed(steamId) {
  const [rows] = await getPool().query("SELECT 1 FROM invite_redemptions WHERE steam_id = ? LIMIT 1", [steamId]);
  return rows.length > 0;
}

async function queryIsAdmin(steamId) {
  const [rows] = await getPool().query("SELECT 1 FROM admin_whitelist WHERE steam_id = ? LIMIT 1", [steamId]);
  return rows.length > 0;
}

// 10 Nov 2026: players who signed up in the launcher before invite codes
// existed (or were let in some other way the launcher allows) have a players
// row but no invite_redemptions row. The launcher lets them in ("existing
// players are grandfathered"), but the website turned them away with "This
// Steam account doesn't have access yet". The launcher gives every account a
// token (players.auth_token) the first time it signs in, and nothing else
// sets it, so a non-empty token means "has signed in with the launcher". A
// bare players row is NOT enough: gifts, admin grants and auctions can make
// one for a Steam ID that never used the launcher.
async function queryHasLauncherAccount(steamId) {
  const [rows] = await getPool().query("SELECT 1 FROM website_players WHERE steam_id = ? AND has_launcher = 1 LIMIT 1", [steamId]);
  return rows.length > 0;
}

// The three answers getAccessStatus() can give.
const STATUS_ALLOWED = "allowed";
const STATUS_BANNED = "banned";
const STATUS_NO_ACCESS = "no_access";
const STATUSES = new Set([STATUS_ALLOWED, STATUS_BANNED, STATUS_NO_ACCESS]);

// 10 Nov 2026 (round 2): banned players are kept out of the website too.
// EVERY active ban counts, whatever its reason or scope (all, launcher or
// matchmaking). A ban is active when it has not been lifted and has not run
// out yet - the same rule the launcher host and
// server/scripts/check-website-access.js use.
//
// If the database account is not allowed to read player_bans (the grant is
// in sql/vps-setup.sql) or the table is missing, the
// ban check is skipped with a loud warning instead of turning EVERY player
// away. A connection problem is different: that still fails the whole check,
// exactly as before (retry once, then the stale grace below, then "no").
const BAN_SETUP_ERRORS = new Set(["ER_TABLEACCESS_DENIED_ERROR", "ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR", "ER_DBACCESS_DENIED_ERROR"]);
let lastBanSetupWarningAt = 0;

// Is this player banned?
async function queryIsBanned(steamId) {
  const now = Math.floor(Date.now() / 1000);
  try {
    const [rows] = await getPool().query(
      "SELECT 1 FROM player_bans WHERE steam_id = ? AND lifted_at = 0 AND (expires_at = 0 OR expires_at > ?) LIMIT 1",
      [steamId, now]
    );
    return rows.length > 0;
  } catch (e) {
    if (e && BAN_SETUP_ERRORS.has(e.code)) {
      if (Date.now() - lastBanSetupWarningAt > 10 * 60 * 1000) {
        lastBanSetupWarningAt = Date.now();
        console.error(
          "WARNING: the website cannot read player_bans (" + e.code + "), so banned players are NOT being kept out. " +
            "Give the website's read-only database account SELECT on player_bans (the GRANT lines are in sql/vps-setup.sql)."
        );
      }
      return false;
    }
    throw e;
  }
}

// "allowed", "banned" or "no_access". A ban wins over everything else, admins
// included.
async function queryAccessStatus(steamId) {
  const [banned, redeemed, admin, launcher] = await Promise.all([
    queryIsBanned(steamId),
    queryIsRedeemed(steamId),
    queryIsAdmin(steamId),
    queryHasLauncherAccount(steamId)
  ]);
  if (banned) return STATUS_BANNED;
  return redeemed || admin || launcher ? STATUS_ALLOWED : STATUS_NO_ACCESS;
}

// Remote mode (cPanel asking the VPS). The VPS copy may be older than the
// cPanel copy for a while after an update, and an old VPS does not know
// getAccessStatus (it answers "not_allowed"). Rather than turning every
// player away until the VPS is updated, fall back to the old yes/no call
// (which cannot tell a ban apart) and try the new call again in 10 minutes.
const REMOTE_RETRY_NEW_CALL_MS = 10 * 60 * 1000;
let remoteLacksAccessStatusSince = 0;

async function remoteAccessStatus(steamId) {
  if (!remoteLacksAccessStatusSince || Date.now() - remoteLacksAccessStatusSince > REMOTE_RETRY_NEW_CALL_MS) {
    try {
      const status = await callRpc("whitelistDb", "getAccessStatus", [steamId]);
      remoteLacksAccessStatusSince = 0;
      return STATUSES.has(status) ? status : STATUS_NO_ACCESS;
    } catch (e) {
      if (!/not_allowed/.test(String(e && e.message))) throw e;
      remoteLacksAccessStatusSince = Date.now();
      console.warn(
        "The VPS database API does not know whitelistDb.getAccessStatus yet - copy the new server/lib/whitelistDb.js and " +
          "server/db-api/index.js to the VPS and restart cs-db-api. Until then banned players get the plain 'no access' page."
      );
    }
  }
  const whitelisted = await callRpc("whitelistDb", "isWhitelisted", [steamId]);
  return whitelisted ? STATUS_ALLOWED : STATUS_NO_ACCESS;
}

// One retry after a short pause: the first query after an idle period tends
// to land on a dead pooled MySQL connection (or, in remote mode, a stale
// keep-alive socket to the DB API) and dies with ECONNRESET. Without this,
// that one-off blip was swallowed by isWhitelisted's catch and reported as
// "not whitelisted" - which, on the Steam login callback, bounced a genuinely
// whitelisted account to /access-denied.html on the FIRST sign-in attempt
// (the second attempt got a fresh connection and worked). The retry gets a
// fresh connection; a real outage still fails after the second attempt and
// keeps the existing fail-closed behavior.
async function checkWithRetry(steamId) {
  try {
    return REMOTE_MODE ? await remoteAccessStatus(steamId) : await queryAccessStatus(steamId);
  } catch (e) {
    console.warn("Whitelist check failed for steamId " + steamId + ", retrying once:", e.message);
    await new Promise((resolve) => setTimeout(resolve, 250));
    return REMOTE_MODE ? await remoteAccessStatus(steamId) : await queryAccessStatus(steamId);
  }
}

// The full answer for one Steam account: "allowed", "banned" or "no_access".
// Runs on every signed-in request (server/lib/authMiddleware.js), so a player
// banned while signed in is thrown out on their next page or data request
// once the short cache below runs out (30 seconds by default) - no extra
// database trip, the ban is read in the same check as the rest.
async function getAccessStatus(steamId) {
  if (!REMOTE_MODE && !isConfigured()) {
    if (!warnedNotConfigured) {
      console.warn(
        "Whitelist DB is not configured (WHITELIST_DB_HOST/USER/NAME) - " +
          "every account is being treated as NOT whitelisted. Fill in .env - see .env.example."
      );
      warnedNotConfigured = true;
    }
    return STATUS_NO_ACCESS;
  }

  const cached = cache.get(steamId);
  if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
    return cached.status;
  }

  try {
    // This 30s cache absorbs repeat calls either way - it runs on every
    // single authenticated request (server/lib/authMiddleware.js) - so in
    // remote mode it's what keeps a page load from needing a network round
    // trip to the VPS on every request, not just every DB query.
    const status = await checkWithRetry(steamId);
    cache.set(steamId, { status, checkedAt: Date.now() });
    return status;
  } catch (e) {
    console.error("Whitelist DB check failed for steamId " + steamId + ":", e.message);
    if (cached && Date.now() - cached.checkedAt < STALE_GRACE_MS) {
      console.warn("Serving stale whitelist result for " + steamId + " while the DB is unreachable.");
      return cached.status;
    }
    return STATUS_NO_ACCESS;
  }
}

// The old yes/no answer, kept for anything that only needs that (and for an
// older cPanel copy asking a newer VPS). A banned account is a "no".
async function isWhitelisted(steamId) {
  return (await getAccessStatus(steamId)) === STATUS_ALLOWED;
}

// For tests only: forget every cached answer.
function clearCache() {
  cache.clear();
  remoteLacksAccessStatusSince = 0;
}

module.exports = { isWhitelisted, getAccessStatus, clearCache, STATUS_ALLOWED, STATUS_BANNED, STATUS_NO_ACCESS };
