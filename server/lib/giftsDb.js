"use strict";

// Memberships given as a prize (24 Dec 2026): the cups, the Major and Discord
// giveaways. The rules are in giftRules.js, the questions and answers the host
// uses are in server/db-api/index.js.
//
// A gift is one row in donation_subscriptions with the id
// "gift:<ref>:<steam id>", so everything that reads memberships sees it, and
// the unique id makes sure a player gets each prize once. EVERY write in this
// file names a row whose id starts "gift:". What somebody pays for is only
// ever read.
//
// Runs only beside the database (the VPS). It has no remote version.

const { getPool, isConfigured } = require("./writeDb");
const { giftColumnsReady } = require("./giftColumns");
const { UK_TIME_ZONE, ukDate } = require("./supporterRoles");
const rules = require("./giftRules");

const MAX_DAYS = 31;
const MAX_PER_DAY = 100;
const MAX_LIST = 1000;
const MIGRATION = "sql/migrations/gifts.sql";
const LOCK = "cs_gifts";
const LOCK_SECONDS = 5;

// Who may name which gifts. A key can not touch another key's gifts.
const REFS = {
  host: /^(?:cup5v5|cup2v2|major)-\d{1,12}(?:-\d{1,2})?$/,
  bot: /^giveaway-\d{15,22}(?:-\d{1,2})?$/,
  // By hand on the VPS (server/scripts/gift-tool.js), for example
  // christmas-2026. Names the host and the bot make are left to them.
  staff: /^(?!cup5v5-|cup2v2-|major-|giveaway-)[a-z0-9](?:[a-z0-9-]{0,39})$/
};
// Staff may take back any gift, also one the host or the bot gave.
const ANY_REF = /^[a-z0-9][a-z0-9-]{0,39}$/i;
const MAX_DAYS_STAFF = 366;

function fail(code, status, facts) {
  const err = new Error(code);
  err.giftError = code;
  err.giftFacts = facts || {};
  err.status = status;
  return err;
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// The second the present UK day began.
function ukDayStart(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: UK_TIME_ZONE, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return Math.floor(now.getTime() / 1000) - (get("hour") * 3600 + get("minute") * 60 + get("second"));
}

async function requireReady() {
  if (!isConfigured()) {
    const err = new Error("database not configured");
    err.code = "NOT_CONFIGURED";
    throw err;
  }
  if (!(await giftColumnsReady())) {
    const err = new Error(`gifts need ${MIGRATION}`);
    err.code = "MIGRATION_NEEDED";
    err.migration = MIGRATION;
    throw err;
  }
}

function checkRef(caller, ref, { takingBack = false } = {}) {
  if (takingBack && caller === "staff" && typeof ref === "string" && ANY_REF.test(ref)) return ref;
  if (!Object.hasOwn(REFS, caller) || typeof ref !== "string" || !REFS[caller].test(ref)) throw fail("bad_ref", 400);
  return ref;
}

function checkSteam(steamId) {
  if (typeof steamId !== "string" || !/^7656\d{13}$/.test(steamId)) throw fail("bad_steam_id", 400);
  return steamId;
}

function giftId(ref, steamId) {
  return `gift:${ref}:${steamId}`;
}

// One change to gifts at a time, all or nothing. The lock covers every gift,
// not one player's, because the daily limit counts them all; there are only
// a few a week.
async function withGifts(work) {
  const db = await getPool().getConnection();
  let locked = false;
  let usable = true;
  try {
    const [rows] = await db.query("SELECT GET_LOCK(?, ?) AS got", [LOCK, LOCK_SECONDS]);
    locked = Boolean(rows[0]) && Number(rows[0].got) === 1;
    if (!locked) throw new Error("another gift change is still running");
    await db.beginTransaction();
    try {
      const result = await work(db);
      await db.commit();
      return result;
    } catch (e) {
      await db.rollback();
      throw e;
    }
  } finally {
    if (locked) {
      try {
        await db.query("SELECT RELEASE_LOCK(?)", [LOCK]);
      } catch {
        // A connection that may still hold the lock must not be used again.
        usable = false;
      }
    }
    if (usable) db.release();
    else db.destroy();
  }
}

const GIFT_COLUMNS = `id, CAST(steam_id AS CHAR) AS steam_id, square_subscription_id, role, status,
  start_date, canceled_date, gift_days_left, created_at`;

function mapGift(r) {
  return {
    id: Number(r.id),
    steamId: String(r.steam_id),
    ref: String(r.square_subscription_id).split(":")[1] || "",
    role: r.role,
    status: r.status,
    start: r.start_date || null,
    until: r.canceled_date || null,
    daysLeft: r.gift_days_left === null || r.gift_days_left === undefined ? null : Number(r.gift_days_left),
    createdAt: Number(r.created_at)
  };
}

async function readGift(db, ref, steamId) {
  const [rows] = await db.query(
    `SELECT ${GIFT_COLUMNS} FROM donation_subscriptions WHERE square_subscription_id = ? LIMIT 1`,
    [giftId(ref, steamId)]
  );
  return rows[0] ? mapGift(rows[0]) : null;
}

const flag = (v) => (v === null || v === undefined ? null : Number(v) === 1);

// What each player pays for, now and before: { steamId: { payments, patreon } }
async function readPaidFacts(db, steamIds) {
  const facts = {};
  for (const id of steamIds) facts[id] = { payments: [], patreon: [] };
  if (steamIds.length === 0) return facts;
  const [payments] = await db.query(
    `SELECT CAST(steam_id AS CHAR) AS steam_id, role, plan, status, created_at FROM donators
     WHERE steam_id IN (?) AND (role IS NOT NULL OR status = 'disputed')`,
    [steamIds]
  );
  for (const p of payments) {
    facts[p.steam_id].payments.push({ role: p.role, plan: p.plan, status: p.status, createdAt: Number(p.created_at) });
  }
  const [subs] = await db.query(
    `SELECT CAST(steam_id AS CHAR) AS steam_id, square_subscription_id, role, status, amount, canceled_date, created_at, updated_at
     FROM donation_subscriptions
     WHERE steam_id IN (?) AND square_subscription_id LIKE 'patreon:%' AND role IS NOT NULL`,
    [steamIds]
  );
  const patrons = [...new Set(subs.map((s) => String(s.square_subscription_id).split(":")[1]))].filter(Boolean);
  const members = new Map();
  if (patrons.length) {
    const [rows] = await db.query(
      `SELECT m.patreon_user_id, m.role, m.patron_status, m.last_charge_status, m.amount_cents, m.pledge_start,
              m.not_paying, m.ended_by_patreon, CAST(l.steam_id AS CHAR) AS linked_steam_id, l.linked_at
       FROM patreon_members m LEFT JOIN patreon_links l ON l.patreon_user_id = m.patreon_user_id
       WHERE m.patreon_user_id IN (?)`,
      [patrons]
    );
    for (const r of rows) {
      members.set(String(r.patreon_user_id), {
        role: r.role || null,
        patronStatus: r.patron_status || null,
        lastChargeStatus: r.last_charge_status || null,
        amountCents: Number(r.amount_cents) || 0,
        pledgeStart: Number(r.pledge_start) || 0,
        notPaying: flag(r.not_paying),
        endedByPatreon: flag(r.ended_by_patreon),
        linkedSteamId: r.linked_steam_id || null,
        linkedAt: Number(r.linked_at) || 0
      });
    }
  }
  for (const s of subs) {
    facts[s.steam_id].patreon.push({
      role: s.role,
      status: s.status,
      amount: Number(s.amount) || 0,
      createdAt: Number(s.created_at),
      updatedAt: Number(s.updated_at),
      endedDay: s.canceled_date || null,
      member: members.get(String(s.square_subscription_id).split(":")[1]) || null
    });
  }
  return facts;
}

// Brings one player's gifts in line with the rules. Returns how many changed.
async function replan(db, steamId, { today, midDay }) {
  const [rows] = await db.query(
    `SELECT ${GIFT_COLUMNS} FROM donation_subscriptions
     WHERE steam_id = ? AND square_subscription_id LIKE 'gift:%' AND status IN ('active', 'pending')`,
    [steamId]
  );
  const gifts = rows.map(mapGift);
  if (gifts.length === 0) return 0;
  let blockedRank = -1;
  if (gifts.some((g) => rules.canBeSaved(g.ref))) {
    blockedRank = rules.blockedRankOn((await readPaidFacts(db, [steamId]))[steamId], steamId, today);
  }
  const changes = rules.planGifts({ gifts, today, blockedRank, midDay });
  for (const c of changes) {
    await db.query(
      `UPDATE donation_subscriptions
       SET status = ?, start_date = ?, canceled_date = ?, gift_days_left = ?, updated_at = ?
       WHERE id = ? AND square_subscription_id LIKE 'gift:%'`,
      [c.status, c.start, c.until, c.daysLeft, nowSeconds(), c.id]
    );
  }
  return changes.length;
}

function answer(gift, today, already) {
  return { ref: gift.ref, steamId: gift.steamId, role: gift.role, already, ...rules.describeGift(gift, today) };
}

// Gives one gift. Sending the same one again changes nothing and answers how
// it stands now. caller: "host", "bot" or "staff". mayGive(db): one more check
// for a new gift, inside the lock (giveawayGifts.js); it throws to refuse.
async function grantGift(caller, { ref, steamId, role, days } = {}, mayGive) {
  checkRef(caller, ref);
  checkSteam(steamId);
  if (rules.rankOf(role) < 0) throw fail("bad_role", 400);
  if (!Number.isInteger(days) || days < 1 || days > (caller === "staff" ? MAX_DAYS_STAFF : MAX_DAYS)) throw fail("bad_days", 400);
  await requireReady();
  return withGifts(async (db) => {
    const today = ukDate();
    const old = await readGift(db, ref, steamId);
    if (old) {
      if (old.role !== role) throw fail("different_gift", 409);
      return answer(old, today, true);
    }
    const [disputed] = await db.query("SELECT 1 FROM donators WHERE steam_id = ? AND status = 'disputed' LIMIT 1", [steamId]);
    if (disputed.length) throw fail("chargeback", 409);
    const [count] = await db.query(
      "SELECT COUNT(*) AS n FROM donation_subscriptions WHERE square_subscription_id LIKE 'gift:%' AND created_at >= ?",
      [ukDayStart()]
    );
    if (Number(count[0].n) >= MAX_PER_DAY) throw fail("daily_limit", 429);
    if (mayGive) await mayGive(db);
    const now = nowSeconds();
    // Goes in without dates, then the rules decide whether it runs, waits or
    // is saved.
    await db.query(
      `INSERT INTO donation_subscriptions
         (steam_id, square_subscription_id, amount, currency, role, status, gift_days_left, is_anonymous, show_amount, created_at, updated_at)
       VALUES (?, ?, 0, 'GBP', ?, 'pending', ?, 1, 0, ?, ?)`,
      [steamId, giftId(ref, steamId), role, days, now, now]
    );
    await replan(db, steamId, { today, midDay: true });
    return answer(await readGift(db, ref, steamId), today, false);
  });
}

// Takes one gift back. The gifts behind it move forward.
async function revokeGift(caller, { ref, steamId } = {}) {
  checkRef(caller, ref, { takingBack: true });
  checkSteam(steamId);
  await requireReady();
  return withGifts(async (db) => {
    const today = ukDate();
    const old = await readGift(db, ref, steamId);
    if (!old) throw fail("not_found", 404);
    if (rules.describeGift(old, today).state === "ended") return answer(old, today, true);
    await db.query(
      `UPDATE donation_subscriptions
       SET status = 'canceled', canceled_date = ?, gift_days_left = NULL, updated_at = ?
       WHERE id = ? AND square_subscription_id LIKE 'gift:%'`,
      [today, nowSeconds(), old.id]
    );
    await replan(db, steamId, { today, midDay: true });
    return answer(await readGift(db, ref, steamId), today, false);
  });
}

const KINDS = { all: "gift:%", major: "gift:major-%", cup: "gift:cup%" };

// Every gift that has not ended, oldest first. `life` is true for a saved
// gift that can never start, because the player is a member for life.
async function listGifts(kind = "all") {
  if (!Object.hasOwn(KINDS, kind)) throw fail("bad_kind", 400);
  await requireReady();
  const db = getPool();
  const today = ukDate();
  const [rows] = await db.query(
    `SELECT ${GIFT_COLUMNS} FROM donation_subscriptions
     WHERE square_subscription_id LIKE ? AND status IN ('active', 'pending') ORDER BY id LIMIT ${MAX_LIST}`,
    [KINDS[kind]]
  );
  const gifts = rows.map(mapGift).map((g) => ({ ...answer(g, today, true), createdAt: g.createdAt })).filter((g) => g.state !== "ended");
  const saved = [...new Set(gifts.filter((g) => g.state === "saved").map((g) => g.steamId))];
  const facts = await readPaidFacts(db, saved);
  return gifts.map((g) => ({
    ...g,
    life: g.state === "saved" && rules.lifetimeRank(facts[g.steamId].payments) >= rules.rankOf(g.role)
  }));
}

// Who was paying at `at` (seconds): { steamId: "supporter" | "donator" | "none" }
async function paidLevels(steamIds, at) {
  steamIds.forEach(checkSteam);
  await requireReady();
  const facts = await readPaidFacts(getPool(), steamIds);
  const out = {};
  for (const id of steamIds) out[id] = rules.paidLevelAt(facts[id], at);
  return out;
}

// Starts, ends, saves and moves gifts. Run every half hour, with
// expireEndedSubscriptions (donationsDb.js). One player's trouble does not
// hold up the others.
async function runGifts(today = ukDate()) {
  if (!isConfigured() || !(await giftColumnsReady())) return 0;
  const [rows] = await getPool().query(
    `SELECT DISTINCT CAST(steam_id AS CHAR) AS steam_id FROM donation_subscriptions
     WHERE square_subscription_id LIKE 'gift:%' AND status IN ('active', 'pending') LIMIT ${MAX_LIST}`
  );
  let changed = 0;
  for (const r of rows) {
    try {
      changed += await withGifts((db) => replan(db, r.steam_id, { today, midDay: false }));
    } catch (e) {
      console.error("gifts: could not bring one player's gifts up to date, trying again in half an hour:", e.message);
    }
  }
  return changed;
}

module.exports = { MAX_DAYS, MAX_PER_DAY, grantGift, revokeGift, listGifts, paidLevels, runGifts, ukDayStart, fail };
