"use strict";

// Banned players are kept out of the website (10 Nov 2026).
//
// Any active ban (not lifted, not run out), whatever its reason or scope,
// stops a website sign-in and ends a session that is already signed in the
// next time it is used, once the short whitelist cache runs out. The ban is
// read in the same check as the rest of the whitelist, so it adds no extra
// database trip. The database is replaced with a stand-in that answers each
// query by its text; the real SQL was also run against MariaDB by hand.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const ejs = require("ejs");

process.env.NODE_ENV = "test";
process.env.WHITELIST_DB_HOST = "stand-in";
process.env.WHITELIST_DB_USER = "stand-in";
process.env.WHITELIST_DB_NAME = "stand-in";
process.env.WHITELIST_CACHE_TTL_MS = "40";
delete process.env.DB_MODE;

const LAUNCHER = "76561198000000301";
const BANNED = "76561198000000302";
const ADMIN_BANNED = "76561198000000303";
const NOBODY = "76561198000000399";

let bans; // Set of banned Steam IDs
let banTableError; // error code to throw for player_bans, or null
let connectionDown;
let queries;

function reset() {
  bans = new Set([BANNED, ADMIN_BANNED]);
  banTableError = null;
  connectionDown = false;
  queries = 0;
}
reset();

const fakePool = {
  query: async (sql, args) => {
    queries += 1;
    if (connectionDown) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const id = String(args[0]);
    if (sql.includes("FROM player_bans")) {
      if (banTableError) throw Object.assign(new Error(banTableError), { code: banTableError });
      assert.match(sql, /lifted_at = 0/);
      assert.match(sql, /expires_at = 0 OR expires_at > \?/);
      return [bans.has(id) ? [{ 1: 1 }] : []];
    }
    if (sql.includes("FROM admin_whitelist")) return [id === ADMIN_BANNED ? [{ 1: 1 }] : []];
    if (sql.includes("FROM invite_redemptions")) return [[]];
    if (sql.includes("FROM website_players")) return [[LAUNCHER, BANNED].includes(id) ? [{ 1: 1 }] : []];
    throw new Error("unexpected query: " + sql);
  }
};

const dbFile = require.resolve("../server/lib/db");
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { getPool: () => fakePool, isConfigured: () => true } };

const whitelistDb = require("../server/lib/whitelistDb");
const { requireWhitelist, requireWhitelistApi } = require("../server/lib/authMiddleware");

test.beforeEach(() => {
  reset();
  whitelistDb.clearCache();
});

test("an active ban turns the account away; everyone else is unchanged", async () => {
  assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "allowed");
  assert.equal(await whitelistDb.getAccessStatus(BANNED), "banned");
  assert.equal(await whitelistDb.getAccessStatus(NOBODY), "no_access");
  assert.equal(await whitelistDb.isWhitelisted(LAUNCHER), true);
  assert.equal(await whitelistDb.isWhitelisted(BANNED), false);
});

test("a ban wins over being an admin", async () => {
  assert.equal(await whitelistDb.getAccessStatus(ADMIN_BANNED), "banned");
});

test("the ban is read in the same cached check: no extra database trip on the next requests", async () => {
  await whitelistDb.getAccessStatus(LAUNCHER);
  const afterFirst = queries;
  await whitelistDb.getAccessStatus(LAUNCHER);
  await whitelistDb.getAccessStatus(LAUNCHER);
  assert.equal(queries, afterFirst);
});

test("a player banned while signed in is turned away once the short cache runs out", async () => {
  assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "allowed");
  bans.add(LAUNCHER);
  assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "allowed", "still the cached answer");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "banned");
});

test("if the ban table cannot be read (missing grant), nobody is locked out", async () => {
  banTableError = "ER_TABLEACCESS_DENIED_ERROR";
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "allowed");
  } finally {
    console.error = realError;
  }
  assert.ok(errors.some((m) => m.includes("player_bans")), "a loud warning is logged");
});

test("a database outage still fails closed, as before", async () => {
  connectionDown = true;
  const realWarn = console.warn;
  const realError = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    assert.equal(await whitelistDb.getAccessStatus(LAUNCHER), "no_access");
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }
});

function fakeRes() {
  const res = { statusCode: 200, body: null, redirectedTo: null };
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  res.redirect = (to) => {
    res.redirectedTo = to;
  };
  return res;
}

function fakeSession(steamId) {
  const s = { steamId, destroyed: false };
  s.destroy = (cb) => {
    s.destroyed = true;
    cb();
  };
  return s;
}

test("pages: a banned player's session is ended and they see the banned message", async () => {
  const req = { session: fakeSession(BANNED) };
  const res = fakeRes();
  let nextCalled = false;
  await requireWhitelist(req, res, () => (nextCalled = true));
  assert.equal(nextCalled, false);
  assert.equal(req.session.destroyed, true);
  assert.equal(res.redirectedTo, "/access-denied.html?reason=banned");
});

test("pages: someone without access still gets the usual page, and allowed players go through", async () => {
  const res = fakeRes();
  await requireWhitelist({ session: fakeSession(NOBODY) }, res, () => {});
  assert.equal(res.redirectedTo, "/access-denied.html");
  let nextCalled = false;
  await requireWhitelist({ session: fakeSession(LAUNCHER) }, fakeRes(), () => (nextCalled = true));
  assert.equal(nextCalled, true);
});

test("data requests: a banned player gets 403 'banned' and the session is ended", async () => {
  const req = { session: fakeSession(BANNED) };
  const res = fakeRes();
  await requireWhitelistApi(req, res, () => assert.fail("must not go through"));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "banned");
  assert.equal(req.session.destroyed, true);
});

test("data requests: the phone gateway's stand-in session (no destroy) is refused without crashing", async () => {
  const res = fakeRes();
  await requireWhitelistApi({ session: { steamId: BANNED } }, res, () => assert.fail("must not go through"));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "banned");
});

test("data requests: no access is still 'not_whitelisted' and keeps the session", async () => {
  const req = { session: fakeSession(NOBODY) };
  const res = fakeRes();
  await requireWhitelistApi(req, res, () => {});
  assert.equal(res.body.error, "not_whitelisted");
  assert.equal(req.session.destroyed, false);
});

test("the access denied page says plainly when the account is banned", async () => {
  const file = path.join(__dirname, "..", "views", "access-denied.ejs");
  const banned = await ejs.renderFile(file, { banned: true, noindex: true, assetVersion: "t", cspNonce: "n" });
  assert.match(banned, /This Steam Account Is Banned/);
  assert.doesNotMatch(banned, /Doesn't Have Access Yet/);
  const normal = await ejs.renderFile(file, { noindex: true, assetVersion: "t", cspNonce: "n" });
  assert.match(normal, /Doesn't Have Access Yet/);
  assert.doesNotMatch(normal, /Is Banned/);
});

// cPanel asks the VPS. A VPS that has not been updated yet does not know
// getAccessStatus: the site must fall back to the old yes/no call rather than
// turning every player away.
test("remote mode: an older VPS without getAccessStatus falls back to the old check", async () => {
  const wlPath = require.resolve("../server/lib/whitelistDb");
  const clientPath = require.resolve("../server/lib/dbApiClient");
  const savedWl = require.cache[wlPath];
  const savedClient = require.cache[clientPath];
  const asked = [];
  let vpsIsNew = false;
  require.cache[clientPath] = {
    id: clientPath,
    filename: clientPath,
    loaded: true,
    exports: {
      callRpc: async (mod, method, args) => {
        asked.push(method);
        if (method === "getAccessStatus") {
          if (!vpsIsNew) throw new Error(`DB API call ${mod}.${method} failed: not_allowed`);
          return args[0] === BANNED ? "banned" : "allowed";
        }
        if (method === "isWhitelisted") return args[0] !== BANNED;
        throw new Error("unexpected");
      },
      makeRemoteProxy: (n, e) => e
    }
  };
  delete require.cache[wlPath];
  process.env.DB_MODE = "remote";
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const remote = require("../server/lib/whitelistDb");
    assert.equal(await remote.getAccessStatus(LAUNCHER), "allowed");
    assert.equal(await remote.getAccessStatus(BANNED), "no_access", "old VPS cannot say 'banned', but still says no");
    assert.deepEqual(asked, ["getAccessStatus", "isWhitelisted", "isWhitelisted"], "the new call is not retried on every request");

    remote.clearCache();
    vpsIsNew = true;
    asked.length = 0;
    assert.equal(await remote.getAccessStatus(BANNED), "banned");
    assert.deepEqual(asked, ["getAccessStatus"]);
  } finally {
    console.warn = realWarn;
    delete process.env.DB_MODE;
    require.cache[wlPath] = savedWl;
    if (savedClient) require.cache[clientPath] = savedClient;
    else delete require.cache[clientPath];
  }
});
