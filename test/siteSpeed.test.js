"use strict";

// The 19 Dec 2026 speed-ups, and the sign-in rules they must not change:
//   - css, scripts, pictures and fonts are sent before the sign-in is looked up
//   - a sign-in's end date is saved at most once an hour, not on every request
// The real site runs here in its live set-up (production, database over the
// network) against a pretend VPS in this file. Two copies of it run at once,
// as cPanel does.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");

const SECRET = "test-only-secret-test-only-secret";
const PLAYER = "76561198000000001";
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

Object.assign(process.env, {
  NODE_ENV: "production",
  SITE_URL: "https://localhost",
  SESSION_SECRET: SECRET,
  SESSION_STORE: "mysql",
  DB_MODE: "remote",
  DB_API_URL: "http://127.0.0.1:1", // set for real in test.before
  DB_API_TOKEN: "x".repeat(40),
  PATREON_SYNC: "off",
  SENTRY_DSN: "",
  STEAM_API_KEY: ""
});

// ---- the pretend VPS ---------------------------------------------------------

const rows = new Map(); // sid -> { data, expires }, as in website_sessions
let status = "allowed";
let touchFails = false;
let asked = [];
const count = (name) => asked.filter((a) => a === name).length;
const endOf = (data) => new Date(data.cookie.expires).getTime();
const answers = {
  "sessionRpc.get": (sid) => {
    const row = rows.get(sid);
    return row && row.expires > Date.now() ? row.data : null;
  },
  "sessionRpc.set": (sid, data) => void rows.set(sid, { data, expires: endOf(data) }),
  // As express-mysql-session does it: only the date, and never a new row.
  "sessionRpc.touch": (sid, data) => {
    if (touchFails) throw new Error("made up fault");
    if (rows.has(sid)) rows.get(sid).expires = endOf(data);
  },
  "sessionRpc.destroy": (sid) => void rows.delete(sid),
  "whitelistDb.getAccessStatus": () => status,
  "adminDb.isAdmin": () => false
};
const vps = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { module: name, method, args } = JSON.parse(body);
  asked.push(`${name}.${method}`);
  res.setHeader("content-type", "application/json");
  try {
    const answer = answers[`${name}.${method}`];
    res.end(JSON.stringify({ result: answer ? (answer(...args) ?? null) : null }));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: e.message }));
  }
});

// ---- two copies of the site --------------------------------------------------

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const servers = [];
const ports = [];
const whitelists = [];

function freshSite() {
  const ours = path.join(__dirname, "..", "server") + path.sep;
  for (const key of Object.keys(require.cache)) if (key.startsWith(ours)) delete require.cache[key];
  const app = require("../server/index.js");
  whitelists.push(require("../server/lib/whitelistDb"));
  return app;
}

const quiet = { warn: console.warn, error: console.error };
test.before(async () => {
  console.warn = console.error = () => {};
  process.env.DB_API_URL = `http://127.0.0.1:${await listen(vps)}`;
  for (let i = 0; i < 2; i++) {
    const server = http.createServer(freshSite());
    servers.push(server);
    ports.push(await listen(server));
  }
  // Each copy asks once by itself when it starts.
  while (count("sessionRpc.get") < 2) await new Promise((resolve) => setTimeout(resolve, 10));
});
test.after(() => {
  Object.assign(console, quiet);
  for (const server of [...servers, vps]) {
    server.close();
    server.closeAllConnections();
  }
});
test.beforeEach(() => {
  rows.clear();
  status = "allowed";
  touchFails = false;
  whitelists.forEach((w) => w.clearCache());
  asked = [];
});

let nextSid = 0;
/** A player who signed in just now: the row as saved, and their browser's cookie. */
function signIn() {
  const sid = `sid${++nextSid}`;
  const expires = new Date(Date.now() + 14 * DAY).toISOString();
  const cookie = { originalMaxAge: 14 * DAY, expires, httpOnly: true, secure: true, sameSite: "lax", path: "/" };
  rows.set(sid, { data: { cookie, steamId: PLAYER }, expires: endOf({ cookie }) });
  const mark = crypto.createHmac("sha256", SECRET).update(sid).digest("base64").replace(/=+$/, "");
  return { sid, header: `cs_sid=${encodeURIComponent(`s:${sid}.${mark}`)}` };
}
function open(url, { cookie, copy = 0, method = "GET" } = {}) {
  const headers = { "x-forwarded-proto": "https", ...(cookie ? { cookie } : {}) };
  return fetch(`http://127.0.0.1:${ports[copy]}${url}`, { headers, method, redirect: "manual" });
}
async function isSignedIn(who, copy) {
  const res = await open("/pages/friends.html", { cookie: who.header, copy });
  await res.arrayBuffer(); // the end date is saved just before the last of the page is sent
  return res.status === 200;
}

// ---- files first -------------------------------------------------------------

const FILES = ["/css/tokens.css", "/js/util.js", "/assets/logo.png", "/assets/fonts/FrauncesSoft-Variable.woff2"];

test("css, scripts, pictures and fonts never ask about the sign-in", async () => {
  const who = signIn();
  for (const cookie of [undefined, who.header]) {
    for (const url of FILES) {
      const res = await open(url, { cookie });
      await res.arrayBuffer();
      assert.equal(res.status, 200, url);
      assert.equal(res.headers.get("set-cookie"), null, url);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${url} keeps its safety headers`);
      assert.ok(res.headers.get("content-security-policy"), url);
    }
  }
  assert.deepEqual(asked, []);
});

test("how long browsers keep each kind of file", async () => {
  const kept = async (url) => (await open(url)).headers.get("cache-control");
  assert.match(await kept("/css/tokens.css"), /max-age=2592000/);
  assert.match(await kept("/assets/fonts/FrauncesSoft-Variable.woff2"), /max-age=2592000/);
  assert.equal(await kept("/assets/logo.png"), "public, max-age=3600", "a changed picture shows within the hour");
  assert.equal(await kept("/assets/fonts/OFL-Fraunces.txt"), "public, max-age=0", "anything else is asked about every time");
  const res = await open("/assets/og-image.jpg");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin", "the phone app may still show it");
  assert.equal((await open("/assets/logo.png")).headers.get("cross-origin-resource-policy"), "same-origin");
});

/** Sends the address exactly as written; fetch() would tidy the dots away. */
function rawStatus(address) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(ports[0], "127.0.0.1", () => {
      socket.write(`GET ${address} HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n`);
    });
    let text = "";
    socket.on("data", (d) => (text += d)).on("error", reject);
    socket.on("end", () => resolve(Number(text.split(" ")[1])));
  });
}

test("nothing outside the three public folders can be reached through them", async () => {
  for (const folder of ["css", "js", "assets"]) {
    for (const file of ["server/index.js", "package.json", ".env", "views/pages/app.ejs", "pages/app.html"]) {
      for (const up of ["..", "%2e%2e", "..%2f..", "..%5c..", ".%2e", "fonts/../.."]) {
        const got = await rawStatus(`/${folder}/${up}/${file}`);
        assert.ok([302, 400, 403, 404].includes(got), `/${folder}/${up}/${file} answered ${got}`);
      }
    }
    assert.equal((await open(`/${folder}/`)).status, 404, "no list of the files in a folder");
  }
});

test("pages and answers that need a sign-in still do", async () => {
  for (const page of ["app", "profile", "friends", "chat", "csdb", "exchange", "leaderboard", "matches", "inventory", "project", "shop", "admin"]) {
    const res = await open(`/pages/${page}.html`);
    assert.equal(res.status, 302, page);
    assert.match(res.headers.get("location"), /^\/pages\/login\.html/, page);
  }
  for (const url of ["/api/me", "/api/fx-rates", "/api/skins", "/api/friends", "/api/stats/me", "/api/inventory"]) {
    assert.equal((await open(url)).status, 401, url);
  }
});

// ---- the sign-in -------------------------------------------------------------

test("a sign-in is read on every request, but its end date is saved once an hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const who = signIn();
  for (let i = 0; i < 20; i++) assert.ok(await isSignedIn(who));
  assert.equal(count("sessionRpc.get"), 20);
  assert.equal(count("sessionRpc.touch"), 1);
  t.mock.timers.tick(HOUR - 1000);
  await isSignedIn(who);
  assert.equal(count("sessionRpc.touch"), 1);
  t.mock.timers.tick(2000);
  await isSignedIn(who);
  assert.equal(count("sessionRpc.touch"), 2);
});

test("nobody is signed out early: the saved date is never before the cookie's own", async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const often = signIn();
  const once = signIn();
  // Uneven visits on both copies until just before the cookie itself ends.
  for (let at = 0, i = 0; at < 14 * DAY - 60000; at += (20 + ((i * 137) % 600)) * 60000, i++) {
    t.mock.timers.setTime(start + at);
    assert.ok(await isSignedIn(often, i % 2), `signed out after ${at / HOUR} hours`);
    assert.ok(rows.get(often.sid).expires >= start + 14 * DAY);
    assert.ok(rows.get(often.sid).expires >= Date.now() + 14 * DAY - 2 * HOUR, "still moves on with use");
  }
  t.mock.timers.setTime(start + 14 * DAY - 60000);
  assert.ok(await isSignedIn(once, 1), "someone who never came back in between");
});

test("a failed save is tried again on the next request, and signs nobody out", async () => {
  const who = signIn();
  touchFails = true;
  assert.ok(await isSignedIn(who));
  assert.ok(await isSignedIn(who));
  assert.equal(count("sessionRpc.touch"), 2);
  touchFails = false;
  assert.ok(await isSignedIn(who));
  assert.ok(await isSignedIn(who));
  assert.equal(count("sessionRpc.touch"), 3);
});

test("signing out works at once on every copy of the site", async () => {
  const who = signIn();
  assert.ok(await isSignedIn(who, 0));
  assert.ok(await isSignedIn(who, 1));
  assert.equal((await open("/api/logout", { cookie: who.header, method: "POST", copy: 0 })).status, 200);
  assert.equal(await isSignedIn(who, 0), false);
  assert.equal(await isSignedIn(who, 1), false);
  assert.equal((await open("/api/me", { cookie: who.header, copy: 1 })).status, 401);
  assert.equal(rows.has(who.sid), false, "nothing brings it back");
});

test("a sign-in ended in the database ends on the next request", async () => {
  const who = signIn();
  assert.ok(await isSignedIn(who));
  rows.delete(who.sid);
  assert.equal(await isSignedIn(who), false);
});

for (const [now, sentTo] of [["banned", "/access-denied.html?reason=banned"], ["no_access", "/access-denied.html"]]) {
  test(`a player who becomes ${now} is out as soon as the 30 second check says so`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const who = signIn();
    assert.ok(await isSignedIn(who));
    status = now;
    t.mock.timers.tick(30 * 1000 + 1);
    const res = await open("/pages/friends.html", { cookie: who.header });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), sentTo);
    assert.equal(rows.has(who.sid), false);
    status = "allowed";
    assert.equal(await isSignedIn(who), false, "has to sign in again");
  });
}
