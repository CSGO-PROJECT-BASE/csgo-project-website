"use strict";

// Hermetic tests for server/db-api/index.js - the internal DB API's own
// service (see deploy/DB-API-DEPLOY.md), covering the security-critical
// bits: bearer-token auth and the module/method allowlist. Same "force
// every DB env var empty, no live MySQL" style as test/server.test.js -
// this exercises the RPC dispatcher's plumbing, not any particular query,
// so the underlying *Db.js functions' own documented fail-closed return
// values (e.g. whitelistDb.isWhitelisted() -> false when unconfigured) are
// enough to prove a call round-tripped correctly end to end.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.INTERNAL_API_TOKEN = "test-internal-token";
process.env.BOT_API_TOKEN = "test-bot-token";
process.env.GAME_API_TOKEN = "test-game-token";
process.env.HOST_API_TOKEN = "test-host-token";

// Same reasoning as test/server.test.js: force every DB-backed feature to
// its "not configured" fail-closed path so this suite never depends on a
// live MySQL instance.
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
  "SESSION_STORE",
  "DB_MODE" // this service always runs local-mode regardless of this var
]) {
  process.env[key] = "";
}

const app = require("../server/db-api/index.js");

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

test("GET /healthz returns ok with no token needed", async () => {
  const res = await fetch(`${baseUrl}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("POST /rpc with no Authorization header returns 401", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ module: "whitelistDb", method: "isWhitelisted", args: ["1"] })
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "not_authenticated");
});

test("POST /rpc with the wrong bearer token returns 401", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
    body: JSON.stringify({ module: "whitelistDb", method: "isWhitelisted", args: ["1"] })
  });
  assert.equal(res.status, 401);
});

test("GET /health with no token returns 401", async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 401);
});

test("POST /rpc for a module not on the allowlist returns 400", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "notARealModule", method: "anything", args: [] })
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "not_allowed");
});

test("POST /rpc for a method not on that module's allowlist returns 400", async () => {
  // getPool/isConfigured are real exports on whitelistDb's underlying
  // module but deliberately not RPC-exposed (see server/db-api/index.js's
  // ALLOWLIST) - only isWhitelisted is callable remotely.
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "whitelistDb", method: "getPool", args: [] })
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "not_allowed");
});

test("POST /rpc for an allowed call round-trips to the real function's fail-closed result", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "whitelistDb", method: "isWhitelisted", args: ["76561198000000000"] })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  // whitelistDb.isWhitelisted()'s own documented behavior when
  // WHITELIST_DB_* is unconfigured (see server/lib/whitelistDb.js) - proves
  // the RPC call actually reached and ran the real function, not just that
  // auth/allowlist passed.
  assert.equal(body.result, false);
});

test("GET /health with a valid token returns the local (non-remote) pool health shape", async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Authorization: "Bearer test-internal-token" }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.pools) && body.pools.length === 3, "expected 3 local pool entries, not a remote relay");
  assert.ok(body.pools.every((p) => p.configured === false), "every pool should report unconfigured with DB env vars blanked");
  assert.ok(Array.isArray(body.integrations));
});

test("an unknown route 404s with a JSON error, not a stack trace", async () => {
  const res = await fetch(`${baseUrl}/this-route-does-not-exist`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, "not_found");
});

test("POST /rpc naming a prototype property as the module is rejected, not a crash", async () => {
  // A plain-object allowlist would resolve "__proto__"/"constructor" to a
  // real (non-array) value and throw inside the handler - which, being an
  // async handler under Express 4, surfaces as an unhandled rejection
  // rather than a response. Both must be a clean 400.
  for (const moduleName of ["__proto__", "constructor", "hasOwnProperty"]) {
    const res = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
      body: JSON.stringify({ module: moduleName, method: "includes", args: [] })
    });
    assert.equal(res.status, 400, `module "${moduleName}" should be rejected`);
    const body = await res.json();
    assert.equal(body.error, "not_allowed");
  }
});

test("POST /rpc with non-string module/method or a non-array args is a 400", async () => {
  const cases = [
    { module: ["whitelistDb"], method: "isWhitelisted", args: [] },
    { module: "whitelistDb", method: { toString: () => "isWhitelisted" }, args: [] },
    { module: "whitelistDb", method: "isWhitelisted", args: "76561198000000000" },
    { module: "whitelistDb", method: "isWhitelisted", args: new Array(9).fill("x") }
  ];
  for (const payload of cases) {
    const res = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
      body: JSON.stringify(payload)
    });
    assert.equal(res.status, 400, `payload ${JSON.stringify(payload)} should be rejected`);
  }
});

test("POST /rpc with a malformed JSON body is a 400, not a 500", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: "{ this is not json"
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "bad_request");
});

test("POST /rpc with a body over the 16kb cap is a 413", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "whitelistDb", method: "isWhitelisted", args: ["x".repeat(20 * 1024)] })
  });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.equal(body.error, "payload_too_large");
});

test("the service forces local mode on itself even if DB_MODE=remote leaked into its env", () => {
  // Set by the require() at the top of this file having run - the process
  // env had DB_MODE blanked above, and index.js deletes it outright so no
  // lib module can ever see "remote" on this side.
  assert.equal(process.env.DB_MODE, undefined);
});

// ---- Discord bot and game server routes (supporter roles, 23 Sep 2026) ----

const auth = (token) => ({ Authorization: `Bearer ${token}` });

test("POST /bot/rpc refuses no token, the website's token and the game token", async () => {
  for (const headers of [{}, auth("test-internal-token"), auth("test-game-token")]) {
    const res = await fetch(`${baseUrl}/bot/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ method: "listRoleHolders" })
    });
    assert.equal(res.status, 401);
  }
});

test("the bot token can't reach the website's /rpc", async () => {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
    body: JSON.stringify({ module: "sessionRpc", method: "get", args: ["x"] })
  });
  assert.equal(res.status, 401);
});

test("POST /bot/rpc only allows its own short list of calls", async () => {
  for (const method of ["upsertPayment", "requeueThanks", "__proto__", "constructor", "toString"]) {
    const res = await fetch(`${baseUrl}/bot/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
      body: JSON.stringify({ method })
    });
    assert.equal(res.status, 400, `expected ${method} to be refused`);
  }
});

test("POST /bot/rpc listRoleHolders round-trips with the bot token (empty when the DB isn't configured)", async () => {
  const res = await fetch(`${baseUrl}/bot/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
    body: JSON.stringify({ method: "listRoleHolders" })
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { result: [] });
});

test("POST /bot/rpc refuses a bad thank-you reference and a bad Steam id", async () => {
  for (const [method, args] of [
    ["markThanksPosted", ["'; DROP TABLE donators; --"]],
    ["getRoleSummary", ["not-a-steam-id"]]
  ]) {
    const res = await fetch(`${baseUrl}/bot/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
      body: JSON.stringify({ method, args })
    });
    assert.equal(res.status, 400, method);
  }
});

test("GET /game/player needs the game token and answers in key=value lines", async () => {
  const noToken = await fetch(`${baseUrl}/game/player?steam=76561198000000002`);
  assert.equal(noToken.status, 401);
  const botToken = await fetch(`${baseUrl}/game/player?steam=76561198000000002`, { headers: auth("test-bot-token") });
  assert.equal(botToken.status, 401);
  const bad = await fetch(`${baseUrl}/game/player?steam=123`, { headers: auth("test-game-token") });
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /^ok=0\nerror=bad_steam_id\n$/);
});

test("POST /game/claim validates every field before touching the database", async () => {
  const good = "claim=match1:srv:1790000000\nsteam=76561198000000002\nresult=win\ndrops=4\nskins=3\n";
  const cases = [
    [good.replace("steam=76561198000000002", "steam=1"), "bad_steam_id"],
    [good.replace("claim=match1:srv:1790000000", "claim=bad key!"), "bad_claim"],
    [good.replace("result=win", "result=draw"), "bad_result"],
    [good.replace("drops=4", "drops=-1"), "bad_drops"],
    [good.replace("skins=3", "skins=x"), "bad_skins"]
  ];
  for (const [body, error] of cases) {
    const res = await fetch(`${baseUrl}/game/claim`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", ...auth("test-game-token") },
      body
    });
    assert.equal(res.status, 400, error);
    assert.match(await res.text(), new RegExp(`error=${error}`));
  }
});

test("repeated wrong-token attempts get rate limited, but the right token never does", async () => {
  // DB_API_RATE_LIMIT isn't set in this suite, so the default of 60/min
  // applies. Burn through it with wrong tokens, then prove the real caller
  // is unaffected even from the same IP.
  let last = null;
  for (let i = 0; i < 70; i++) {
    last = await fetch(`${baseUrl}/health`, { headers: { Authorization: "Bearer definitely-wrong" } });
  }
  assert.equal(last.status, 429);
  assert.equal((await last.json()).error, "rate_limited");

  const ok = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "whitelistDb", method: "isWhitelisted", args: ["76561198000000000"] })
  });
  assert.equal(ok.status, 200);

  // /healthz has no token and is what an uptime monitor polls - never limited.
  const live = await fetch(`${baseUrl}/healthz`);
  assert.equal(live.status, 200);
});

// Reviews (2 Nov 2026).
test("POST /bot/rpc saveReview refuses a review that isn't a proper one", async () => {
  for (const review of [
    null,
    { discordId: "abc", stars: 5, name: "Bob" },
    { discordId: "123456789012345678", stars: 6, name: "Bob" },
    { discordId: "123456789012345678", stars: 0, name: "Bob" },
    { discordId: "123456789012345678", stars: 4.5, name: "Bob" },
    { discordId: "123456789012345678", stars: 5, name: "   " },
    { discordId: "123456789012345678", stars: 5, name: "Bob", steamId: "123" }
  ]) {
    const res = await fetch(`${baseUrl}/bot/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
      body: JSON.stringify({ method: "saveReview", args: [review] })
    });
    assert.equal(res.status, 400, JSON.stringify(review));
  }
});

test("POST /bot/rpc setReviewHidden refuses a bad review number", async () => {
  const res = await fetch(`${baseUrl}/bot/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
    body: JSON.stringify({ method: "setReviewHidden", args: ["1; DROP TABLE website_reviews", true] })
  });
  assert.equal(res.status, 400);
});

test("the website's /rpc can read reviews but never save or hide one", async () => {
  const read = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
    body: JSON.stringify({ module: "reviewsDb", method: "getOwnSummary", args: [] })
  });
  assert.equal(read.status, 200);
  assert.equal((await read.json()).result.count, 0);
  for (const method of ["saveReview", "setReviewHidden"]) {
    const res = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
      body: JSON.stringify({ module: "reviewsDb", method, args: [] })
    });
    assert.equal(res.status, 400, method);
  }
});

// Our Discord support rating (17 Dec 2026).
test("POST /bot/rpc saveSupportRating refuses totals that can't be right", async () => {
  for (const totals of [null, { count: 2, sum: 1 }, { count: 2, sum: 11 }, { count: "lots", sum: 5 }]) {
    const res = await fetch(`${baseUrl}/bot/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth("test-bot-token") },
      body: JSON.stringify({ method: "saveSupportRating", args: [totals] })
    });
    assert.equal(res.status, 400, JSON.stringify(totals));
  }
});

test("POST /rpc lets the website read the support rating but not write it", async () => {
  const write = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth("test-internal-token") },
    body: JSON.stringify({ module: "supportRating", method: "saveSupportRating", args: [{ count: 1, sum: 5 }] })
  });
  assert.notEqual(write.status, 200);
  const read = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth("test-internal-token") },
    body: JSON.stringify({ module: "supportRating", method: "getSupportRating", args: [] })
  });
  assert.equal(read.status, 200);
});

// Memberships won in the cups and the Major (24 Dec 2026).
test("the /host routes take the host's token and nobody else's", async () => {
  const steam = "76561198000000002";
  const at = Math.floor(Date.now() / 1000) - 60;
  const calls = [
    ["GET", `/host/paid?at=${at}&steam=${steam}`],
    ["GET", "/host/gifts"],
    ["POST", "/host/gift"],
    ["POST", "/host/gift/revoke"]
  ];
  for (const [method, path] of calls) {
    for (const token of ["test-game-token", "test-bot-token", "test-internal-token"]) {
      const res = await fetch(baseUrl + path, { method, headers: { Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 401, `${path} with ${token}`);
    }
  }
  const game = await fetch(`${baseUrl}/game/player?steam=${steam}`, { headers: { Authorization: "Bearer test-host-token" } });
  assert.equal(game.status, 401);
});

test("/host/paid refuses a missing, future or old time, bad ids and too many players", async () => {
  const headers = { Authorization: "Bearer test-host-token" };
  const steam = "76561198000000002";
  const now = Math.floor(Date.now() / 1000);
  const many = Array.from({ length: 51 }, (_, i) => String(76561198000000000n + BigInt(i))).join(",");
  for (const [query, reason] of [
    [`steam=${steam}`, "bad_time"],
    [`at=&steam=${steam}`, "bad_time"],
    [`at=now&steam=${steam}`, "bad_time"],
    [`at=${now + 3600}&steam=${steam}`, "bad_time"],
    [`at=${now - 15 * 86400}&steam=${steam}`, "bad_time"],
    [`at=${now}`, "bad_steam_id"],
    [`at=${now}&steam=${steam},`, "bad_steam_id"],
    [`at=${now}&steam=${many}`, "too_many"]
  ]) {
    const res = await fetch(`${baseUrl}/host/paid?${query}`, { headers });
    assert.equal(res.status, 400, query);
    assert.match(await res.text(), new RegExp(`^error=${reason}$`, "m"), query);
  }
});

test("without a database /host/paid is an error, never \"none\"", async () => {
  const at = Math.floor(Date.now() / 1000);
  const res = await fetch(`${baseUrl}/host/paid?at=${at}&steam=76561198000000002`, { headers: { Authorization: "Bearer test-host-token" } });
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /none/);
});

test("/host/gift checks every line before touching the database", async () => {
  const good = { ref: "cup2v2-12", steam: "76561198000000002", role: "donator", days: "7" };
  for (const [change, reason] of [
    [{ ref: "giveaway-1234567890123456789" }, "bad_ref"],
    [{ ref: "cup2v2-12:1" }, "bad_ref"],
    [{ ref: undefined }, "bad_ref"],
    [{ steam: "12" }, "bad_steam_id"],
    [{ role: "admin" }, "bad_role"],
    [{ days: "0" }, "bad_days"],
    [{ days: "32" }, "bad_days"],
    [{ days: "7.5" }, "bad_days"]
  ]) {
    const body = Object.entries({ ...good, ...change }).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join("\n");
    const res = await fetch(`${baseUrl}/host/gift`, {
      method: "POST", headers: { Authorization: "Bearer test-host-token", "Content-Type": "text/plain" }, body
    });
    assert.equal(res.status, 400, reason);
    assert.match(await res.text(), new RegExp(`^error=${reason}$`, "m"));
  }
});
