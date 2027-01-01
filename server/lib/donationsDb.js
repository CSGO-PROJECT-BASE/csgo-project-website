"use strict";

// Data layer for the `donators` table (sql/migrations/donations.sql) - same
// write-pool-for-a-website-owned-table convention chatDb.js/profileDb.js
// already use, and the same local/remote dual mode every other *Db.js file
// here has (see deploy/DB-API-DEPLOY.md - DB_MODE=remote deployments go
// through the VPS's internal DB API instead of connecting to MySQL directly).
//
// A row is only ever written from server/routes/donations.js, and only after
// Square's own API response (or a signature-verified webhook) says what
// actually happened - nothing here ever trusts a value the browser supplied
// about whether a payment succeeded.

const { getPool, isConfigured } = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");
const donationsConfig = require("./donationsConfig");
const { computeRoleState, computeRoleHolders } = require("./supporterRoles");
// A day of Supporter for a social media post (18 Nov 2026) counts as a
// running Supporter membership - see socialRewardDb.js.
const socialRewardDb = require("./socialRewardDb");
// Memberships won in a cup, the Major or a giveaway (24 Dec 2026).
const giftsDb = require("./giftsDb");

const REMOTE_MODE = process.env.DB_MODE === "remote";

// ---------------------------------------------------------------------------
// Role columns (sql/migrations/supporter_roles.sql)
// ---------------------------------------------------------------------------
// donators.role/plan/subscription_id and donation_subscriptions.role only
// exist once that migration has been run. Until then payments must still go
// through, so every write checks first and leaves the columns out if they
// are missing. The answer is cached: "yes" for good, "no" for five minutes,
// so running the migration takes effect without restarting anything.
let roleColumnsKnown = false;
let roleColumnsCheckedAt = 0;
let warnedNoRoleColumns = false;

// Does the database have the columns for roles yet?
async function hasRoleColumns() {
  if (roleColumnsKnown) return true;
  if (Date.now() - roleColumnsCheckedAt < 5 * 60 * 1000 && roleColumnsCheckedAt !== 0) return false;
  roleColumnsCheckedAt = Date.now();
  try {
    const [rows] = await getPool().query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'donators' AND COLUMN_NAME IN ('role', 'plan', 'subscription_id')`
    );
    roleColumnsKnown = Number(rows[0].n) === 3;
  } catch (e) {
    console.warn("donationsDb: could not check for the role columns:", e.message);
    return false;
  }
  if (!roleColumnsKnown && !warnedNoRoleColumns) {
    warnedNoRoleColumns = true;
    console.warn(
      "donationsDb: sql/migrations/supporter_roles.sql has not been run - payments still work, but roles are not " +
        "being saved and the Discord bot and game servers cannot see them. Run that file on the database host."
    );
  }
  return roleColumnsKnown;
}

function requireRoleColumns(have) {
  if (!have) {
    const err = new Error("migration_needed: run sql/migrations/supporter_roles.sql");
    err.code = "MIGRATION_NEEDED";
    throw err;
  }
}

function cleanRole(role) {
  return typeof role === "string" && /^[a-z][a-z0-9-]{0,19}$/.test(role) ? role : null;
}

function cleanPlan(plan) {
  return plan === "lifetime" || plan === "upgrade" || plan === "monthly" ? plan : null;
}

// What happens to `status` when a payment that is already saved is written
// again (7 Oct 2026). A payment marked refunded or charged back ("disputed")
// keeps that mark. Before this, asking the site to take an old order again,
// or PayPal sending an old "payment completed" message a second time, wrote
// "paid" back over a chargeback and gave the memberships back. Only a dispute
// decided in our favour clears a chargeback now (updateStatusByPaymentId).
// A paid payment is also never put back to "pending" by a message that
// arrives late.
const STATUS_ON_DUPLICATE = `CASE
           WHEN status IN ('disputed', 'refunded') THEN status
           WHEN status = 'paid' AND VALUES(status) = 'pending' THEN status
           ELSE VALUES(status)
         END`;

// Inserts a brand-new payment attempt, or - keyed on the UNIQUE
// square_payment_id - updates the existing row in place if one already
// exists. The second case is what makes a Square webhook arriving for a
// payment this process already wrote (the normal case: server/routes/
// donations.js writes the row synchronously right after calling Square,
// which is almost always before any webhook fires) a plain, idempotent
// UPDATE rather than a duplicate INSERT - and equally, if a webhook somehow
// arrives first, this creates the row with the full details Square's webhook
// payload carries (it includes the same metadata/reference_id this site
// sent when creating the payment), so either ordering ends up in the same
// place.
async function upsertPayment({
  steamId,
  amount,
  currency,
  squarePaymentId,
  internalReference,
  status,
  isAnonymous,
  showAmount,
  role,
  plan,
  subscriptionId
}) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  if (!squarePaymentId) throw new Error("upsertPayment requires a squarePaymentId");
  const pool = getPool();
  const now = Math.floor(Date.now() / 1000);
  if (await hasRoleColumns()) {
    // role/plan/subscription_id are only ever filled in, never wiped: a
    // webhook for the same payment that doesn't know the role (older
    // metadata) must not blank out what the route already saved.
    await pool.query(
      `INSERT INTO donators
         (steam_id, amount, currency, role, plan, subscription_id, square_payment_id, internal_reference, status,
          is_anonymous, show_amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = ${STATUS_ON_DUPLICATE},
         amount = VALUES(amount),
         currency = VALUES(currency),
         role = COALESCE(role, VALUES(role)),
         plan = COALESCE(plan, VALUES(plan)),
         subscription_id = COALESCE(subscription_id, VALUES(subscription_id)),
         updated_at = VALUES(updated_at)`,
      [
        steamId,
        amount,
        currency,
        cleanRole(role),
        cleanPlan(plan),
        subscriptionId || null,
        squarePaymentId,
        internalReference,
        status,
        isAnonymous ? 1 : 0,
        showAmount ? 1 : 0,
        now,
        now
      ]
    );
    return;
  }
  await pool.query(
    `INSERT INTO donators
       (steam_id, amount, currency, square_payment_id, internal_reference, status, is_anonymous, show_amount, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = ${STATUS_ON_DUPLICATE},
       amount = VALUES(amount),
       currency = VALUES(currency),
       updated_at = VALUES(updated_at)`,
    [steamId, amount, currency, squarePaymentId, internalReference, status, isAnonymous ? 1 : 0, showAmount ? 1 : 0, now, now]
  );
}

// Refund/dispute webhook events (server/routes/donations.js) update an
// EXISTING row only - you can't refund or dispute a payment that was never
// created, so there is nothing to fabricate here if the row is missing (a
// webhook for a payment this site didn't create, which shouldn't happen but
// fails closed rather than inventing a row with an unknown steam_id/amount).
// Returns true if the payment exists (whether or not its status changed).
//
// Two changes are refused, and the row is left as it was (7 Oct 2026):
//   - "refunded" over "disputed". A dispute the buyer wins ends in a refund,
//     and that refund used to wipe the chargeback mark, so the player could
//     buy again as if nothing had happened.
//   - "paid" over anything except "disputed". The only thing that should put
//     a payment back to paid here is a dispute being decided in our favour;
//     it must never turn a refunded payment back into a paid one.
async function updateStatusByPaymentId(squarePaymentId, status) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const pool = getPool();
  const [result] = await pool.query(
    `UPDATE donators SET status = CASE
         WHEN ? = 'refunded' AND status = 'disputed' THEN status
         WHEN ? = 'paid' AND status <> 'disputed' THEN status
         ELSE ?
       END,
       updated_at = ?
     WHERE square_payment_id = ?`,
    [status, status, status, Math.floor(Date.now() / 1000), squarePaymentId]
  );
  return result.affectedRows > 0;
}

async function markDiscordNotified(internalReference) {
  if (!isConfigured()) return;
  const pool = getPool();
  await pool.query("UPDATE donators SET discord_notified_at = ? WHERE internal_reference = ? AND discord_notified_at IS NULL", [
    Math.floor(Date.now() / 1000),
    internalReference
  ]);
}

// Puts a payment back in the Discord bot's thank-you queue (server/scripts/
// resend-discord-thanks.js). Returns true if the payment exists and is paid.
async function requeueThanks(internalReference) {
  if (!isConfigured()) return false;
  const pool = getPool();
  const [result] = await pool.query(
    "UPDATE donators SET discord_notified_at = NULL WHERE internal_reference = ? AND status = 'paid'",
    [internalReference]
  );
  return result.affectedRows > 0;
}

// Finds a payment by its number.
async function findByReference(internalReference) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT CAST(steam_id AS CHAR) AS steam_id, amount, currency, status, is_anonymous, show_amount,
            internal_reference, discord_notified_at
     FROM donators WHERE internal_reference = ? LIMIT 1`,
    [internalReference]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    steamId: r.steam_id,
    amount: Number(r.amount),
    currency: r.currency,
    status: r.status,
    isAnonymous: Boolean(r.is_anonymous),
    showAmount: Boolean(r.show_amount),
    internalReference: r.internal_reference,
    discordNotified: r.discord_notified_at != null
  };
}

// Real (not fabricated) total for the Donations page's progress bar
// (server/routes/donations.js's GET /progress, js/donations.js) - the sum of
// every donation that actually completed, in the current calendar month.
// Only counts 'paid' - a pending/failed/refunded/disputed row never counted
// towards this in the first place (refunded/disputed only ever transitions
// FROM 'paid' via the webhook, so a refund correctly makes the total drop,
// same as it should).
async function getMonthlyTotal() {
  if (!isConfigured()) return 0;
  const pool = getPool();
  const now = new Date();
  const monthStart = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);
  const nextMonthStart = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000);
  const [rows] = await pool.query(
    "SELECT COALESCE(SUM(amount), 0) AS total FROM donators WHERE status = 'paid' AND created_at >= ? AND created_at < ?",
    [monthStart, nextMonthStart]
  );
  return Number(rows[0].total) || 0;
}

// ---------------------------------------------------------------------------
// donation_subscriptions (sql/migrations/donation_subscriptions.sql) - one
// row per Square Subscription a player has started from the Donations page.
// Written only after Square's own CreateSubscription response (or a signed
// webhook), same rule as donators above. Each month's actual charge lands in
// `donators` as its own row via the invoice.payment_made webhook (server/
// routes/donations.js), so getMonthlyTotal counts recurring money too.
// ---------------------------------------------------------------------------

// One membership from the database.
function mapSubscriptionRow(r) {
  return {
    id: Number(r.id),
    steamId: r.steam_id,
    squareSubscriptionId: r.square_subscription_id,
    squareCustomerId: r.square_customer_id,
    squareCardId: r.square_card_id,
    cardBrand: r.card_brand,
    cardLast4: r.card_last4,
    role: r.role || null,
    amount: Number(r.amount),
    currency: r.currency,
    status: r.status,
    startDate: r.start_date,
    canceledDate: r.canceled_date,
    chargedThroughDate: r.charged_through_date,
    isAnonymous: Boolean(r.is_anonymous),
    showAmount: Boolean(r.show_amount),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at)
  };
}

async function upsertSubscription({
  role,
  steamId,
  squareSubscriptionId,
  squareCustomerId,
  squareCardId,
  cardBrand,
  cardLast4,
  amount,
  currency,
  status,
  startDate,
  canceledDate,
  chargedThroughDate,
  isAnonymous,
  showAmount
}) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  if (!squareSubscriptionId) throw new Error("upsertSubscription requires a squareSubscriptionId");
  const pool = getPool();
  const now = Math.floor(Date.now() / 1000);
  const withRole = await hasRoleColumns();
  await pool.query(
    `INSERT INTO donation_subscriptions
       (steam_id, square_subscription_id, square_customer_id, square_card_id, card_brand, card_last4,
        amount, currency, status, start_date, canceled_date, charged_through_date,
        is_anonymous, show_amount, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status),
       canceled_date = VALUES(canceled_date),
       charged_through_date = VALUES(charged_through_date),
       updated_at = VALUES(updated_at)`,
    [
      steamId,
      squareSubscriptionId,
      squareCustomerId || null,
      squareCardId || null,
      cardBrand || null,
      cardLast4 || null,
      amount,
      currency,
      status,
      startDate || null,
      canceledDate || null,
      chargedThroughDate || null,
      isAnonymous ? 1 : 0,
      showAmount ? 1 : 0,
      now,
      now
    ]
  );
  // Kept as a separate statement so the insert above stays valid on a
  // database where sql/migrations/supporter_roles.sql hasn't been run yet.
  if (withRole && cleanRole(role)) {
    await pool.query(
      "UPDATE donation_subscriptions SET role = COALESCE(role, ?) WHERE square_subscription_id = ?",
      [cleanRole(role), squareSubscriptionId]
    );
  }
}

// Webhook-driven status sync (subscription.updated) - only ever updates a row
// this site created. Returns true if a row was actually updated.
async function updateSubscriptionStatus(squareSubscriptionId, { status, canceledDate, chargedThroughDate }) {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const pool = getPool();
  const [result] = await pool.query(
    `UPDATE donation_subscriptions
     SET status = ?, canceled_date = ?, charged_through_date = COALESCE(?, charged_through_date), updated_at = ?
     WHERE square_subscription_id = ?`,
    [status, canceledDate || null, chargedThroughDate || null, Math.floor(Date.now() / 1000), squareSubscriptionId]
  );
  return result.affectedRows > 0;
}

async function findSubscriptionBySquareId(squareSubscriptionId) {
  if (!isConfigured()) return null;
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT id, CAST(steam_id AS CHAR) AS steam_id, square_subscription_id, square_customer_id, square_card_id,
            card_brand, card_last4, amount, currency, status, start_date, canceled_date, charged_through_date,
            is_anonymous, show_amount, created_at, updated_at${(await hasRoleColumns()) ? ", role" : ""}
     FROM donation_subscriptions WHERE square_subscription_id = ? LIMIT 1`,
    [squareSubscriptionId]
  );
  return rows[0] ? mapSubscriptionRow(rows[0]) : null;
}

// Every subscription this player has ever started, newest first - the page
// shows active/pending-cancel ones with a Cancel button and past ones as
// history (js/donations.js).
async function listSubscriptionsBySteamId(steamId) {
  if (!isConfigured()) return [];
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT id, CAST(steam_id AS CHAR) AS steam_id, square_subscription_id, square_customer_id, square_card_id,
            card_brand, card_last4, amount, currency, status, start_date, canceled_date, charged_through_date,
            is_anonymous, show_amount, created_at, updated_at${(await hasRoleColumns()) ? ", role" : ""}
     FROM donation_subscriptions WHERE steam_id = ? ORDER BY created_at DESC LIMIT 50`,
    [steamId]
  );
  return rows.map(mapSubscriptionRow);
}

// A PayPal subscription the member cancelled stays "active" here, with
// canceled_date set to the last day they have paid for, so they keep what they
// paid for until then (as the terms promise). This turns those rows to
// "canceled" once that day has passed. `today` is "YYYY-MM-DD" in UK time.
// Run every half hour by server/routes/donations.js. Returns how many ended.
async function expireEndedSubscriptions(today) {
  if (!isConfigured()) return 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today))) throw new Error("expireEndedSubscriptions needs a YYYY-MM-DD date");
  const pool = getPool();
  const [result] = await pool.query(
    `UPDATE donation_subscriptions SET status = 'canceled', updated_at = ?
     WHERE status = 'active' AND canceled_date IS NOT NULL AND canceled_date < ?`,
    [Math.floor(Date.now() / 1000), today]
  );
  // Then start the gifts whose turn it is. Trouble there must not look like
  // trouble with paid memberships.
  try {
    await giftsDb.runGifts(today);
  } catch (e) {
    console.error("gifts: the half-hourly pass failed, trying again next time:", e.message);
  }
  return result.affectedRows || 0;
}

// ---------------------------------------------------------------------------
// Supporter roles (server/lib/supporterRoles.js holds the rules)
// ---------------------------------------------------------------------------

// Everything that decides one player's roles: their payments with a role or
// a chargeback, and their subscriptions with a role.
async function getRoleSummary(steamId) {
  if (!isConfigured()) return { chargeback: false, lifetimeRole: null, monthlyRole: null, role: null };
  const pool = getPool();
  const withRole = await hasRoleColumns();
  if (!withRole) {
    // Before the migration nothing has a role saved, but a chargeback still
    // counts - it blocks buying until it is sorted out.
    const [disputed] = await pool.query("SELECT 1 FROM donators WHERE steam_id = ? AND status = 'disputed' LIMIT 1", [steamId]);
    return { chargeback: disputed.length > 0, lifetimeRole: null, monthlyRole: null, role: null };
  }
  const [payments] = await pool.query(
    "SELECT role, plan, status FROM donators WHERE steam_id = ? AND (role IS NOT NULL OR status = 'disputed')",
    [steamId]
  );
  const [subscriptions] = await pool.query(
    "SELECT role, status FROM donation_subscriptions WHERE steam_id = ? AND role IS NOT NULL",
    [steamId]
  );
  const social = await socialRewardDb.activeMembershipRows(steamId);
  const state = computeRoleState({ payments, subscriptions: subscriptions.concat(social) }, donationsConfig.getConfig());
  // When the day of Supporter from a social post ends (0 when there is none
  // running). Only for showing; the role above already counts it.
  state.socialUntil = social.length && !state.chargeback ? await socialRewardDb.activeUntil(steamId) : 0;
  return state;
}

// Everyone who should wear a role right now - what the Discord bot syncs
// against. [{ steamId, role, lifetime }]
async function listRoleHolders() {
  if (!isConfigured()) return [];
  const pool = getPool();
  requireRoleColumns(await hasRoleColumns());
  const [payments] = await pool.query(
    `SELECT CAST(steam_id AS CHAR) AS steamId, role, plan, status FROM donators
     WHERE (role IS NOT NULL AND status = 'paid') OR status = 'disputed'`
  );
  const [subscriptions] = await pool.query(
    `SELECT CAST(steam_id AS CHAR) AS steamId, role, status, square_subscription_id LIKE 'gift:%' AS gift FROM donation_subscriptions
     WHERE role IS NOT NULL AND status = 'active'`
  );
  const social = await socialRewardDb.activeMembershipRows();
  const cfg = donationsConfig.getConfig();
  const holders = computeRoleHolders({ payments, subscriptions: subscriptions.concat(social) }, cfg);
  // gift: true when they would not have this level without a gift, so the bot
  // does not thank them for a payment (24 Dec 2026).
  const withoutGifts = new Map(
    computeRoleHolders({ payments, subscriptions: subscriptions.filter((s) => !Number(s.gift)).concat(social) }, cfg)
      .map((h) => [h.steamId, h.role])
  );
  return holders.map((h) => (withoutGifts.get(h.steamId) === h.role ? h : { ...h, gift: true }));
}

// Paid payments nobody has said thank you for yet - the Discord bot polls
// this every minute, posts each one, then calls markDiscordNotified. This is
// the only place thank-yous come from now: a payment that only turns paid
// later through a Square webhook is picked up the same way.
//
// A monthly charge after the first one for the same subscription comes back
// with post = false: the bot marks it done without posting, so a monthly
// Supporter is thanked once, not every month.
async function listPendingThanks(limit) {
  if (!isConfigured()) return [];
  const pool = getPool();
  requireRoleColumns(await hasRoleColumns());
  const max = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const [rows] = await pool.query(
    `SELECT d.id, CAST(d.steam_id AS CHAR) AS steam_id, d.amount, d.currency, d.role, d.plan, d.subscription_id,
            d.internal_reference, d.is_anonymous, d.show_amount, d.created_at,
            (d.plan = 'monthly' AND d.subscription_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM donators e
               WHERE e.subscription_id = d.subscription_id AND e.id < d.id AND e.status = 'paid'
             )) AS repeat_charge
     FROM donators d
     WHERE d.status = 'paid' AND d.discord_notified_at IS NULL
     ORDER BY d.id ASC
     LIMIT ?`,
    [max]
  );
  return rows.map((r) => ({
    internalReference: r.internal_reference,
    steamId: r.steam_id,
    amount: Number(r.amount),
    currency: r.currency,
    role: r.role || null,
    plan: r.plan || null,
    isAnonymous: Boolean(r.is_anonymous),
    showAmount: Boolean(r.show_amount),
    createdAt: Number(r.created_at),
    post: !Number(r.repeat_charge)
  }));
}

const localExports = {
  upsertPayment,
  updateStatusByPaymentId,
  markDiscordNotified,
  requeueThanks,
  findByReference,
  getMonthlyTotal,
  upsertSubscription,
  updateSubscriptionStatus,
  findSubscriptionBySquareId,
  listSubscriptionsBySteamId,
  expireEndedSubscriptions,
  getRoleSummary,
  listRoleHolders,
  listPendingThanks,
  hasRoleColumns
};

// In DB_MODE=remote, every export here proxies to the VPS's internal DB API
// instead of querying MySQL directly - see server/lib/dbApiClient.js. Also
// requires adding "donationsDb" to server/db-api/index.js's own MODULES/
// ALLOWLIST on the VPS side (already done - see that file).
module.exports = REMOTE_MODE
  ? makeRemoteProxy("donationsDb", localExports, [
      "upsertPayment",
      "updateStatusByPaymentId",
      "markDiscordNotified",
      "requeueThanks",
      "findByReference",
      "getMonthlyTotal",
      "upsertSubscription",
      "updateSubscriptionStatus",
      "findSubscriptionBySquareId",
      "listSubscriptionsBySteamId",
      "expireEndedSubscriptions",
      "getRoleSummary"
    ])
  : localExports;
