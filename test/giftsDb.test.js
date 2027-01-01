"use strict";

// server/lib/giftsDb.js against a very small pretend database: one list of
// donation_subscriptions rows. What matters here is that a prize is given
// once, that nothing paid for is ever written to, and that a fault leaves
// nothing half done.

const test = require("node:test");
const assert = require("node:assert/strict");

let rows;
let state;

const isGift = (r) => r.square_subscription_id.startsWith("gift:");

async function query(sql, params = []) {
  const q = sql.replace(/\s+/g, " ").trim();
  if (q.includes("information_schema")) return [[{ gift_columns: state.columns }]];
  if (q.startsWith("SELECT GET_LOCK")) return [[{ got: state.lockFree ? 1 : 0 }]];
  if (q.startsWith("SELECT RELEASE_LOCK")) {
    state.released += 1;
    return [[{}]];
  }
  if (q.includes("FROM donators WHERE steam_id = ?")) return [state.disputed ? [{ 1: 1 }] : []];
  if (q.includes("FROM donators WHERE steam_id IN")) return [[]];
  if (q.includes("LIKE 'patreon:%'")) return [rows.filter((r) => r.square_subscription_id.startsWith("patreon:") && params[0].includes(r.steam_id))];
  if (q.includes("FROM patreon_members")) return [state.members];
  if (q.startsWith("SELECT COUNT(*) AS n")) return [[{ n: state.givenToday }]];
  if (q.startsWith("INSERT INTO donation_subscriptions")) {
    const [steam_id, square_subscription_id, role, gift_days_left, created_at] = params;
    rows.push({ id: rows.length + 1, steam_id, square_subscription_id, role, amount: 0, status: "pending", start_date: null, canceled_date: null, gift_days_left, created_at });
    return [{ affectedRows: 1 }];
  }
  if (q.startsWith("UPDATE donation_subscriptions")) {
    if (state.failWrites) throw new Error("the database went away");
    assert.match(q, /WHERE id = \? AND square_subscription_id LIKE 'gift:%'$/);
    const row = rows.find((r) => r.id === params.at(-1) && isGift(r));
    if (q.includes("status = 'canceled'")) Object.assign(row, { status: "canceled", canceled_date: params[0], gift_days_left: null });
    else Object.assign(row, { status: params[0], start_date: params[1], canceled_date: params[2], gift_days_left: params[3] });
    return [{ affectedRows: 1 }];
  }
  if (q.includes("WHERE square_subscription_id = ?")) return [rows.filter((r) => r.square_subscription_id === params[0]).map((r) => ({ ...r }))];
  if (q.startsWith("SELECT DISTINCT")) return [[...new Set(rows.filter((r) => isGift(r) && r.status !== "canceled").map((r) => r.steam_id))].map((steam_id) => ({ steam_id }))];
  if (q.includes("WHERE steam_id = ?")) return [rows.filter((r) => r.steam_id === params[0] && isGift(r) && r.status !== "canceled").map((r) => ({ ...r }))];
  if (q.includes("WHERE square_subscription_id LIKE ?")) {
    const start = params[0].replace("%", "");
    return [rows.filter((r) => r.square_subscription_id.startsWith(start) && r.status !== "canceled").map((r) => ({ ...r }))];
  }
  throw new Error(`the pretend database does not know: ${q}`);
}

const connection = {
  query,
  beginTransaction: async () => {
    state.before = structuredClone(rows);
  },
  commit: async () => {},
  rollback: async () => {
    rows = state.before;
  },
  release: () => {},
  destroy: () => {}
};

const writeDbPath = require.resolve("../server/lib/writeDb");
require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: { isConfigured: () => true, getPool: () => ({ query, getConnection: async () => connection }) }
};

const giftsDb = require("../server/lib/giftsDb");

const ME = "76561198000000001";
const gift = (extra) => ({ ref: "cup5v5-1", steamId: ME, role: "supporter", days: 7, ...extra });
const rejects = (work, code) => assert.rejects(work, (e) => e.giftError === code);

test.beforeEach(() => {
  rows = [];
  state = { columns: 4, lockFree: true, released: 0, disputed: false, members: [], givenToday: 0, failWrites: false };
});

// This one has to stay first: the answer about the columns is remembered.
test("several prizes in the first moment after a start all wait for the look at the columns", async () => {
  const made = await Promise.all([1, 2, 3].map((n) => giftsDb.grantGift("host", gift({ ref: `cup5v5-${n}` }))));
  assert.equal(made.length, 3);
});

test("a prize is given once: the same one again changes nothing", async () => {
  const first = await giftsDb.grantGift("host", gift());
  assert.equal(first.already, false);
  assert.equal(first.state, "running");
  assert.equal(first.daysLeft, 7);
  const again = await giftsDb.grantGift("host", gift());
  assert.deepEqual(again, { ...first, already: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].square_subscription_id, `gift:cup5v5-1:${ME}`);
  assert.equal(rows[0].amount, 0);
  await rejects(() => giftsDb.grantGift("host", gift({ role: "donator" })), "different_gift");
});

test("a gift that was taken back stays taken back", async () => {
  await giftsDb.grantGift("host", gift());
  assert.equal((await giftsDb.revokeGift("host", { ref: "cup5v5-1", steamId: ME })).state, "ended");
  assert.equal((await giftsDb.revokeGift("host", { ref: "cup5v5-1", steamId: ME })).already, true);
  assert.equal((await giftsDb.grantGift("host", gift())).state, "ended");
  await rejects(() => giftsDb.revokeGift("host", { ref: "cup5v5-99", steamId: ME }), "not_found");
});

test("the host and the bot can not touch each other's gifts", async () => {
  await rejects(() => giftsDb.grantGift("bot", gift()), "bad_ref");
  await rejects(() => giftsDb.revokeGift("bot", { ref: "major-3", steamId: ME }), "bad_ref");
  await rejects(() => giftsDb.grantGift("host", gift({ ref: "giveaway-1234567890123456789" })), "bad_ref");
  await rejects(() => giftsDb.grantGift("website", gift()), "bad_ref");
});

test("a charged-back account, the daily limit and too many days are refused", async () => {
  await rejects(() => giftsDb.grantGift("host", gift({ days: 32 })), "bad_days");
  state.disputed = true;
  await rejects(() => giftsDb.grantGift("host", gift()), "chargeback");
  state.disputed = false;
  state.givenToday = giftsDb.MAX_PER_DAY;
  await rejects(() => giftsDb.grantGift("host", gift()), "daily_limit");
  assert.equal(rows.length, 0);
});

test("a fault half way leaves nothing behind, and the lock is given back", async () => {
  state.failWrites = true;
  await assert.rejects(() => giftsDb.grantGift("host", gift()), /went away/);
  assert.equal(rows.length, 0);
  assert.equal(state.released, 1);
  state.failWrites = false;
  state.lockFree = false;
  await assert.rejects(() => giftsDb.grantGift("host", gift()), /still running/);
  assert.equal(state.released, 1);
});

test("a paid row is never changed, and a Major month behind it is saved", async () => {
  const paid = {
    id: 1, steam_id: ME, square_subscription_id: `patreon:55:supporter:${ME}`, role: "supporter", amount: 8,
    status: "active", start_date: "2026-12-01", canceled_date: null, gift_days_left: null, created_at: 1, updated_at: 2
  };
  rows = [{ ...paid }];
  state.members = [{ patreon_user_id: "55", role: "supporter", patron_status: "active_patron", last_charge_status: "Paid", amount_cents: 800, pledge_start: 1, not_paying: 0, ended_by_patreon: 0, linked_steam_id: ME, linked_at: 1 }];
  const major = await giftsDb.grantGift("host", gift({ ref: "major-3", days: 30 }));
  assert.deepEqual([major.state, major.start, major.until, major.daysLeft], ["saved", "", "", 30]);
  const cup = await giftsDb.grantGift("host", gift());
  assert.equal(cup.state, "running");
  await giftsDb.runGifts();
  await giftsDb.revokeGift("host", { ref: "cup5v5-1", steamId: ME });
  assert.deepEqual(rows[0], paid);
  const list = await giftsDb.listGifts("major");
  assert.equal(list.length, 1);
  assert.equal(list[0].life, false);
  assert.deepEqual(await giftsDb.paidLevels([ME], Math.floor(Date.now() / 1000)), { [ME]: "supporter" });
});

test("the UK day starts at UK midnight, in winter and in summer", () => {
  assert.equal(giftsDb.ukDayStart(new Date("2027-01-05T00:00:05Z")), Date.parse("2027-01-05T00:00:00Z") / 1000);
  assert.equal(giftsDb.ukDayStart(new Date("2027-07-05T23:30:00Z")), Date.parse("2027-07-05T23:00:00Z") / 1000);
});

test("staff can give by hand and take back any gift, but not give as the host or the bot", async () => {
  await giftsDb.grantGift("host", gift());
  const byHand = await giftsDb.grantGift("staff", gift({ ref: "christmas-2026", days: 60 }));
  assert.equal(byHand.state, "waiting");
  for (const ref of ["cup2v2-5", "major-1", "giveaway-1234567890123456789", "Christmas", "a:b", "a".repeat(41)]) {
    await rejects(() => giftsDb.grantGift("staff", gift({ ref })), "bad_ref");
  }
  assert.equal((await giftsDb.revokeGift("staff", { ref: "cup5v5-1", steamId: ME })).state, "ended");
  assert.equal((await giftsDb.listGifts("all"))[0].state, "running");
});
