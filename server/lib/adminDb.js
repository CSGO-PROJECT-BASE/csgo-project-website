"use strict";

// Data layer for the website's Admin page (views/pages/admin.ejs,
// server/routes/admin.js). Reads use the same read-only pool as
// eloDb.js/friendsDb.js (server/lib/db.js, WHITELIST_DB_*); the one write
// this page performs (resolving a report) uses server/lib/writeDb.js, same
// as friendsDb.js/chatDb.js. Both accounts needed new GRANTs beyond what
// they had before this page existed - see sql/migrations/admin_panel_extensions.sql,
// which has to be run by an account with GRANT privilege (none of the
// three accounts in .env have it themselves).
//
// Deliberately does NOT expose spawning items, even though
// admin_whitelist's can_spawn_items column already exists - that stays in
// the game's own admin tooling (CsgoProjectAdminLauncher.exe) for now.
// Banning/unbanning, invite code management, and staff management used to
// be exposed here too (Bans/Invite Codes/Staff tabs) but were removed -
// that's all back to being game-admin-tooling-only, same as item spawning.

const { getPool, isConfigured } = require("./db");
const { getPool: getWritePool, isConfigured: isWriteConfigured } = require("./writeDb");
const { callRpc, makeRemoteProxy } = require("./dbApiClient");
const itemCatalog = require("./itemCatalog");
const { rarityFromNumber } = require("./rarity");
const { repairMojibakeName } = require("./displayName");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

// Same item_type -> image-resolver branching server/routes/inventory.js
// uses for a player's own inventory - reused here so the Trades tab's item
// detail shows the same artwork instead of duplicating that logic.
// `paintKit` should already be the effective one (paint_kit_override where
// set, falling back to the definition's - see the two callers below).
function resolveItemImage(itemType, defIndex, paintKit, displayName) {
  if (itemType === 0) {
    const skinImage = itemCatalog.resolveSkinImage(defIndex, paintKit, displayName);
    if (skinImage) return skinImage;
    // Same reclassification server/routes/inventory.js does for a
    // misclassified-as-Skin row (real sticker/coin/trophy, see its header
    // comment there) - resolved by what it actually is, not the flag.
    const stickerFallback = defIndex > 0 ? itemCatalog.resolveSticker(defIndex) : null;
    return stickerFallback ? stickerFallback.image : itemCatalog.resolveOtherItemImage(displayName, defIndex);
  }
  if (itemType === 1) {
    const resolved = itemCatalog.resolveSticker(defIndex);
    return resolved ? resolved.image : null;
  }
  return itemCatalog.resolveOtherItemImage(displayName, defIndex);
}

// item_instances.paint_kit_override is the per-instance REAL paint kit
// (Doppler phases, some gloves) - see the SELECT in skinsDb.js for the full
// reasoning. Falls back to the shared definition's when unset/0.
function effectivePaintKit(paintKitOverride, defPaintKit) {
  return paintKitOverride > 0 ? paintKitOverride : defPaintKit;
}

// isAdmin runs on every single app-shell page load (server/index.js's
// APP_PAGES loop needs it just to decide whether to show the sidebar's
// Admin link), not only on the admin page itself - cached the same way
// whitelistDb.js caches its own per-request check, for the same reason: an
// uncached DB round trip on every page view of the entire app is real,
// avoidable load for a value that changes on the order of "an admin was
// added/removed", not per-request.
const CACHE_TTL_MS = 30 * 1000;
// How long a DB failure is allowed to keep serving the last known value
// before falling back to "not admin" instead - same constant/reasoning as
// whitelistDb.js's STALE_GRACE_MS. Without this, the fallback below
// actually had no time bound at all (the comment claimed it matched
// whitelistDb's behavior; the code didn't), so a revoked admin kept full
// access for as long as a DB/DB-API outage lasted, no matter how long.
const STALE_GRACE_MS = 5 * 60 * 1000;
const adminCache = new Map();

// Is this player an admin? When in doubt: no.
async function isAdmin(steamId) {
  if (!REMOTE_MODE && !isConfigured()) return false;
  const cached = adminCache.get(steamId);
  if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
    return cached.isAdmin;
  }
  let admin;
  try {
    if (REMOTE_MODE) {
      admin = await callRpc("adminDb", "isAdmin", [steamId]);
    } else {
      const [rows] = await getPool().query("SELECT 1 FROM admin_whitelist WHERE steam_id = ? LIMIT 1", [steamId]);
      admin = rows.length > 0;
    }
  } catch (e) {
    // Fail closed but never throw: requireAdmin/requireAdminApi await this
    // directly with no try/catch of their own, and under Express 4 a
    // rejected async middleware is an unhandled rejection + hung request,
    // not a routed error. Serve the last known value only within
    // STALE_GRACE_MS of it actually being checked (matches whitelistDb's
    // stale-cache fallback for real now), otherwise deny.
    console.error("adminDb.isAdmin failed, falling back:", e.message);
    if (cached && Date.now() - cached.checkedAt < STALE_GRACE_MS) {
      return cached.isAdmin;
    }
    return false;
  }
  adminCache.set(steamId, { isAdmin: admin, checkedAt: Date.now() });
  return admin;
}

// Only can_moderate_reports is read here now - the other admin_whitelist
// flags (can_ban_players/can_manage_invites/can_manage_staff/
// can_spawn_items) gated the Bans/Invite Codes/Staff tabs and item
// spawning, none of which this page exposes any more.
async function getPermissions(steamId) {
  if (!isConfigured()) return null;
  const [rows] = await getPool().query(
    "SELECT can_moderate_reports FROM admin_whitelist WHERE steam_id = ?",
    [steamId]
  );
  if (!rows[0]) return null;
  return {
    canModerateReports: Boolean(rows[0].can_moderate_reports)
  };
}

// Records one row in admin_audit_log for a website-performed admin action -
// just report resolutions now (bans/staff changes/invite codes used to log
// here too, back when this page exposed those). Uses the exact same
// columns/format the game's own admin tooling already writes, so these
// actions show up in the Audit Log tab exactly like everything else there
// always has, not as a visibly different second format.
//
// Requires INSERT on admin_audit_log for cs_website_write, which that
// account deliberately did NOT have as of sql/migrations/admin_panel_extensions.sql -
// see that file's header for why, and sql/migrations/admin_audit_log_grant.sql for the
// GRANT that closes it. Until that GRANT is applied, every call here fails -
// caught so a missing GRANT can never break the admin action itself (already
// committed by the time this runs), only silently drop its own audit-trail
// entry. Logged loudly (not swallowed) so that's never mistaken for "nothing
// happened" - watch the server log after applying the GRANT below for this
// line to disappear.
async function logAction(actorSteamId, action, targetSteamId, detail) {
  if (!isWriteConfigured()) return;
  try {
    const nowSeconds = Math.floor(Date.now() / 1000);
    await getWritePool().query(
      "INSERT INTO admin_audit_log (actor_steam_id, action, target_steam_id, detail, created_at) VALUES (?, ?, ?, ?, ?)",
      [actorSteamId, action, targetSteamId || 0, (detail || "").slice(0, 1024), nowSeconds]
    );
  } catch (e) {
    console.error(
      `adminDb: could not write audit log entry for action "${action}" (target ${targetSteamId || 0}): ${e.message} - ` +
        "run sql/migrations/admin_audit_log_grant.sql if this is a missing GRANT."
    );
  }
}

async function getAuditLog(limit, search, actionFilter) {
  if (!isConfigured()) return [];
  const params = [];
  const conditions = [];
  // Matches against the actor's/target's own persona_name (not a steam_id
  // string match - an admin searching is thinking "which person", not
  // "which 17-digit id") and the action name itself, so "spawn" finds
  // spawn_items and a staff member's name finds everything they've done.
  if (search && search.trim()) {
    conditions.push("(actor.persona_name LIKE ? OR target.persona_name LIKE ? OR actor.display_name LIKE ? OR target.display_name LIKE ? OR a.action LIKE ?)");
    // Escape LIKE metacharacters so a typed % or _ is matched literally
    // rather than acting as a wildcard (cheap scan-everything queries).
    const likeTerm = `%${search.trim().replace(/[\\%_]/g, "\\$&")}%`;
    params.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);
  }
  // Exact match, not LIKE - this is the Action Type dropdown (populated
  // from getAuditLogActionTypes below), not free text, so it always sends
  // back one of the literal values already in the table.
  if (actionFilter && actionFilter.trim()) {
    conditions.push("a.action = ?");
    params.push(actionFilter.trim().slice(0, 32));
  }
  const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 300));
  const [rows] = await getPool().query(
    `SELECT a.audit_id, a.actor_steam_id, CAST(a.actor_steam_id AS CHAR) AS actor_steam_id_str,
            COALESCE(NULLIF(actor.display_name, ''), actor.persona_name, '') AS actor_name,
            a.action, a.target_steam_id, CAST(a.target_steam_id AS CHAR) AS target_steam_id_str,
            COALESCE(NULLIF(target.display_name, ''), target.persona_name, '') AS target_name,
            a.detail, a.created_at
     FROM admin_audit_log a
     LEFT JOIN website_players actor ON actor.steam_id = a.actor_steam_id
     LEFT JOIN website_players target ON target.steam_id = a.target_steam_id
     ${whereClause}
     ORDER BY a.created_at DESC, a.audit_id DESC
     LIMIT ?`,
    params
  );
  return rows.map((row) => ({
    auditId: row.audit_id,
    actorSteamId: row.actor_steam_id_str,
    actorName: row.actor_name || null,
    action: row.action,
    targetSteamId: row.target_steam_id > 0 ? row.target_steam_id_str : null,
    targetName: row.target_name || null,
    detail: row.detail,
    createdAt: row.created_at
  }));
}

// Powers the Audit Log tab's Action Type filter dropdown - queried fresh
// rather than hardcoded, so it always reflects whatever action strings
// actually exist in the table (the game's own admin tooling and this
// website both write to admin_audit_log, and can each add new action
// names over time without this list going stale).
async function getAuditLogActionTypes() {
  if (!isConfigured()) return [];
  const [rows] = await getPool().query("SELECT DISTINCT action FROM admin_audit_log ORDER BY action");
  return rows.map((row) => row.action);
}

// The list of reports.
async function getReports(status, limit) {
  if (!isConfigured()) return [];
  const openOnly = status === "open";
  const [rows] = await getPool().query(
    `SELECT r.report_id, CAST(r.reporter_steam_id AS CHAR) AS reporter_steam_id,
            COALESCE(NULLIF(reporter.display_name, ''), reporter.persona_name, '') AS reporter_name,
            CAST(r.subject_steam_id AS CHAR) AS subject_steam_id,
            COALESCE(NULLIF(subject.display_name, ''), subject.persona_name, '') AS subject_name,
            r.reason, r.created_at, r.resolved_at,
            CAST(r.resolved_by AS CHAR) AS resolved_by,
            COALESCE(NULLIF(resolver.display_name, ''), resolver.persona_name, '') AS resolved_by_name
     FROM player_reports r
     LEFT JOIN website_players reporter ON reporter.steam_id = r.reporter_steam_id
     LEFT JOIN website_players subject ON subject.steam_id = r.subject_steam_id
     LEFT JOIN website_players resolver ON resolver.steam_id = r.resolved_by
     ${openOnly ? "WHERE r.resolved_at = 0" : ""}
     ORDER BY r.created_at DESC
     LIMIT ?`,
    [Math.min(Math.max(Number(limit) || 100, 1), 300)]
  );
  return rows.map((row) => ({
    reportId: row.report_id,
    reporterSteamId: row.reporter_steam_id,
    reporterName: row.reporter_name || null,
    subjectSteamId: row.subject_steam_id,
    subjectName: row.subject_name || null,
    reason: row.reason,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at > 0 ? row.resolved_at : null,
    resolvedByName: row.resolved_at > 0 ? row.resolved_by_name || row.resolved_by : null
  }));
}

async function resolveReport(reportId, resolvedBySteamId) {
  if (!isWriteConfigured()) return { ok: false, error: "not_configured" };
  const permissions = await getPermissions(resolvedBySteamId);
  if (!permissions || !permissions.canModerateReports) {
    return { ok: false, error: "forbidden" };
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const [result] = await getWritePool().query(
    "UPDATE player_reports SET resolved_at = ?, resolved_by = ? WHERE report_id = ? AND resolved_at = 0",
    [nowSeconds, resolvedBySteamId, reportId]
  );
  if (result.affectedRows === 0) {
    return { ok: false, error: "not_found_or_already_resolved" };
  }
  const [[row]] = await getWritePool().query("SELECT subject_steam_id FROM player_reports WHERE report_id = ?", [reportId]);
  await logAction(resolvedBySteamId, "report_resolve", row ? row.subject_steam_id : 0, `report_id=${reportId}`);
  return { ok: true };
}

// Powers the summary ticker at the top of the page - one query per number
// rather than pulling full row sets just to count them client-side.
async function getSummary() {
  if (!isConfigured()) return null;
  const pool = getPool();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const todayStart = nowSeconds - (nowSeconds % 86400);
  const [[openReports]] = await pool.query("SELECT COUNT(*) AS n FROM player_reports WHERE resolved_at = 0");
  const [[actionsToday]] = await pool.query("SELECT COUNT(*) AS n FROM admin_audit_log WHERE created_at >= ?", [todayStart]);
  // website_sessions.expires is a Unix-seconds column (express-mysql-session's
  // own schema, see sql/migrations/website_extensions.sql) - not a persistent "was ever
  // online" count, just however many login sessions haven't expired yet.
  const [[activeSessions]] = await pool.query("SELECT COUNT(*) AS n FROM website_sessions WHERE expires > ?", [nowSeconds]);
  return {
    openReports: openReports.n,
    actionsToday: actionsToday.n,
    activeSessions: activeSessions.n
  };
}

// --- Player Lookup ----------------------------------------------------
// A single dossier view pulling together everything else on this page
// already tracks per-player (whitelist/admin status, bans, reports, rank),
// instead of an admin manually cross-referencing 3 separate tabs by hand
// every time someone asks "what's the deal with this player".

async function searchPlayers(query) {
  if (!isConfigured()) return [];
  const trimmed = (query || "").trim();
  if (!trimmed) return [];
  const pool = getPool();
  if (/^\d{17}$/.test(trimmed)) {
    const [rows] = await pool.query(
      "SELECT CAST(steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(display_name, ''), persona_name) AS persona_name FROM website_players WHERE steam_id = ? LIMIT 1",
      [trimmed]
    );
    return rows.map((r) => ({ steamId: r.steam_id, personaName: r.persona_name || null }));
  }
  const [rows] = await pool.query(
    "SELECT CAST(steam_id AS CHAR) AS steam_id, COALESCE(NULLIF(display_name, ''), persona_name) AS persona_name FROM website_players WHERE persona_name LIKE ? OR display_name LIKE ? ORDER BY last_seen_at DESC LIMIT 20",
    [`%${trimmed}%`, `%${trimmed}%`]
  );
  return rows.map((r) => ({ steamId: r.steam_id, personaName: r.persona_name || null }));
}

// Everything staff may see about one player.
async function getPlayerDossier(steamId) {
  if (!isConfigured()) return null;
  if (!/^\d{17}$/.test(steamId)) return null;
  const pool = getPool();

  const [[player]] = await pool.query(
    "SELECT COALESCE(NULLIF(display_name, ''), persona_name) AS persona_name, created_at, last_login_at, last_seen_at FROM website_players WHERE steam_id = ?",
    [steamId]
  );
  if (!player) return null;

  const [[whitelistRow]] = await pool.query("SELECT 1 AS ok FROM admin_whitelist WHERE steam_id = ?", [steamId]);
  const [[redeemedRow]] = await pool.query("SELECT 1 AS ok FROM invite_redemptions WHERE steam_id = ?", [steamId]);
  // Same rule as whitelistDb.js: a launcher sign-in also counts (10 Nov 2026).
  const [[launcherRow]] = await pool.query("SELECT 1 AS ok FROM website_players WHERE steam_id = ? AND has_launcher = 1", [steamId]);
  const [[eloRow]] = await pool.query("SELECT skill_rating, placement_matches_played FROM player_elo WHERE steam_id = ?", [steamId]);

  const [reportsFiled] = await pool.query(
    `SELECT r.report_id, CAST(r.subject_steam_id AS CHAR) AS subject_steam_id, COALESCE(NULLIF(subject.display_name, ''), subject.persona_name, '') AS subject_name,
            r.reason, r.created_at, r.resolved_at
     FROM player_reports r
     LEFT JOIN website_players subject ON subject.steam_id = r.subject_steam_id
     WHERE r.reporter_steam_id = ?
     ORDER BY r.created_at DESC`,
    [steamId]
  );

  const [reportsReceived] = await pool.query(
    `SELECT r.report_id, CAST(r.reporter_steam_id AS CHAR) AS reporter_steam_id, COALESCE(NULLIF(reporter.display_name, ''), reporter.persona_name, '') AS reporter_name,
            r.reason, r.created_at, r.resolved_at
     FROM player_reports r
     LEFT JOIN website_players reporter ON reporter.steam_id = r.reporter_steam_id
     WHERE r.subject_steam_id = ?
     ORDER BY r.created_at DESC`,
    [steamId]
  );

  return {
    steamId,
    personaName: player.persona_name || null,
    createdAt: player.created_at || null,
    lastLoginAt: player.last_login_at || null,
    lastSeenAt: player.last_seen_at || null,
    isAdmin: Boolean(whitelistRow),
    isWhitelisted: Boolean(whitelistRow) || Boolean(redeemedRow) || Boolean(launcherRow),
    skillRating: eloRow ? eloRow.skill_rating : null,
    placementMatchesPlayed: eloRow ? eloRow.placement_matches_played : 0,
    reportsFiled: reportsFiled.map((r) => ({
      reportId: r.report_id,
      subjectSteamId: r.subject_steam_id,
      subjectName: r.subject_name || null,
      reason: r.reason,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at > 0 ? r.resolved_at : null
    })),
    reportsReceived: reportsReceived.map((r) => ({
      reportId: r.report_id,
      reporterSteamId: r.reporter_steam_id,
      reporterName: r.reporter_name || null,
      reason: r.reason,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at > 0 ? r.resolved_at : null
    }))
  };
}

// --- Trades & Market Activity ------------------------------------------

// The list of trades.
async function getTrades(limit) {
  if (!isConfigured()) return [];
  const [rows] = await getPool().query(
    `SELECT t.trade_id, CAST(t.player_a AS CHAR) AS player_a, COALESCE(NULLIF(a.display_name, ''), a.persona_name, '') AS player_a_name,
            CAST(t.player_b AS CHAR) AS player_b, COALESCE(NULLIF(b.display_name, ''), b.persona_name, '') AS player_b_name,
            t.status, t.created_at, t.resolved_at, t.player_a_cents, t.player_b_cents,
            (SELECT COUNT(*) FROM trade_items ti WHERE ti.trade_id = t.trade_id) AS item_count
     FROM trade_history t
     LEFT JOIN website_players a ON a.steam_id = t.player_a
     LEFT JOIN website_players b ON b.steam_id = t.player_b
     ORDER BY t.created_at DESC
     LIMIT ?`,
    [Math.min(Math.max(Number(limit) || 100, 1), 300)]
  );
  // status is a tinyint with no lookup table in the schema - matches the
  // four states the app's own InventoryRepository::TradeRow comment
  // documents (csgo_project/include/csgo_project/inventory_repository.hpp):
  // 0 pending, 1 completed, 2 cancelled BY THE SENDER, 3 declined BY THE
  // RECEIVER. This used to only know the first three, so a declined trade
  // showed as the raw fallback "Status 3" instead of a real label.
  const STATUS_LABELS = { 0: "Pending", 1: "Completed", 2: "Cancelled", 3: "Declined" };
  return rows.map((row) => ({
    tradeId: row.trade_id,
    playerASteamId: row.player_a,
    playerAName: row.player_a_name || row.player_a,
    playerBSteamId: row.player_b,
    playerBName: row.player_b_name || row.player_b,
    status: STATUS_LABELS[row.status] || `Status ${row.status}`,
    itemCount: row.item_count,
    // Real wallet cash either side put into the trade, on top of (never
    // folded into) the items themselves - the app's own bridge_commands.cpp
    // keeps this deliberately separate from item value for the same reason:
    // an item's value is an estimate that moves as price lookups land, cash
    // is an exact figure that actually left a wallet, and adding the two
    // would produce a number that's part valuation and part fact. This was
    // being read out of trade_history (it's always been there - see the
    // ensure_schema migration that added player_a_cents/player_b_cents) but
    // never selected, so a cash-involving trade looked identical to a pure
    // item-for-item one in the admin panel. null (not 0) when neither side
    // put in any cash, so the UI can skip the column entirely for the
    // overwhelming majority of trades that never involved money at all.
    playerACents: row.player_a_cents > 0 ? row.player_a_cents : null,
    playerBCents: row.player_b_cents > 0 ? row.player_b_cents : null,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at > 0 ? row.resolved_at : null
  }));
}

// Item-level detail for one trade, shown on demand (Trades tab's "View
// Items" toggle) rather than joined into every row of the main list - a
// trade can carry dozens of items and most rows are never expanded.
async function getTradeItems(tradeId) {
  if (!isConfigured()) return [];
  const [rows] = await getPool().query(
    `SELECT ti.item_id, CAST(ti.original_owner AS CHAR) AS original_owner, COALESCE(NULLIF(orig.display_name, ''), orig.persona_name, '') AS original_owner_name,
            CAST(ti.new_owner AS CHAR) AS new_owner, COALESCE(NULLIF(dest.display_name, ''), dest.persona_name, '') AS new_owner_name,
            COALESCE(def.display_name, '') AS item_name, def.rarity, def.item_type, def.def_index, def.paint_kit,
            ii.paint_kit_override
     FROM trade_items ti
     LEFT JOIN website_players orig ON orig.steam_id = ti.original_owner
     LEFT JOIN website_players dest ON dest.steam_id = ti.new_owner
     LEFT JOIN item_instances ii ON ii.item_id = ti.item_id
     LEFT JOIN item_definitions def ON def.definition_id = ii.definition_id
     WHERE ti.trade_id = ?`,
    [tradeId]
  );
  return rows.map((row) => {
    const itemName = repairMojibakeName(row.item_name);
    return {
      itemId: row.item_id,
      itemName: itemName || `Item #${row.item_id}`,
      rarity: row.rarity != null ? rarityFromNumber(row.rarity) : null,
      image: resolveItemImage(row.item_type, row.def_index, effectivePaintKit(row.paint_kit_override, row.paint_kit), itemName),
      originalOwnerSteamId: row.original_owner,
      originalOwnerName: row.original_owner_name || row.original_owner,
      newOwnerSteamId: row.new_owner,
      newOwnerName: row.new_owner_name || row.new_owner
    };
  });
}

// The list of sales.
async function getMarketSales(limit) {
  if (!isConfigured()) return [];
  const [rows] = await getPool().query(
    `SELECT s.sale_id, CAST(s.buyer_steam_id AS CHAR) AS buyer_steam_id, COALESCE(NULLIF(buyer.display_name, ''), buyer.persona_name, '') AS buyer_name,
            CAST(s.seller_steam_id AS CHAR) AS seller_steam_id, COALESCE(NULLIF(seller.display_name, ''), seller.persona_name, '') AS seller_name,
            s.price, s.sold_at,
            COALESCE(def.display_name, '') AS item_name, def.rarity, def.item_type, def.def_index, def.paint_kit,
            ii.paint_kit_override
     FROM market_sales s
     LEFT JOIN website_players buyer ON buyer.steam_id = s.buyer_steam_id
     LEFT JOIN website_players seller ON seller.steam_id = s.seller_steam_id
     LEFT JOIN market_listings l ON l.listing_id = s.listing_id
     LEFT JOIN item_instances ii ON ii.item_id = l.item_id
     LEFT JOIN item_definitions def ON def.definition_id = ii.definition_id
     ORDER BY s.sold_at DESC
     LIMIT ?`,
    [Math.min(Math.max(Number(limit) || 100, 1), 300)]
  );
  return rows.map((row) => {
    const itemName = repairMojibakeName(row.item_name);
    return {
      saleId: row.sale_id,
      buyerSteamId: row.buyer_steam_id,
      buyerName: row.buyer_name || row.buyer_steam_id,
      sellerSteamId: row.seller_steam_id,
      sellerName: row.seller_name || row.seller_steam_id,
      itemName: itemName || null,
      rarity: row.rarity != null ? rarityFromNumber(row.rarity) : null,
      image: resolveItemImage(row.item_type, row.def_index, effectivePaintKit(row.paint_kit_override, row.paint_kit), itemName),
      price: row.price,
      soldAt: row.sold_at
    };
  });
}

const localExports = {
  isAdmin,
  getPermissions,
  getSummary,
  getAuditLog,
  getAuditLogActionTypes,
  getReports,
  resolveReport,
  searchPlayers,
  getPlayerDossier,
  getTrades,
  getTradeItems,
  getMarketSales
};

// In DB_MODE=remote, every export except isAdmin proxies to the VPS's
// internal DB API instead of querying MySQL directly. isAdmin keeps its own
// wrapper above (see its REMOTE_MODE branch) so the existing 30s in-process
// cache still absorbs repeat calls - it runs on every single app-shell page
// load (server/index.js's APP_PAGES loop) - instead of adding a network
// round trip to every page view.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("adminDb", localExports, [
      "getPermissions",
      "getSummary",
      "getAuditLog",
      "getAuditLogActionTypes",
      "getReports",
      "resolveReport",
      "searchPlayers",
      "getPlayerDossier",
      "getTrades",
      "getTradeItems",
      "getMarketSales"
    ])
  : localExports;
