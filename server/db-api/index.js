// Small program ON THE VPS: runs a fixed list of database questions for the
// website, the bot (/bot/rpc) and the game servers (/game/player).

"use strict";

require("dotenv").config();

// This process is ALWAYS the local-mode side: it sits next to MySQL and is
// what a DB_MODE=remote website deployment calls into. If it ever picked up
// DB_MODE=remote itself (e.g. from a shared .env, or a copy-pasted cPanel
// env block), every *Db.js module below would proxy its own calls back to
// DB_API_URL - potentially this very service - instead of querying MySQL.
// Forcing it off here, before any lib module is required, makes the
// "always local mode" guarantee the comments below rely on actually true
// rather than a convention.
delete process.env.DB_MODE;

// Must run before express/route modules are required so Sentry's
// auto-instrumentation can see them - same ordering requirement as
// server/index.js, see server/lib/sentry.js.
const Sentry = require("../lib/sentry");

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const { requireBearerToken, hasAnyValidToken, requireTokenFrom } = require("../lib/internalAuth");
const dbHealth = require("../lib/dbHealth");
const dropsDb = require("../lib/dropsDb");
const donationsConfig = require("../lib/donationsConfig");
const discordDonationNotifier = require("../lib/discordDonationNotifier");
const { isValidSteamId64 } = require("../lib/donationValidation");
const { ukDate } = require("../lib/supporterRoles");
// Memberships won in the cups, the Major and giveaways (24 Dec 2026).
const giftsDb = require("../lib/giftsDb");
const giveawayGifts = require("../lib/giveawayGifts");

// Every module this service is willing to dispatch RPC calls to, and
// exactly which of its exports are callable - this allowlist IS the
// security boundary (a hardcoded lookup table, not a dynamic
// require()-by-string), not the bearer token alone. A function left off a
// list here simply can't be called remotely even if it's exported locally
// - see server/lib/dbApiClient.js's makeRemoteProxy, which already keeps
// pure helpers (constants, clamp functions, etc.) local on the calling
// side and never sends them here at all, so this list only needs the
// actual DB-backed operations from each file.
//
// Requiring these here (rather than the whole app importing them) runs
// each file with DB_MODE unset on THIS process specifically (see the
// `delete process.env.DB_MODE` above) - always local mode, always the real
// MySQL-backed implementation, regardless of what DB_MODE is set to on
// whichever website deployment is calling in. That's intentional: this
// service is what "local mode" runs as on the VPS.
const MODULES = {
  adminDb: require("../lib/adminDb"),
  chatDb: require("../lib/chatDb"),
  donationsDb: require("../lib/donationsDb"),
  patreonDb: require("../lib/patreonDb"),
  eloDb: require("../lib/eloDb"),
  exchangeDb: require("../lib/exchangeDb"),
  friendsDb: require("../lib/friendsDb"),
  inventoryDb: require("../lib/inventoryDb"),
  profileDb: require("../lib/profileDb"),
  skinsDb: require("../lib/skinsDb"),
  whitelistDb: require("../lib/whitelistDb"),
  reviewsDb: require("../lib/reviewsDb"),
  // Ban appeals (11 Dec 2026): the appeal page reads and sends through /rpc,
  // the Discord bot opens tickets and records staff's answer through /bot/rpc.
  banAppealsDb: require("../lib/banAppealsDb"),
  // Messages and tickets for players with no Discord (22 Dec 2026): the
  // messages page reads and sends through /rpc, the bot through /bot/rpc.
  messagesDb: require("../lib/messagesDb"),
  liveNumbersDb: require("../lib/liveNumbersDb"),
  // The Steam picture addresses the host saves (23 Dec 2026).
  playerPicturesDb: require("../lib/playerPicturesDb"),
  // Prices and item details from the community host on this same VPS (11 Nov
  // 2026): the host only answers 127.0.0.1, so the website asks through here.
  hostItems: require("../lib/hostItems"),
  sessionRpc: require("../lib/sessionRpc"),
  // Our Trustpilot score (2 Dec 2026): Trustpilot turns the website's host
  // away, so the website asks the VPS to read the Trustpilot page instead.
  trustpilot: require("../lib/trustpilot"),
  // Our Discord support rating (17 Dec 2026): the bot sends the totals through
  // /bot/rpc saveSupportRating, the website reads them through /rpc.
  supportRating: require("../lib/supportRating")
};
// Not in the /rpc allowlist: only the Discord bot reaches it, through
// /bot/rpc (grantSocialDay, revokeSocialDay).
const socialRewardDb = require("../lib/socialRewardDb");

// Object.create(null) + Object.hasOwn() below: a plain `{}` inherits
// Object.prototype, so a request naming module "__proto__" or
// "constructor" would resolve to a real (non-array) value and blow up
// inside the handler instead of being rejected as not_allowed.
const ALLOWLIST = Object.assign(Object.create(null), {
  adminDb: [
    "isAdmin",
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
  ],
  chatDb: ["listMessages", "listConversations", "sendMessage", "markRead"],
  donationsDb: [
    "upsertPayment",
    "updateStatusByPaymentId",
    "markDiscordNotified",
    "requeueThanks",
    "findByReference",
    "getMonthlyTotal",
    "upsertSubscription",
    "updateSubscriptionStatus",
    "findSubscriptionBySquareId",
    "listSubscriptionsBySteamId",
    "expireEndedSubscriptions",
    "getRoleSummary"
  ],
  // Patreon memberships (18 Nov 2026). The same list as REMOTE_METHODS in
  // server/lib/patreonDb.js.
  patreonDb: ["saveMember", "linkAccount", "unlinkAccount", "getStatus", "reconcileMembers", "finishReconcile", "getCreatorTokens", "saveCreatorTokens"],
  eloDb: ["getEloProfile", "getLeaderboard", "getLeagueLeaderboard", "getMatchHistory", "getCareerStats"],
  exchangeDb: ["listItems", "listCollections", "listWeapons", "listSouvenirTournaments", "getDefinitionOwnership"],
  friendsDb: [
    "getFriendsPresence",
    "searchPlayers",
    "listFriendLinks",
    "areFriends",
    "sendFriendRequest",
    "acceptFriendRequest",
    "removeFriendLink"
  ],
  inventoryDb: ["listInventory", "getFloatRanks"],
  profileDb: ["getJoinedAt", "getAboutOverrides", "upsertAbout"],
  skinsDb: [
    "listItems",
    "listPriceSortFields",
    "listItemsByIds",
    "listCollections",
    "listAppliedStickerDefs",
    "listSouvenirTournaments",
    "getItemHistory"
  ],
  // getAccessStatus (10 Nov 2026) also says when the account is banned, so the
  // website can show "this account is banned" instead of "no access yet".
  whitelistDb: ["isWhitelisted", "getAccessStatus"],
  // Reviews (2 Nov 2026): the website only reads them. Saving and hiding a
  // review is the Discord bot's job, through /bot/rpc below.
  reviewsDb: ["listReviews", "getOwnSummary"],
  // Ban appeals (11 Dec 2026): the appeal page's two calls. The Steam ID is
  // always the one the website's own Steam sign-in proved.
  banAppealsDb: ["getAppealState", "submitAppeal"],
  // Messages page (22 Dec 2026): the Steam ID is always the one the website's
  // own Steam sign-in proved.
  messagesDb: ["getThreads", "openTicket", "reply", "markRead"],
  // Live player numbers for the home page (2 Nov 2026).
  liveNumbersDb: ["getLiveNumbers"],
  playerPicturesDb: ["getSavedPictures"],
  // The launcher's own prices and item details, from the host beside this
  // service (11 Nov 2026). Needs HOST_ITEMS_PASSWORD in this service's .env
  // (the password line of csgo_project_web_items.cfg beside the host).
  hostItems: ["getInventory", "getItems", "getCurrencies", "getValueOrder"],
  sessionRpc: ["get", "set", "destroy", "touch"],
  // Reads our public Trustpilot page from the VPS (2 Dec 2026). Takes no
  // arguments and touches no database.
  trustpilot: ["readLive"],
  // The support ticket rating from our Discord (17 Dec 2026). Totals only,
  // read from a small file beside this service, no database.
  supportRating: ["getSupportRating"]
});

// Sanity check at startup, not at first call: every allowlisted method
// must actually exist on its module, so a typo here (or a renamed export in
// a lib file) fails loudly when the service starts rather than as a
// confusing 500 on the first request that happens to use it.
for (const [moduleName, methods] of Object.entries(ALLOWLIST)) {
  for (const method of methods) {
    if (typeof MODULES[moduleName][method] !== "function") {
      throw new Error(`db-api: ALLOWLIST names ${moduleName}.${method}, but that export is not a function`);
    }
  }
}

// Arguments are positional and every allowlisted function takes at most a
// handful (steamId, page/filter object, message body...) - anything beyond
// this is malformed, not a legitimate call.
const MAX_ARGS = 8;

const IS_PRODUCTION = process.env.NODE_ENV === "production";

// Same fail-fast-in-production convention server/index.js uses for
// SESSION_SECRET/SITE_URL - an internal API with no real token check would
// accept every request from anyone who finds the URL.
const TOKEN_HINT = "node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"";
const MIN_TOKEN_LENGTH = 32;
if (IS_PRODUCTION && !process.env.INTERNAL_API_TOKEN) {
  console.error(`INTERNAL_API_TOKEN must be set in production (see .env.example). Generate one with: ${TOKEN_HINT}. Refusing to start.`);
  process.exit(1);
}
if (IS_PRODUCTION && process.env.INTERNAL_API_TOKEN.length < MIN_TOKEN_LENGTH) {
  console.error(
    `INTERNAL_API_TOKEN is only ${process.env.INTERNAL_API_TOKEN.length} characters - this is the only thing standing ` +
      `between the internet and the database. Use at least ${MIN_TOKEN_LENGTH} (generate one with: ${TOKEN_HINT}). Refusing to start.`
  );
  process.exit(1);
}
if (!process.env.INTERNAL_API_TOKEN) {
  console.warn(`INTERNAL_API_TOKEN is not set - every /rpc and /health request will be rejected. Generate one with: ${TOKEN_HINT}`);
}
// The Discord bot's and the game servers' own tokens. Optional - without one,
// only that caller's routes are refused - but a short one is refused outright
// in production for the same reason as INTERNAL_API_TOKEN.
for (const [name, who] of [
  ["BOT_API_TOKEN", "the Discord bot can't hand out Supporter/Supporter+ roles or post thank-yous"],
  ["GAME_API_TOKEN", "the game servers can't see roles or apply the daily drop limit"],
  ["HOST_API_TOKEN", "the host can't ask who pays or give the memberships won in the cups"]
]) {
  const value = process.env[name];
  if (!value) {
    console.warn(`${name} is not set - ${who}. Generate one with: ${TOKEN_HINT}`);
  } else if (IS_PRODUCTION && value.length < MIN_TOKEN_LENGTH) {
    console.error(`${name} is only ${value.length} characters - use at least ${MIN_TOKEN_LENGTH}. Refusing to start.`);
    process.exit(1);
  }
}

const app = express();
const PORT = Number(process.env.DB_API_PORT) || 3001;
// Loopback by default - the reverse proxy on this same box (Caddy on the
// Windows VPS, deploy/Caddyfile.example; Nginx on Linux,
// deploy/nginx.conf.example) is the only thing that should ever reach this
// port directly. A bare app.listen(PORT) binds every interface, which
// would expose the raw HTTP service on the VPS's public IP the moment the
// firewall isn't in place. Set DB_API_HOST=0.0.0.0 only if you genuinely
// need it reachable from another machine without a proxy in front.
const HOST = process.env.DB_API_HOST || "127.0.0.1";

app.set("trust proxy", 1);
// Express advertises itself by default; nothing legitimate needs to know
// what this service is written in.
app.disable("x-powered-by");

// JSON-only, no cookies/CSP/views - a much smaller footprint than
// server/index.js's helmet config, since there's no HTML being rendered
// here for a CSP to protect.
app.use(helmet());

app.use(express.json({ limit: "16kb" }));

// The one legitimate caller (the website deployment configured with this
// service's URL+token) makes several RPC calls per page view - session
// get/touch, whitelist + admin checks, then the page's own data - so a
// flat per-IP cap low enough to matter against an attacker would throttle
// the website itself under normal load. Instead, requests that carry the
// correct token skip the limiter entirely, and only the rest (a wrong or
// missing token - i.e. someone guessing) are counted and blocked per IP.
// 60 wrong guesses a minute makes brute-forcing a 256-bit token a
// non-starter while never touching real traffic - even from an IP the
// website shares with an attacker (shared hosting), since the skip is
// decided per request, not per IP. DB_API_RATE_LIMIT overrides the cap.
// /healthz is deliberately outside this (it's for uptime monitors, has no
// token, and reveals nothing).
const authFailureLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.DB_API_RATE_LIMIT) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: hasAnyValidToken,
  message: { error: "rate_limited" }
});

// Liveness only - no token, no DB - mirrors server/index.js's own /healthz
// exactly: reflects whether this process is up, not whether MySQL is
// reachable (that's what the bearer-gated /health below is for).
const startedAt = new Date().toISOString();
app.get("/healthz", (req, res) => {
  res.json({ ok: true, pid: process.pid, startedAt, uptimeSeconds: Math.floor(process.uptime()) });
});

// Bearer-gated deep health check - this is what a remote website's
// server/lib/dbHealth.js calls in DB_MODE=remote, so the Admin page's
// System tab keeps showing live pool reachability either way. Always runs
// the local (non-remote) dbHealth logic, since this process is always the
// one actually next to MySQL.
app.get("/health", authFailureLimiter, requireBearerToken, async (req, res, next) => {
  try {
    const health = await dbHealth.getDbHealth();
    res.json({ ...health, integrations: dbHealth.getIntegrationStatus() });
  } catch (e) {
    next(e);
  }
});

app.post("/rpc", authFailureLimiter, requireBearerToken, async (req, res, next) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const { module: moduleName, method, args } = body;

  if (typeof moduleName !== "string" || typeof method !== "string" || !Object.hasOwn(ALLOWLIST, moduleName)) {
    return res.status(400).json({ error: "not_allowed" });
  }
  if (!ALLOWLIST[moduleName].includes(method)) {
    return res.status(400).json({ error: "not_allowed" });
  }
  if (args !== undefined && (!Array.isArray(args) || args.length > MAX_ARGS)) {
    return res.status(400).json({ error: "bad_request" });
  }

  try {
    const result = await MODULES[moduleName][method](...(args || []));
    res.json({ result: result === undefined ? null : result });
  } catch (e) {
    // The message stays server-side on purpose - a mysql2 error can name
    // tables/columns and the caller (the website) can't do anything with
    // it except log it anyway. The generic body keeps the website's own
    // fail-closed paths behaving exactly as they do for a local DB error.
    console.error(`db-api: ${moduleName}.${method} failed:`, e.message);
    if (process.env.SENTRY_DSN) Sentry.captureException(e);
    if (res.headersSent) return next(e);
    res.status(500).json({ error: "internal_error" });
  }
});

// ---------------------------------------------------------------------------
// Discord bot: supporter roles and thank-yous
// ---------------------------------------------------------------------------
// Its own token (BOT_API_TOKEN) and its own short list of calls, so the bot's
// .env on a third-party host can never reach sessions, chat, admin data or
// anything else /rpc allows. Used by cogs/supporter_roles.py.
//
//   POST /bot/rpc  { "method": "<name>", "args": [...] }  ->  { "result": ... }
//     listRoleHolders()            everyone who should wear a role now
//     listPendingThanks(limit)     paid payments waiting for a thank-you,
//                                  each with the finished message text
//     markThanksPosted(reference)  the bot posted it (or skipped a repeat
//                                  monthly charge) - don't send it again
//     getRoleSummary(steamId)      one player's roles, for /cs roles check
//     saveReview(review)           a review left in the Discord feedback
//                                  channel (cogs/feedback.py), 2 Nov 2026
//     setReviewHidden(id, hidden)  staff pressed Hide or Show on a review
//     reviewsReady()               is the reviews table there (for /cs live feedback)
//     grantSocialDay(steamId, ref) a day of Supporter for a checked social
//                                  media post (cogs/social_rewards.py), 18 Nov 2026
//     revokeSocialDay(steamId, ref) staff took that day back
//     listNewAppeals(limit)        ban appeals sent from the website that have
//                                  no ticket yet (cogs/ban_appeals.py), 11 Dec 2026
//     markAppealTicket(id, channelId) the bot opened that appeal's ticket
//     decideAppeal(id, decision)   staff pressed Accept or Deny; decision is
//                                  { decision, reply, staffName }
//     appealFacts(id)              one appeal's Steam account, when it was sent and
//                                  its status, for the newer ban check (23 Dec 2026)
//     appealsReady()               is the ban_appeals table there
//     grantGift(gift)              Supporter or Supporter+ for a giveaway winner,
//                                  { ref, steamId, role, days, holdIfPaid }, 25 Dec 2026
//     revokeGift(gift)             take that one gift back, { ref, steamId }
//     giftsReady()                 can gifts be given, and for how many days at most
//     listGifts()                  every gift that has not ended
//     saveSupportRating(totals)    the support ticket rating from our Discord,
//                                  { count, sum, breakdown } (cogs/feedback.py
//                                  sends it when it changes), 17 Dec 2026
function steamArg(value) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!isValidSteamId64(id)) {
    const err = new Error("bad steam id");
    err.status = 400;
    throw err;
  }
  return id;
}

const BOT_METHODS = Object.assign(Object.create(null), {
  listRoleHolders: () => MODULES.donationsDb.listRoleHolders(),
  listPendingThanks: async (limit) => {
    const rows = await MODULES.donationsDb.listPendingThanks(limit);
    const out = [];
    for (const row of rows) {
      out.push({
        reference: row.internalReference,
        steamId: row.steamId,
        role: row.role,
        plan: row.plan,
        post: row.post,
        message: row.post ? await discordDonationNotifier.buildThanks(row) : null
      });
    }
    return out;
  },
  markThanksPosted: async (reference) => {
    if (typeof reference !== "string" || !/^CS-[A-Z0-9-]{4,36}$/.test(reference)) {
      const err = new Error("bad reference");
      err.status = 400;
      throw err;
    }
    await MODULES.donationsDb.markDiscordNotified(reference);
    return true;
  },
  getRoleSummary: (steamId) => MODULES.donationsDb.getRoleSummary(steamArg(steamId)),
  saveReview: (review) => MODULES.reviewsDb.saveReview(review),
  setReviewHidden: (id, hidden) => MODULES.reviewsDb.setReviewHidden(id, hidden === true),
  reviewsReady: () => MODULES.reviewsDb.reviewsReady(),
  // Social post reward (18 Nov 2026). The only thing these let the bot do is
  // start or end ONE 24 hour Supporter day for one player, at most one a UK
  // day (see server/lib/socialRewardDb.js).
  grantSocialDay: (steamId, ref) => socialRewardDb.grantSocialDay(steamArg(steamId), ref),
  revokeSocialDay: (steamId, ref) => socialRewardDb.revokeSocialDay(steamArg(steamId), ref),
  // Ban appeals (11 Dec 2026). The bot can only list appeals waiting for a
  // ticket, note the ticket, and record staff's answer. It can't change a
  // ban: staff still lift bans in the admin launcher.
  listNewAppeals: (limit) => MODULES.banAppealsDb.listNewAppeals(limit),
  markAppealTicket: (id, channelId) => MODULES.banAppealsDb.markAppealTicket(id, channelId),
  decideAppeal: (id, decision) => MODULES.banAppealsDb.decideAppeal(id, decision),
  appealFacts: (id) => MODULES.banAppealsDb.appealFacts(id),
  appealsReady: () => MODULES.banAppealsDb.appealsReady(),
  // Messages and tickets for players with no Discord (22 Dec 2026). The bot
  // can list what is new, note its ticket channel, copy messages, answer,
  // close, send a notice and read unread counts. Nothing else.
  listPlayerMessages: (limit) => MODULES.messagesDb.listForBot(limit),
  markPlayerTicketOpen: (id, channelId) => MODULES.messagesDb.markTicketOpen(id, channelId),
  markPlayerMessagesRelayed: (ids) => MODULES.messagesDb.markRelayed(ids),
  staffReplyToPlayer: (id, reply) => MODULES.messagesDb.staffReply(id, reply),
  closePlayerThread: (id) => MODULES.messagesDb.closeThread(id),
  staffNoticeToPlayer: (notice) => MODULES.messagesDb.staffNotice(notice),
  playerUnread: (since) => MODULES.messagesDb.unreadFor(since),
  messagesReady: () => MODULES.messagesDb.messagesReady(),
  // Memberships won in a giveaway (24 Dec 2026). The bot can only give and
  // take back gifts named "giveaway-<message id>", within the limits in
  // server/lib/giveawayGifts.js; the list is for the private messages to winners.
  grantGift: (gift) => giveawayGifts.grant(gift),
  revokeGift: (gift) => giveawayGifts.takeBack(gift),
  giftsReady: () => giveawayGifts.ready(),
  listGifts: () => giftsDb.listGifts("all"),
  // Support rating (17 Dec 2026): only the running totals, no names.
  saveSupportRating: (totals) => MODULES.supportRating.saveSupportRating(totals)
});

app.post("/bot/rpc", authFailureLimiter, requireTokenFrom("BOT_API_TOKEN"), async (req, res, next) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const { method, args } = body;
  if (typeof method !== "string" || !Object.hasOwn(BOT_METHODS, method)) {
    return res.status(400).json({ error: "not_allowed" });
  }
  if (args !== undefined && (!Array.isArray(args) || args.length > 2)) {
    return res.status(400).json({ error: "bad_request" });
  }
  try {
    const result = await BOT_METHODS[method](...(args || []));
    res.json({ result: result === undefined ? null : result });
  } catch (e) {
    if (e && e.giftError) return res.status(e.status).json({ error: e.giftError, ...e.giftFacts });
    if (e && e.status === 400) return res.status(400).json({ error: "bad_request" });
    if (e && e.code === "MIGRATION_NEEDED") {
      const file = e.migration || "sql/migrations/supporter_roles.sql";
      console.error(`db-api: /bot/rpc ${method} needs ${file} to be run on the database.`);
      return res.status(503).json({ error: "migration_needed" });
    }
    console.error(`db-api: /bot/rpc ${method} failed:`, e.message);
    if (process.env.SENTRY_DSN) Sentry.captureException(e);
    if (res.headersSent) return next(e);
    res.status(500).json({ error: "internal_error" });
  }
});

// ---------------------------------------------------------------------------
// Game servers: role drops and the daily drop limit
// ---------------------------------------------------------------------------
// Its own token (GAME_API_TOKEN). Plain "key=value" lines in and out rather
// than JSON, because the SourceMod plugin (rewards.sp) has no JSON parser -
// the same style it already uses with the launcher's inventory service.
//
//   GET  /game/player?steam=<SteamID64>
//     -> ok=1 role=<donator|supporter|player> used=<drops today> limit=<n> day=<YYYY-MM-DD>
//
//   POST /game/claim   body lines: claim= steam= result=win|loss drops= skins= server=
//     Records one player's payout from one finished match and answers how
//     many of the counted drops they may have. Retrying the same claim is
//     safe and returns the first answer.
//     -> ok=1 allowed=<n> used=<drops today> limit=<n> duplicate=<0|1> role=<...>
//
// Errors come back as ok=0 with error=<reason>, with a matching HTTP status.
function sendLines(res, status, fields) {
  const body = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  res.status(status).type("text/plain").send(body + "\n");
}

function parseLines(text) {
  const out = Object.create(null);
  for (const line of String(text || "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function gameError(res, e, where) {
  if (e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "MIGRATION_NEEDED")) {
    console.error(`db-api: ${where} needs sql/migrations/supporter_roles.sql to be run on the database.`);
    return sendLines(res, 503, { ok: 0, error: "migration_needed" });
  }
  console.error(`db-api: ${where} failed:`, e && e.message);
  if (process.env.SENTRY_DSN) Sentry.captureException(e);
  return sendLines(res, 500, { ok: 0, error: "internal_error" });
}

async function roleFor(steamId) {
  const summary = await MODULES.donationsDb.getRoleSummary(steamId);
  return summary && summary.role ? summary.role : "player";
}

app.get("/game/player", authFailureLimiter, requireTokenFrom("GAME_API_TOKEN"), async (req, res) => {
  const steamId = typeof req.query.steam === "string" ? req.query.steam.trim() : "";
  if (!isValidSteamId64(steamId)) return sendLines(res, 400, { ok: 0, error: "bad_steam_id" });
  try {
    const day = ukDate();
    const [role, used] = await Promise.all([roleFor(steamId), dropsDb.getDailyUsage(steamId, day)]);
    sendLines(res, 200, { ok: 1, role, used, limit: donationsConfig.getConfig().dailyDropLimit, day });
  } catch (e) {
    gameError(res, e, "/game/player");
  }
});

const CLAIM_KEY = /^[A-Za-z0-9:._-]{1,96}$/;

app.post(
  "/game/claim",
  authFailureLimiter,
  requireTokenFrom("GAME_API_TOKEN"),
  express.text({ type: "*/*", limit: "2kb" }),
  async (req, res) => {
    const f = parseLines(req.body);
    const steamId = f.steam || "";
    const drops = Number(f.drops);
    const skins = Number(f.skins || 0);
    if (!isValidSteamId64(steamId)) return sendLines(res, 400, { ok: 0, error: "bad_steam_id" });
    if (!CLAIM_KEY.test(f.claim || "")) return sendLines(res, 400, { ok: 0, error: "bad_claim" });
    if (f.result !== "win" && f.result !== "loss") return sendLines(res, 400, { ok: 0, error: "bad_result" });
    if (!Number.isInteger(drops) || drops < 0 || drops > 50) return sendLines(res, 400, { ok: 0, error: "bad_drops" });
    if (!Number.isInteger(skins) || skins < 0 || skins > 50) return sendLines(res, 400, { ok: 0, error: "bad_skins" });
    try {
      const role = await roleFor(steamId);
      const out = await dropsDb.claimDrops({
        claimKey: f.claim,
        steamId,
        result: f.result,
        requested: drops,
        skins,
        role,
        server: String(f.server || "").slice(0, 64),
        limit: donationsConfig.getConfig().dailyDropLimit
      });
      sendLines(res, 200, {
        ok: 1,
        allowed: out.allowed,
        used: out.used,
        limit: out.limit,
        duplicate: out.duplicate ? 1 : 0,
        role
      });
    } catch (e) {
      gameError(res, e, "/game/claim");
    }
  }
);

// ---------------------------------------------------------------------------
// The host: who pays, and the memberships won in the cups and the Major
// ---------------------------------------------------------------------------
// 24 Dec 2026. Its own token (HOST_API_TOKEN), known only to the host and this
// service. NOT the game servers' token: with that one, anybody who got into a
// game server could hand out memberships. The same key=value lines as /game.
//
//   GET  /host/paid?at=<unix seconds>&steam=<id>,<id>,...     1 to 50 players
//     -> ok=1 at=<the same> and <id>=<supporter|donator|none> for each
//   POST /host/gift          lines: ref= steam= role= days=
//   POST /host/gift/revoke   lines: ref= steam=
//     -> ok=1 ref= already=<0|1> role= state=<running|waiting|saved|ended>
//        start= until= days_left=
//   GET  /host/gifts?kind=<all|major|cup>
//     -> ok=1 count= and gift=<id> <ref> <role> <state> <days left> <start|-> <until|-> <life 0|1>
//
// Errors: ok=0 error=<reason>. Anything but an answer that names the player
// means "not known", never "does not pay".
const MAX_PAID_PLAYERS = 50;
const MAX_PAID_AGE = 14 * 24 * 60 * 60;

function hostError(res, e, where) {
  if (e && e.giftError) return sendLines(res, e.status, { ok: 0, error: e.giftError });
  if (e && e.code === "MIGRATION_NEEDED") {
    console.error(`db-api: ${where} needs ${e.migration} to be run on the database.`);
    return sendLines(res, 503, { ok: 0, error: "migration_needed" });
  }
  console.error(`db-api: ${where} failed:`, e && e.message);
  if (process.env.SENTRY_DSN) Sentry.captureException(e);
  return sendLines(res, 500, { ok: 0, error: "internal_error" });
}

const requireHost = [authFailureLimiter, requireTokenFrom("HOST_API_TOKEN")];
const readLines = express.text({ type: "*/*", limit: "2kb" });

app.get("/host/paid", requireHost, async (req, res) => {
  const at = typeof req.query.at === "string" && /^\d{9,11}$/.test(req.query.at) ? Number(req.query.at) : 0;
  const now = Math.floor(Date.now() / 1000);
  // A minute of slack, in case two clocks differ.
  if (!at || at > now + 60 || at < now - MAX_PAID_AGE) return sendLines(res, 400, { ok: 0, error: "bad_time" });
  const ids = [...new Set((typeof req.query.steam === "string" ? req.query.steam : "").split(","))];
  if (ids.length > MAX_PAID_PLAYERS) return sendLines(res, 400, { ok: 0, error: "too_many" });
  if (!ids.every(isValidSteamId64)) return sendLines(res, 400, { ok: 0, error: "bad_steam_id" });
  try {
    sendLines(res, 200, { ok: 1, at: req.query.at, ...(await giftsDb.paidLevels(ids, at)) });
  } catch (e) {
    hostError(res, e, "/host/paid");
  }
});

function giftLines(g) {
  return {
    ok: 1, ref: g.ref, already: g.already ? 1 : 0, role: g.role, state: g.state,
    start: g.start, until: g.until, days_left: g.daysLeft
  };
}

app.post("/host/gift", requireHost, readLines, async (req, res) => {
  const f = parseLines(req.body);
  try {
    const days = /^\d{1,3}$/.test(f.days || "") ? Number(f.days) : 0;
    const gift = await giftsDb.grantGift("host", { ref: f.ref, steamId: f.steam, role: f.role, days });
    if (!gift.already) console.log(`gifts: the host gave ${gift.role} to ${gift.steamId} (${gift.ref}, ${gift.state}).`);
    sendLines(res, 200, giftLines(gift));
  } catch (e) {
    hostError(res, e, "/host/gift");
  }
});

app.post("/host/gift/revoke", requireHost, readLines, async (req, res) => {
  const f = parseLines(req.body);
  try {
    const gift = await giftsDb.revokeGift("host", { ref: f.ref, steamId: f.steam });
    if (!gift.already) console.log(`gifts: the host took back ${gift.role} from ${gift.steamId} (${gift.ref}).`);
    sendLines(res, 200, giftLines(gift));
  } catch (e) {
    hostError(res, e, "/host/gift/revoke");
  }
});

app.get("/host/gifts", requireHost, async (req, res) => {
  try {
    const gifts = await giftsDb.listGifts(req.query.kind === undefined ? "all" : String(req.query.kind));
    const lines = gifts.map((g) =>
      `gift=${g.steamId} ${g.ref} ${g.role} ${g.state} ${g.daysLeft} ${g.start || "-"} ${g.until || "-"} ${g.life ? 1 : 0}\n`);
    res.type("text/plain").send(`ok=1\ncount=${gifts.length}\n${lines.join("")}`);
  } catch (e) {
    hostError(res, e, "/host/gifts");
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "not_found" });
});

// Reports anything that reaches here to Sentry (when configured) and then
// passes it on unchanged to the handler below - same pairing server/index.js
// uses, so the response a caller actually gets is identical either way.
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  // body-parser's own errors - a caller sending malformed JSON or a body
  // over the 16kb cap is a bad request, not a fault in this service.
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "bad_request" });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "payload_too_large" });
  }
  console.error("db-api: unhandled error:", err);
  res.status(500).json({ error: "internal_error" });
});

// Only bind a port when this file is run directly - matches
// server/index.js's own guard, so a test can import `app` the same way
// test/dbApiServer.test.js does, on its own ephemeral port.
if (require.main === module) {
  const server = app.listen(PORT, HOST, () => {
    console.log(`CS:GO Project internal DB API listening on ${HOST}:${PORT} (${IS_PRODUCTION ? "production" : "development"})`);
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use - is another instance of this service already running?`);
    } else {
      console.error("Failed to start db-api service:", err);
    }
    if (process.env.SENTRY_DSN) {
      Sentry.captureException(err);
      Sentry.close(2000).finally(() => process.exit(1));
    } else {
      process.exit(1);
    }
  });

  // PM2 sends SIGINT on `pm2 restart`/`pm2 stop` and waits (kill_timeout,
  // 1600ms by default) before SIGKILL. Stop accepting new connections and
  // let in-flight RPC calls finish so a redeploy doesn't cut off a
  // half-written session or chat message mid-query.
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`db-api: received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

module.exports = app;
