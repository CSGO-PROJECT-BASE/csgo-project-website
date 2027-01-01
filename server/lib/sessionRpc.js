"use strict";

// VPS-side only - exposes this process's real (local-mode) session store
// over the internal DB API's RPC surface (server/db-api/index.js), so a
// shared-hosting deployment's RemoteApiSessionStore
// (server/lib/sessionStore.js, DB_MODE=remote) can read/write sessions
// without direct MySQL access. Never required by the website itself when
// running in remote mode - only server/db-api/index.js requires this.

const { createSessionStore } = require("./sessionStore");

// Built once, lazily - the same singleton pattern every *Db.js pool file
// already uses. createSessionStore() itself talks to sessionDb.js's own
// lazy pool, so nothing here forces a connection before the first real
// session operation.
let store = null;

function getStore() {
  if (!store) {
    store = createSessionStore();
    if (!store) {
      // SESSION_STORE isn't "mysql" (or SESSION_DB_* isn't configured) on
      // this process - see createSessionStore()'s own warning for why. This
      // service exists specifically to give a remote deployment persistent
      // sessions, so running without SESSION_STORE=mysql here defeats the
      // point - see deploy/DB-API-DEPLOY.md, where it's documented as
      // required. Falls back to a plain non-persistent store rather than
      // crashing, so a misconfigured service still runs (sessions just
      // don't survive a restart, exactly like local dev without
      // SESSION_STORE=mysql).
      console.warn(
        "sessionRpc: no persistent session store configured on this process (set SESSION_STORE=mysql " +
          "and SESSION_DB_* - see .env.example) - falling back to a non-persistent in-memory store."
      );
      store = createFallbackStore();
    }
  }
  return store;
}

// Keeps sign-ins in memory when there is no database, for trying things out.
function createFallbackStore() {
  const sessions = new Map();
  return {
    get(sid, cb) {
      cb(null, sessions.get(sid) || null);
    },
    set(sid, sessionData, cb) {
      sessions.set(sid, sessionData);
      cb();
    },
    destroy(sid, cb) {
      sessions.delete(sid);
      cb();
    },
    touch(sid, sessionData, cb) {
      if (sessions.has(sid)) sessions.set(sid, sessionData);
      cb();
    }
  };
}

// Promisifies whichever store is active (the real MySQL-backed one, or the
// in-memory fallback above) into the async/await shape every other lib file
// in this directory already uses, so server/db-api/index.js's dispatcher
// can await these exactly like any other module's exports.
function promisify(method) {
  return (...args) =>
    new Promise((resolve, reject) => {
      getStore()[method](...args, (err, result) => {
        if (err) reject(err);
        else resolve(result === undefined ? null : result);
      });
    });
}

module.exports = {
  get: promisify("get"),
  set: promisify("set"),
  destroy: promisify("destroy"),
  touch: promisify("touch")
};
