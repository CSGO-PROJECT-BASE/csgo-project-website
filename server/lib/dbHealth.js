"use strict";

// Backs the Admin page's System tab (server/routes/admin.js's /health,
// views/pages/admin.ejs). This app talks to MySQL through three separately-
// credentialed pools (server/lib/db.js's read-only whitelist/catalog pool,
// writeDb.js's write-scoped pool, sessionDb.js's session-store pool - see
// each file's own header for why they're kept apart) plus a handful of
// external integrations that are either configured or aren't. None of that
// was visible anywhere before this - a broken pool degrades every affected
// feature gracefully (see whitelistDb.js/sessionStore.js's fail-closed
// designs) rather than crashing, which is the right behavior for a visitor
// but means a real outage previously only showed up as a grep through
// server logs. This gives an admin the same picture at a glance.
const db = require("./db");
const writeDb = require("./writeDb");
const sessionDb = require("./sessionDb");
const dbApiClient = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

// A real query, not just "is the pool object constructed" - mysql2 pools
// are lazy (getPool() never itself proves connectivity), and the point of
// this check is "can the server actually reach this database right now".
// SELECT 1 is the cheapest possible round-trip; connectTimeout (4s, set on
// every pool) bounds how long a genuinely unreachable host can make this
// hang.
async function checkPool(mod, label) {
  if (!mod.isConfigured()) {
    return { label, configured: false, ok: false, latencyMs: null, error: null };
  }
  const startedAt = Date.now();
  try {
    await mod.getPool().query("SELECT 1");
    return { label, configured: true, ok: true, latencyMs: Date.now() - startedAt, error: null };
  } catch (e) {
    return { label, configured: true, ok: false, latencyMs: Date.now() - startedAt, error: e.message };
  }
}

// In DB_MODE=remote there are no local pools to ping - instead this calls
// the VPS's internal DB API's own /health (server/db-api/index.js), which
// runs this exact same function locally over there and returns its `pools`
// array as-is. The Admin page's System tab (views/pages/admin.ejs,
// js/admin.js) needs no changes either way, since the shape is identical.
async function getRemoteHealth() {
  const startedAt = Date.now();
  if (!process.env.DB_API_URL || !process.env.DB_API_TOKEN) {
    return {
      pools: [{ label: "Remote DB API", configured: false, ok: false, latencyMs: null, error: null }],
      checkedAt: Date.now()
    };
  }
  try {
    const body = await dbApiClient.getHealth();
    return { pools: Array.isArray(body.pools) ? body.pools : [], checkedAt: Date.now() };
  } catch (e) {
    return {
      pools: [{ label: "Remote DB API", configured: true, ok: false, latencyMs: Date.now() - startedAt, error: e.message }],
      checkedAt: Date.now()
    };
  }
}

async function getDbHealth() {
  if (REMOTE_MODE) {
    return getRemoteHealth();
  }
  const [whitelist, write, session] = await Promise.all([
    checkPool(db, "Whitelist / Read DB"),
    checkPool(writeDb, "Write DB"),
    checkPool(sessionDb, "Session DB")
  ]);
  return { pools: [whitelist, write, session], checkedAt: Date.now() };
}

// Configured-or-not only (no live outbound call) for the external services
// that already have their own graceful-degradation paths elsewhere in the
// app (steamApi.js, sentry.js, discordWidget.js) - this just surfaces
// whether each one is actually turned on, since each degrades silently by
// design and none of that was visible in one place before.
function getIntegrationStatus() {
  const remoteApiConfigured = Boolean(process.env.DB_API_URL && process.env.DB_API_TOKEN);
  const statuses = [
    { label: "Steam Web API", configured: Boolean(process.env.STEAM_API_KEY) },
    { label: "Sentry error tracking", configured: Boolean(process.env.SENTRY_DSN) },
    { label: "Discord roster bot", configured: Boolean(process.env.DISCORD_ROSTER_API_URL && process.env.DISCORD_ROSTER_API_TOKEN) },
    // Configured-or-not only, never the tokens themselves. These two are
    // only meaningful on the internal DB API (server/db-api/index.js), whose
    // /health is what this tab shows in DB_MODE=remote. Without the bot token
    // the Discord bot can't hand out Donator/Supporter roles or post
    // thank-yous; without the game token the game servers can't see roles or
    // apply the daily drop limit (payments still record either way).
    { label: "Discord bot access (roles and thank-yous)", configured: Boolean(process.env.BOT_API_TOKEN) },
    { label: "Game server access (role drops and daily limit)", configured: Boolean(process.env.GAME_API_TOKEN) },
    {
      label: "MySQL-backed sessions",
      // In remote mode, sessionDb.isConfigured() is never true (no
      // SESSION_DB_* on a shared-hosting deployment - see .env.example) even
      // though sessions ARE MySQL-backed, just via the remote API instead.
      configured: REMOTE_MODE
        ? process.env.SESSION_STORE === "mysql" && remoteApiConfigured
        : process.env.SESSION_STORE === "mysql" && sessionDb.isConfigured()
    }
  ];
  if (REMOTE_MODE) {
    statuses.push({ label: "Remote DB API (DB_MODE=remote)", configured: remoteApiConfigured });
  }
  return statuses;
}

module.exports = { getDbHealth, getIntegrationStatus };
