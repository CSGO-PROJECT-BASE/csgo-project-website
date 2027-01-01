"use strict";

// The Steam login must survive a slow session store (the live site keeps
// sessions on the VPS, one internet hop away) and a player who starts on a
// different address than SITE_URL. Before 28 Sep 2026 both made the first
// login fail and the second one work.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");
const session = require("express-session");

process.env.SITE_URL = "http://placeholder.test";

// Fake Steam check and whitelist, injected before the router is loaded.
// accessAnswer is what the whitelist says about the account ("allowed",
// "banned" or "no_access").
let accessAnswer = "allowed";
function inject(rel, exportsObj) {
  const file = require.resolve(path.join("..", "server", "lib", rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
}
const realOpenId = require("../server/lib/steamOpenId");
inject("steamOpenId", {
  generateState: realOpenId.generateState,
  buildAuthUrl: realOpenId.buildAuthUrl,
  verifyAssertion: async (query, expected) =>
    query.state && query.state === expected ? "76561198000000001" : null
});
inject("whitelistDb", {
  isWhitelisted: async () => true,
  getAccessStatus: async () => accessAnswer,
  STATUS_ALLOWED: "allowed",
  STATUS_BANNED: "banned",
  STATUS_NO_ACCESS: "no_access"
});
const authRouter = require("../server/routes/auth");

// A store whose writes take 300 ms to land, like a round trip to the VPS.
class SlowStore extends session.Store {
  constructor() {
    super();
    this.data = new Map();
  }
  get(sid, cb) {
    const s = this.data.get(sid);
    setImmediate(() => cb(null, s ? JSON.parse(s) : null));
  }
  set(sid, sess, cb) {
    setTimeout(() => {
      this.data.set(sid, JSON.stringify(sess));
      cb && cb();
    }, 300);
  }
  destroy(sid, cb) {
    this.data.delete(sid);
    setImmediate(() => cb && cb());
  }
}

function startApp() {
  const app = express();
  app.use(session({ name: "cs_sid", secret: "test", store: new SlowStore(), resave: false, saveUninitialized: false }));
  app.use("/auth", authRouter);
  app.get("/api/me", (req, res) => res.json({ steamId: req.session.steamId || null }));
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : null;
}

test("login works first time with a slow session store", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    // Start: must not answer until the login check is saved.
    const start = await fetch(base + "/auth/steam", { redirect: "manual" });
    assert.equal(start.status, 302);
    const cookie = cookieFrom(start);
    assert.ok(cookie, "session cookie set");
    const steamUrl = new URL(start.headers.get("location"));
    const returnTo = new URL(steamUrl.searchParams.get("openid.return_to"));
    const state = returnTo.searchParams.get("state");

    // Steam sends the player straight back.
    const cb = await fetch(`${base}/auth/steam/callback?state=${state}&openid.mode=id_res`, {
      redirect: "manual",
      headers: { Cookie: cookie }
    });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get("location"), "/pages/app.html");
    const newCookie = cookieFrom(cb);
    assert.ok(newCookie);

    // The next page asks straight away whether the player is signed in.
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: newCookie } })).json();
    assert.equal(me.steamId, "76561198000000001");
  } finally {
    server.close();
  }
});

test("a login started on another address moves to SITE_URL first, once", async () => {
  const server = await startApp();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  // SITE_URL names the server differently from the address the player used.
  const site = `http://localhost:${port}`;
  process.env.SITE_URL = site;
  try {
    const r = await fetch(base + "/auth/steam?redirect=%2Fpages%2Fshop.html", { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), site + "/auth/steam?redirect=%2Fpages%2Fshop.html&canon=1");

    // With canon=1 it never bounces again, even if the address still differs.
    const r2 = await fetch(base + "/auth/steam?canon=1", { redirect: "manual" });
    assert.equal(r2.status, 302);
    assert.ok(r2.headers.get("location").startsWith("https://steamcommunity.com/openid/login?"));
  } finally {
    server.close();
  }
});

// 10 Nov 2026: a banned account is not signed in and is told it is banned.
test("a banned account is not signed in and is sent to the banned message", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  accessAnswer = "banned";
  try {
    const start = await fetch(base + "/auth/steam", { redirect: "manual" });
    const cookie = cookieFrom(start);
    const state = new URL(new URL(start.headers.get("location")).searchParams.get("openid.return_to")).searchParams.get("state");
    const cb = await fetch(`${base}/auth/steam/callback?state=${state}&openid.mode=id_res`, { redirect: "manual", headers: { Cookie: cookie } });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get("location"), "/access-denied.html?reason=banned");
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.equal(me.steamId, null);

    accessAnswer = "no_access";
    const start2 = await fetch(base + "/auth/steam", { redirect: "manual" });
    const cookie2 = cookieFrom(start2);
    const state2 = new URL(new URL(start2.headers.get("location")).searchParams.get("openid.return_to")).searchParams.get("state");
    const cb2 = await fetch(`${base}/auth/steam/callback?state=${state2}&openid.mode=id_res`, { redirect: "manual", headers: { Cookie: cookie2 } });
    assert.equal(cb2.headers.get("location"), "/access-denied.html");
  } finally {
    accessAnswer = "allowed";
    server.close();
  }
});
