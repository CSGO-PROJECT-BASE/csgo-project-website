// Keeps sign-ins in the database, here or through the VPS.

"use strict";

const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);
const sessionDb = require("./sessionDb");
const { callRpc } = require("./dbApiClient");

// See deploy/DB-API-DEPLOY.md - shared-hosting deployments with no direct
// MySQL access set DB_MODE=remote and go through the VPS's internal DB API
// instead. Computed once at load time, same pattern server/index.js uses
// for IS_PRODUCTION.
const REMOTE_MODE = process.env.DB_MODE === "remote";

// Talks to server/lib/sessionRpc.js on the VPS (via server/db-api/index.js's
// /rpc dispatcher) instead of a local MySQLStore - this is the most
// latency-sensitive path in the app (hit on every authenticated request),
// so it's kept as thin as possible: no logic of its own beyond the RPC call,
// all the resilience behavior (fail-closed on error, throttled logging,
// startup probe) comes from wrapStoreFailClosed/runStartupCheck below,
// exactly like the local MySQLStore gets - those operate generically on any
// object with get/set/destroy/touch, remote or local.
//
// touch() only moves a sign-in's end date in the database. It used to be a
// second question to the VPS on every request, so now it is asked at most once
// an hour per sign-in (19 Dec 2026). Nobody is signed out early by that: the
// player's own cookie ends 14 days after it was given and is not moved by
// touch, and the date saved with it is the same day or later. get() is still
// asked every time, so a sign-out works at once on every copy of the site.
const TOUCH_EVERY_MS = 60 * 60 * 1000;
const MAX_REMEMBERED_SIGN_INS = 10000;

class RemoteApiSessionStore extends session.Store {
  constructor() {
    super();
    this.savedAt = new Map(); // sid -> when its end date was last saved
  }

  remember(sid, when) {
    if (this.savedAt.size >= MAX_REMEMBERED_SIGN_INS) this.savedAt.clear();
    this.savedAt.set(sid, when);
  }

  get(sid, callback) {
    callRpc("sessionRpc", "get", [sid])
      .then((result) => callback(null, result || null))
      .catch((err) => callback(err));
  }

  set(sid, sessionData, callback) {
    const when = Date.now();
    this.savedAt.delete(sid);
    callRpc("sessionRpc", "set", [sid, sessionData])
      .then(() => {
        this.remember(sid, when);
        if (callback) callback();
      })
      .catch((err) => callback && callback(err));
  }

  destroy(sid, callback) {
    this.savedAt.delete(sid);
    callRpc("sessionRpc", "destroy", [sid])
      .then(() => callback && callback())
      .catch((err) => callback && callback(err));
  }

  touch(sid, sessionData, callback) {
    const when = Date.now();
    if (when - (this.savedAt.get(sid) || 0) < TOUCH_EVERY_MS) {
      if (callback) callback();
      return;
    }
    callRpc("sessionRpc", "touch", [sid, sessionData])
      .then(() => {
        this.remember(sid, when);
        if (callback) callback();
      })
      .catch((err) => callback && callback(err));
  }
}

const LOG_THROTTLE_MS = 60 * 1000;

// The default express-session MemoryStore leaks memory and doesn't survive a
// restart or work across multiple processes - fine for local dev (and still
// used as the fallback below), but not for a real deployment. Uses its own
// dedicated pool/credential (server/lib/sessionDb.js, SESSION_DB_* in
// .env), not WRITE_DB_* - see sessionDb.js's header for why.
//
// Requires an explicit SESSION_STORE=mysql opt-in (on top of SESSION_DB_*
// being configured) rather than activating automatically, so a
// half-configured environment fails closed to the in-memory store (loud
// startup warning, see below) instead of silently breaking login.
function createSessionStore() {
  if (process.env.SESSION_STORE !== "mysql") {
    return undefined; // express-session's default MemoryStore
  }

  if (REMOTE_MODE) {
    if (!process.env.DB_API_URL || !process.env.DB_API_TOKEN) {
      console.warn(
        "SESSION_STORE=mysql and DB_MODE=remote but DB_API_URL/DB_API_TOKEN aren't both set - " +
          "falling back to the in-memory session store. See .env.example."
      );
      return undefined;
    }
    const remoteStore = new RemoteApiSessionStore();
    runStartupCheck(remoteStore);
    return wrapStoreFailClosed(remoteStore);
  }

  if (!sessionDb.isConfigured()) {
    console.warn(
      "SESSION_STORE=mysql but SESSION_DB_* is not configured - falling back to the in-memory session store. " +
        "See .env.example."
    );
    return undefined;
  }

  const store = new MySQLStore(
    {
      createDatabaseTable: false,
      expiration: 14 * 24 * 60 * 60 * 1000, // matches the cookie maxAge in server/index.js
      schema: {
        tableName: "website_sessions",
        columnNames: { session_id: "session_id", expires: "expires", data: "data" }
      }
    },
    sessionDb.getPool()
  );

  store.on("error", (err) => {
    console.error("Session store error:", err.message);
  });

  runStartupCheck(store);

  return wrapStoreFailClosed(store);
}

// A broken store degrading silently (see wrapStoreFailClosed below) is
// exactly how this got missed the first time: the site stayed up, but every
// login attempt failed with a generic "Steam sign-in failed or was
// cancelled" and nothing pointed at the real cause. This runs one real
// probe query right after startup and prints something impossible to miss
// in the logs if it fails, instead of only ever logging via the (throttled,
// easy-to-miss-in-a-busy-log) per-request path.
function runStartupCheck(store) {
  const fixHint = REMOTE_MODE
    ? "# Fix: confirm DB_API_URL/DB_API_TOKEN in .env are correct and the\n" +
      "# VPS's internal DB API (server/db-api/index.js) is reachable and has\n" +
      "# SESSION_STORE=mysql set on ITS OWN .env (see deploy/DB-API-DEPLOY.md),\n" +
      "# then restart this server.\n"
    : "# Fix: confirm SESSION_DB_* in .env points at an account with\n" +
      "# SELECT/INSERT/UPDATE/DELETE on csgo_project.website_sessions\n" +
      "# (see sql/migrations/website_extensions.sql), then restart this server.\n";
  store.get("__startup_probe__", (err) => {
    if (!err) return;
    console.error(
      "\n" +
        "############################################################\n" +
        "# SESSION STORE IS NOT USABLE - LOGIN WILL NOT WORK\n" +
        "#\n" +
        `# ${err.message}\n` +
        "#\n" +
        "# The site will stay up (marketing pages etc. work fine), but\n" +
        "# every Steam login will fail, because the session holding the\n" +
        "# login's CSRF nonce can't be saved or read back.\n" +
        "#\n" +
        fixHint +
        "############################################################\n"
    );
  });
}

// A session-store failure (DB blip, the website_sessions grant from
// sql/migrations/website_extensions.sql not applied yet, etc.) must not take the whole
// site down - without this wrapper, express-session propagates a store
// error as a request-failing error, so every single page would 500 until
// the DB issue is fixed. Same fail-closed-but-never-crash philosophy
// server/lib/whitelistDb.js already uses: on error, a request just looks
// logged-out (or a login/write silently doesn't persist) instead of
// breaking. This is intentionally more forgiving than whitelistDb.js's
// "serve stale data" grace period, since there's no stale session data to
// fall back to here - only "logged out" and "logged in" exist. Errors are
// throttled per-kind (not silenced - see runStartupCheck above for the
// loud one-time version) so a sustained outage logs a line a minute
// instead of a line per request.
function wrapStoreFailClosed(store) {
  const lastLoggedAt = { get: 0, set: 0, destroy: 0, touch: 0 };
  function logThrottled(kind, message) {
    const now = Date.now();
    if (now - lastLoggedAt[kind] < LOG_THROTTLE_MS) return;
    lastLoggedAt[kind] = now;
    console.error(message);
  }

  // One retry on a failed read too. A single blip here used to make a
  // signed-in player look signed out, and during a Steam login it lost the
  // login check, so the login failed and had to be done again.
  const originalGet = store.get.bind(store);
  store.get = (sid, callback) => {
    originalGet(sid, (err, session) => {
      if (!err) {
        callback(null, session);
        return;
      }
      setTimeout(() => {
        originalGet(sid, (err2, session2) => {
          if (err2) {
            logThrottled("get", "Session store get() failed twice, treating requests as logged-out: " + err2.message);
            return callback(null, null);
          }
          callback(null, session2);
        });
      }, 150);
    });
  };

  // One retry (after a short delay) before giving up on a write - covers a
  // single transient blip to the store, which for DB_MODE=remote is an HTTP
  // round trip to the VPS on every request and the most likely thing to
  // occasionally hiccup. This matters more for set() than get()/destroy():
  // the Steam login flow (server/routes/auth.js) writes a random
  // steamAuthState into the session, sends the browser off to Steam, then
  // compares that value against what it reads back on the way home
  // (server/lib/steamOpenId.js's exact-match check) - a single lost write
  // here silently fails that comparison and forces the whole login to be
  // retried from scratch, which read as an intermittent "have to log in
  // twice" bug with no visible cause before this retry was added.
  const originalSet = store.set.bind(store);
  store.set = (sid, session, callback) => {
    originalSet(sid, session, (err) => {
      if (!err) {
        if (callback) callback();
        return;
      }
      setTimeout(() => {
        originalSet(sid, session, (err2) => {
          if (err2) logThrottled("set", "Session store set() failed twice in a row - sessions are not persisting: " + err2.message);
          if (callback) callback();
        });
      }, 200);
    });
  };

  const originalDestroy = store.destroy.bind(store);
  store.destroy = (sid, callback) => {
    originalDestroy(sid, (err) => {
      if (err) logThrottled("destroy", "Session store destroy() failed: " + err.message);
      if (callback) callback();
    });
  };

  if (typeof store.touch === "function") {
    const originalTouch = store.touch.bind(store);
    store.touch = (sid, session, callback) => {
      originalTouch(sid, session, (err) => {
        if (err) logThrottled("touch", "Session store touch() failed: " + err.message);
        if (callback) callback();
      });
    };
  }

  return store;
}

module.exports = { createSessionStore };
