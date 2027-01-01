"use strict";

// Integration smoke tests for the auth-gating behavior that matters most in
// production - deliberately scoped to what's testable without a live MySQL
// instance or real Steam credentials (neither is available in CI/this
// environment). No session is ever established here, so every assertion is
// about the "logged out" / "no session" path.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = process.env.NODE_ENV || "test";

// Force every DB-backed feature to its "not configured" fail-closed path,
// regardless of whatever real DB credentials might be sitting in a
// developer's local .env - tests must be fast and hermetic, not dependent
// on a live MySQL instance being reachable. (dotenv does not overwrite
// already-set env vars, so setting these before requiring server/index.js -
// which calls dotenv.config() - sticks.)
for (const key of [
  "WHITELIST_DB_HOST",
  "WHITELIST_DB_USER",
  "WHITELIST_DB_NAME",
  "WRITE_DB_HOST",
  "WRITE_DB_USER",
  "WRITE_DB_NAME",
  "SESSION_DB_HOST",
  "SESSION_DB_USER",
  "SESSION_DB_NAME",
  "SESSION_STORE"
]) {
  process.env[key] = "";
}

const app = require("../server/index.js");

let server;
let baseUrl;

test.before(() => {
  server = http.createServer(app);
  server.listen(0);
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(() => {
  server.close();
});

const AUTH_GATED_PAGES = [
  "/pages/app.html",
  "/pages/profile.html",
  "/pages/friends.html",
  "/pages/chat.html",
  "/pages/csdb.html",
  "/pages/leaderboard.html",
  "/pages/matches.html",
  "/pages/inventory.html",
  "/pages/project.html",
  "/pages/shop.html",
  // /pages/admin.html has an extra requireAdmin gate on top of requireAuth/
  // requireWhitelist (see server/index.js) - this only exercises the first
  // one (no session at all), same as every other page in this list. The
  // whitelisted-but-not-admin case (requireAdmin's own redirect to
  // /pages/app.html) needs a real session and isn't testable here - see the
  // admin-page comment above the JSON_API_ROUTES coverage below.
  "/pages/admin.html"
];

for (const path of AUTH_GATED_PAGES) {
  test(`GET ${path} without a session redirects to login, not a 200 or 500`, async () => {
    const res = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
    assert.equal(res.status, 302);
    const location = res.headers.get("location") || "";
    assert.match(location, /^\/pages\/login\.html\?redirect=/);
  });
}

test("GET /pages/player.html without a session redirects to login", async () => {
  const res = await fetch(`${baseUrl}/pages/player.html?steamId=76561198000000000`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location") || "", /^\/pages\/login\.html\?redirect=/);
});

test("GET /pages/player.html with a malformed steamId still redirects to login (auth check runs first)", async () => {
  // requireAuth is mounted before this route's own steamId format check, so
  // an unauthenticated request never reaches that validation - it should
  // still cleanly redirect rather than error.
  const res = await fetch(`${baseUrl}/pages/player.html?steamId=not-a-steamid`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location") || "", /^\/pages\/login\.html\?redirect=/);
});

test("GET /api/me without a session returns 401 JSON, not authenticated", async () => {
  const res = await fetch(`${baseUrl}/api/me`);
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.authenticated, false);
});

const JSON_API_ROUTES = [
  { method: "GET", path: "/api/skins" },
  { method: "GET", path: "/api/skins/collections" },
  { method: "GET", path: "/api/skins/stickers" },
  // Confirms requireAuthApi/requireWhitelistApi run before any query-param
  // parsing - an oversized/malformed page or perPage must still 401, not
  // reach skinsDb.js's clamping (or crash) for a logged-out request.
  { method: "GET", path: "/api/skins?page=999999999&perPage=999999999" },
  { method: "GET", path: "/api/stats/me" },
  { method: "GET", path: "/api/friends" },
  { method: "GET", path: "/api/chat/conversations" },
  { method: "GET", path: "/api/team" },
  { method: "GET", path: "/api/inventory" },
  { method: "GET", path: "/api/donations/progress" },
  { method: "GET", path: "/api/donations/subscriptions" },
  // Every /api/admin/* route sits behind requireAuthApi, requireWhitelistApi,
  // AND requireAdminApi (server/routes/admin.js's router.use) - a logged-out
  // request must 401 at the first gate before ever reaching the second or
  // third, same as every other route group above. This is the coverage that
  // was missing entirely for the admin route group (see the removed
  // test/adminPermissions.test.js note near the bottom of this file for why
  // that file isn't just restored as-is).
  { method: "GET", path: "/api/admin/summary" },
  { method: "GET", path: "/api/admin/audit-log" },
  { method: "GET", path: "/api/admin/audit-log/actions" },
  { method: "GET", path: "/api/admin/reports" },
  { method: "GET", path: "/api/admin/players/search?q=test" },
  { method: "GET", path: "/api/admin/players/76561198000000000" },
  { method: "GET", path: "/api/admin/trades" },
  { method: "GET", path: "/api/admin/market-sales" }
];

for (const { method, path } of JSON_API_ROUTES) {
  test(`${method} ${path} without a session returns 401 JSON, not a crash`, async () => {
    const res = await fetch(`${baseUrl}${path}`, { method });
    assert.equal(res.status, 401);
    const body = await res.json().catch(() => null);
    assert.ok(body && typeof body.error === "string", "expected a JSON error body");
  });
}

test("POST /api/friends/request without a session returns 401, not a DB write attempt", async () => {
  const res = await fetch(`${baseUrl}/api/friends/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ steamId: "76561198000000000" })
  });
  assert.equal(res.status, 401);
});

// 19 Dec 2026: PayPal and Square were taken out, Patreon is the only way to
// pay. Every old payment address must be gone for everyone, however it is
// typed (capitals, a slash on the end, an encoded letter), and must never
// reach code that could take or record a payment.
for (const path of [
  "paypal",
  "paypal/create-order",
  "paypal/create-order/",
  "PayPal/Create-Order",
  "paypal/create-order?tier=supporter",
  "%70aypal/create-order",
  "paypal/capture-order",
  "paypal/capture-order/",
  "paypal/create-subscription",
  "PAYPAL/CREATE-SUBSCRIPTION/",
  "paypal/confirm-subscription",
  "paypal/confirm-subscription/",
  "webhook/paypal",
  "webhook/paypal/",
  "WEBHOOK/PAYPAL",
  "webhook/square",
  "webhook/square/",
  "Webhook/Square",
  "create-payment",
  "create-payment/",
  "create-subscription"
]) {
  test(`/api/donations/${path} is gone (404)`, async () => {
    for (const method of ["GET", "POST"]) {
      const res = await fetch(`${baseUrl}/api/donations/${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ tier: "supporter", expectedAmount: 80, consent: true, event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: "x" } }) : undefined
      });
      assert.equal(res.status, 404, `${method} answered ${res.status}`);
      assert.deepEqual(await res.json(), { error: "not_found" });
    }
  });
}

test("no PayPal or Square code, setting or wording is left in what the website runs or shows", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.(js|ejs|css|html|json)$/.test(entry.name)) {
        const text = fs.readFileSync(path.join(root, rel), "utf8");
        if (/PAYPAL_|SQUARE_[A-Z]|paypal\.com|squareup|squarecdn|lib\/(paypal|square)"/.test(text)) found.push(rel);
        // Words a player can read.
        if (/^(views|js|css|developers)\//.test(rel) && /paypal/i.test(text)) found.push(rel);
        if (rel === "server/data/donations-config.json" && /paypal/i.test(text)) found.push(rel);
      }
    }
  };
  for (const dir of ["server", "views", "js", "css", "developers"]) walk(dir);
  assert.deepEqual(found, []);
});

test("POST /api/donations/subscriptions/:id/cancel without a session returns 401", async () => {
  const res = await fetch(`${baseUrl}/api/donations/subscriptions/some-subscription-id/cancel`, { method: "POST" });
  assert.equal(res.status, 401);
});

// Mirrors the friends/request test above for the admin route group's one
// state-changing action - confirms requireAuthApi rejects an unauthenticated
// report-resolve attempt before adminDb.resolveReport (and its own
// canModerateReports check) ever runs.
//
// test/adminPermissions.test.js (deleted, not restored) used to unit-test
// permissionsNotHeld() - the rule that a staff member delegating admin
// access could only grant permissions they held themselves. That function,
// and the entire staff-delegation feature it guarded (the Admin page's
// former Staff/Bans/Invite Codes tabs), were intentionally removed - see
// server/lib/adminDb.js's module.exports, which no longer includes
// permissionsNotHeld, addStaff, banPlayer, or createInviteCode/etc. There is
// no delegated-permission-escalation surface left to unit-test: the
// remaining admin_whitelist flag (can_moderate_reports) is read and checked
// with a single inline guard in resolveReport, not a separate algorithm.
// What every other route group already had, and the admin group was
// actually missing, is HTTP-level coverage of its own authorization chain -
// that's what the JSON_API_ROUTES/AUTH_GATED_PAGES entries above and this
// test add.
test("POST /api/admin/reports/1/resolve without a session returns 401, not a DB write attempt", async () => {
  const res = await fetch(`${baseUrl}/api/admin/reports/1/resolve`, { method: "POST" });
  assert.equal(res.status, 401);
});

test("an unknown route 404s without leaking a stack trace", async () => {
  const res = await fetch(`${baseUrl}/this-route-does-not-exist`);
  assert.equal(res.status, 404);
  const text = await res.text();
  assert.doesNotMatch(text, /at\s+\S+\s+\(.*:\d+:\d+\)/, "response looks like it contains a stack trace");
});

test("GET /healthz returns ok without touching the database", async () => {
  const res = await fetch(`${baseUrl}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("GET / (marketing homepage) renders for a logged-out visitor", async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<html/i);
});

test("GET /robots.txt disallows the auth-gated app routes and references the sitemap", async () => {
  const res = await fetch(`${baseUrl}/robots.txt`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Disallow:\s*\/pages\//);
  assert.match(text, /Sitemap:\s*\S+\/sitemap\.xml/);
});

test("GET /sitemap.xml returns well-formed XML with the public marketing pages", async () => {
  const res = await fetch(`${baseUrl}/sitemap.xml`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /<urlset/);
  assert.match(text, /<loc>[^<]*\/privacy\.html<\/loc>/);
});

// It was opened up for PayPal's pay window, which is gone (19 Dec 2026). No
// page of ours opens a pop-up that has to talk back to it.
test("pages are cut off from any other window that opens them", async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
});

// ---------------------------------------------------------------------------
// Patreon (18 Nov 2026)
// ---------------------------------------------------------------------------

test("GET /api/patreon/status without a session returns 401", async () => {
  const res = await fetch(`${baseUrl}/api/patreon/status`);
  assert.equal(res.status, 401);
});

test("GET /api/patreon/link/start without a session goes to the sign-in page, never to Patreon", async () => {
  const res = await fetch(`${baseUrl}/api/patreon/link/start`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location"), /^\/pages\/login\.html/);
});

test("GET /api/patreon/join without a session goes to the sign-in page first", async () => {
  const res = await fetch(`${baseUrl}/api/patreon/join`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location"), /^\/pages\/login\.html/);
});

test("POST /api/patreon/unlink without a session returns 401", async () => {
  const res = await fetch(`${baseUrl}/api/patreon/unlink`, { method: "POST" });
  assert.equal(res.status, 401);
});

// Patreon calls this one itself, with no session. Until the webhook secret is
// set it must change nothing, and with a secret set a body without a valid
// signature must be refused (test/patreon.test.js covers the signature).
test("POST /api/patreon/webhook with no valid signature is refused, not processed", async () => {
  const res = await fetch(`${baseUrl}/api/patreon/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Patreon-Event": "members:pledge:create", "X-Patreon-Signature": "00000000000000000000000000000000" },
    body: JSON.stringify({ data: { type: "member", id: "m1" } })
  });
  assert.ok(res.status === 401 || res.status === 503, `expected 401 or 503, got ${res.status}`);
});

test("the Shop page has no PayPal script and no payment form: memberships are on Patreon", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const view = fs.readFileSync(path.join(__dirname, "..", "views", "pages", "shop.ejs"), "utf8");
  const script = fs.readFileSync(path.join(__dirname, "..", "js", "shop.js"), "utf8");
  assert.doesNotMatch(view, /paypal/i);
  assert.doesNotMatch(script, /paypal/i);
  assert.doesNotMatch(view, /<form/i);
  assert.match(view, /\/api\/patreon\/link\/start/);
});

test("the security policy no longer lets PayPal's scripts or windows load", async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.doesNotMatch(res.headers.get("content-security-policy") || "", /paypal/i);
});
