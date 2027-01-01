"use strict";

// Has sql/migrations/gifts.sql been run? "Yes" is remembered for good, "no"
// for five minutes, so the columns are noticed without a restart. Everything
// that uses them works as before while the answer is no.

const { getPool, isConfigured } = require("./writeDb");

const RECHECK_MS = 5 * 60 * 1000;
let known = false;
let checkedAt = 0;
let asking = null;

async function giftColumnsReady() {
  if (known) return true;
  if (!isConfigured()) return false;
  // Everybody who asks during the first look waits for the same answer.
  if (asking) return asking;
  if (checkedAt !== 0 && Date.now() - checkedAt < RECHECK_MS) return false;
  checkedAt = Date.now();
  asking = look();
  try {
    return await asking;
  } finally {
    asking = null;
  }
}

async function look() {
  try {
    const [rows] = await getPool().query(
      `SELECT COUNT(*) AS gift_columns FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND ((TABLE_NAME = 'donation_subscriptions' AND COLUMN_NAME = 'gift_days_left')
           OR (TABLE_NAME = 'patreon_members' AND COLUMN_NAME IN ('pledge_start', 'not_paying', 'ended_by_patreon')))`
    );
    known = Boolean(rows && rows[0] && Number(rows[0].gift_columns) === 4);
  } catch (e) {
    console.warn("gifts: could not check for the gift columns:", e.message);
  }
  return known;
}

module.exports = { giftColumnsReady };
