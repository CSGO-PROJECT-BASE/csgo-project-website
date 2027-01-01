"use strict";

// GIVEAWAY GIFTS (25 Dec 2026): what the bot may do with memberships for the winners of a Discord giveaway, through
// /bot/rpc (server/db-api/index.js). The same calls, answers and refusals as the version that went live on 25 Dec 2026.
//
// Giving, waiting and moving lower gifts is done by giftsDb.js and giftRules.js, the same as for the cups. Only what is
// special to giveaways is here:
//   - holdIfPaid: nothing is given while they pay for the same or a higher level themselves. The bot asks again until
//     that has ended.
//   - Two limits of its own, counted inside the lock. They are what holds if somebody ever got hold of the bot's key.
//   - Two more answers for the message to the winner: "paid" and "otherGiftUntil".
//   - A log line for every gift, take back and refusal.
//
// Runs only beside the database (the VPS). The website has no way to call it.

const fs = require("fs");
const path = require("path");
const { getPool, isConfigured } = require("./writeDb");
const { giftColumnsReady } = require("./giftColumns");
const donationsConfig = require("./donationsConfig");
const { ukDate, computeRoleState } = require("./supporterRoles");
const { rankOf } = require("./giftRules");
const giftsDb = require("./giftsDb");

const MAX_PER_GIVEAWAY = 40; // the bot draws 20 winners at most; the rest is for picking new ones
const MAX_PER_DAY = 60;
const LOG_FILE = path.join(__dirname, "..", "..", "logs", "giveaway-gifts.log");

// The table keeps every gift as well, so a log that can't be written never stops one.
function log(line) {
  console.log(`giveaway gifts: ${line}`);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
  } catch (e) {
    console.warn("giveaway gifts: could not write the log file:", e.message);
  }
}

// The highest level a player pays for, or holds for life: { role, life }. role is null when none.
async function paidFor(db, steamId) {
  const [subscriptions] = await db.query(
    "SELECT role, status FROM donation_subscriptions WHERE steam_id = ? AND role IS NOT NULL AND square_subscription_id NOT LIKE 'gift:%'",
    [steamId]
  );
  const [payments] = await db.query("SELECT role, plan, status FROM donators WHERE steam_id = ? AND role IS NOT NULL AND status = 'paid'", [steamId]);
  const state = computeRoleState({ payments, subscriptions }, donationsConfig.getConfig());
  return { role: state.role, life: state.role !== null && state.lifetimeRole === state.role };
}

// The last day of the player's other gifts that run or wait. null when none.
async function otherGiftUntil(db, steamId, ref) {
  const [rows] = await db.query(
    `SELECT MAX(canceled_date) AS until FROM donation_subscriptions
     WHERE steam_id = ? AND status IN ('active', 'pending') AND square_subscription_id LIKE 'gift:%'
       AND square_subscription_id <> ? AND canceled_date >= ?`,
    [steamId, `gift:${ref}:${steamId}`, ukDate()]
  );
  return (rows[0] && rows[0].until) || null;
}

async function noted(what, { ref, steamId }, work) {
  let gift;
  try {
    gift = await work();
    if (!gift.already) log(`${what} ${gift.role} ${gift.steamId} ${gift.ref}, last day ${gift.until}`);
  } catch (e) {
    // Only our own reasons and checked values: nothing somebody typed ends up in the log.
    const who = [steamId, ref].every((v) => typeof v === "string" && /^[a-z0-9-]{1,40}$/.test(v)) ? ` ${steamId} ${ref}` : "";
    // "already_paid" comes back every hour while a winner waits, so it isn't written down.
    if (e.giftError !== "already_paid") log(`REFUSED ${what}${who}: ${e.giftError || "it failed, see the error log"}`);
    throw e;
  }
  // The gift stands by now. If this reading fails, the bot asks again and gets the same gift.
  const db = getPool();
  return { ...gift, paid: (await paidFor(db, gift.steamId)).role, otherGiftUntil: await otherGiftUntil(db, gift.steamId, gift.ref) };
}

function grant(gift) {
  const { ref, steamId, role, days, holdIfPaid } = gift && typeof gift === "object" ? gift : {};
  // Runs inside the lock, only for a gift that isn't there yet.
  const mayGive = async (db) => {
    if (holdIfPaid === true) {
      const paid = await paidFor(db, steamId);
      if (rankOf(paid.role) >= rankOf(role)) throw giftsDb.fail("already_paid", 409, { paid: paid.role, life: paid.life });
    }
    const [[count]] = await db.query(
      `SELECT COALESCE(SUM(square_subscription_id LIKE ?), 0) AS here, COALESCE(SUM(created_at >= ?), 0) AS today
       FROM donation_subscriptions WHERE square_subscription_id LIKE 'gift:giveaway-%'`,
      [`gift:${ref}:%`, giftsDb.ukDayStart()]
    );
    if (Number(count.here) >= MAX_PER_GIVEAWAY) throw giftsDb.fail("giveaway_limit", 429);
    if (Number(count.today) >= MAX_PER_DAY) throw giftsDb.fail("daily_limit", 429);
  };
  return noted("GAVE", { ref, steamId }, () => giftsDb.grantGift("bot", { ref, steamId, role, days }, mayGive));
}

function takeBack(gift) {
  const { ref, steamId } = gift && typeof gift === "object" ? gift : {};
  return noted("TOOK BACK", { ref, steamId }, () => giftsDb.revokeGift("bot", { ref, steamId }));
}

// So the bot can say politely that it isn't ready before a giveaway starts.
async function ready() {
  return { ready: isConfigured() && (await giftColumnsReady()), maxDays: giftsDb.MAX_DAYS };
}

module.exports = { MAX_DAYS: giftsDb.MAX_DAYS, MAX_PER_GIVEAWAY, MAX_PER_DAY, grant, takeBack, ready };
