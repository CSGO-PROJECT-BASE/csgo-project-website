"use strict";
// Who may ask for a giveaway gift, and what is refused before the database is asked (server/lib/giveawayGifts.js).
// What it writes is tried on a real throwaway database, not here.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
process.env.NODE_ENV = "test";
process.env.INTERNAL_API_TOKEN = "test-internal-token";
process.env.BOT_API_TOKEN = "test-bot-token";
process.env.GAME_API_TOKEN = "test-game-token";
for (const k of ["WHITELIST_DB_HOST", "WRITE_DB_HOST", "WRITE_DB_USER", "WRITE_DB_NAME", "SESSION_DB_HOST", "SESSION_STORE", "DB_MODE"]) process.env[k] = "";
const app = require("../server/db-api/index.js");
const server = http.createServer(app);
test.before(() => new Promise((r) => server.listen(0, "127.0.0.1", r)));
test.after(() => server.close());
async function call(route, token, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const good = { ref: "giveaway-123456789012345678", steamId: "76561198000000001", role: "supporter", days: 30 };

test("only the bot's own key may give, take back or ask", async () => {
  for (const method of ["grantGift", "revokeGift", "giftsReady"]) for (const token of [null, "wrong", "test-internal-token", "test-game-token"]) {
    assert.equal((await call("/bot/rpc", token, { method, args: [good] })).status, 401, `${method} ${token}`);
  }
  assert.deepEqual((await call("/bot/rpc", "test-bot-token", { method: "giftsReady" })).body, { result: { ready: false, maxDays: 31 } });
});

test("the website's own route has no gifts", async () => {
  for (const module of ["giveawayGifts", "giftsDb"]) assert.equal((await call("/rpc", "test-internal-token", { module, method: "grant", args: [good] })).status, 400);
});

test("a gift with anything wrong in it is refused", async () => {
  const cases = [
    [{ ref: "christmas-2026" }, "bad_ref"], [{ ref: "patreon-123456789012345678" }, "bad_ref"], [{ ref: "giveaway-1' OR '1'='1" }, "bad_ref"], [{ ref: undefined }, "bad_ref"], [{ ref: "giveaway-123456789012345678:x" }, "bad_ref"],
    [{ steamId: "123" }, "bad_steam_id"], [{ steamId: 76561198000000001 }, "bad_steam_id"], [{ steamId: "76561198000000001\n" }, "bad_steam_id"],
    [{ role: "admin" }, "bad_role"], [{ role: "Supporter" }, "bad_role"], [{ role: ["supporter"] }, "bad_role"],
    [{ days: 0 }, "bad_days"], [{ days: 32 }, "bad_days"], [{ days: -5 }, "bad_days"], [{ days: 1.5 }, "bad_days"], [{ days: "30" }, "bad_days"], [{ days: null }, "bad_days"]
  ];
  for (const [change, error] of cases) {
    const r = await call("/bot/rpc", "test-bot-token", { method: "grantGift", args: [{ ...good, ...change }] });
    assert.deepEqual([r.status, r.body], [400, { error }], JSON.stringify(change));
  }
  for (const args of [[], [null], ["x"], [5]]) assert.equal((await call("/bot/rpc", "test-bot-token", { method: "grantGift", args })).status, 400);
  assert.equal((await call("/bot/rpc", "test-bot-token", { method: "revokeGift", args: [{ ref: "patreon:1", steamId: good.steamId }] })).body.error, "bad_ref");
});
