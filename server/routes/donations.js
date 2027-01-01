"use strict";

// What the website says about memberships (/api/donations): the monthly total,
// the signed-in player's roles, and their own monthly memberships.
//
// 19 Dec 2026: PayPal and Square were taken out. Patreon is the only way to
// pay (routes/patreon.js), so nothing here takes, refunds or cancels a payment
// and no payment company sends messages here. Payments taken before then stay
// in the database and the memberships they gave still count.

const express = require("express");

const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");
const donationsDb = require("../lib/donationsDb");
const donationsConfig = require("../lib/donationsConfig");
const { findTier, tierForAmount } = require("../lib/donationValidation");
const { quoteLifetime, ukDate } = require("../lib/supporterRoles");

const router = express.Router();

// The real total for this calendar month, never made up. Behind the same
// sign-in as every other route here.
router.get("/progress", requireAuthApi, requireWhitelistApi, async (req, res) => {
  try {
    const cfg = donationsConfig.getConfig();
    const total = await donationsDb.getMonthlyTotal();
    res.json({ ok: true, total, goal: cfg.monthlyGoal, currency: cfg.currency });
  } catch (e) {
    console.error("donations: failed to load monthly progress:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

// What the signed-in player already has (js/shop.js shows it), and what each
// lifetime role would cost them. Lifetime roles are no longer sold.
router.get("/my-roles", requireAuthApi, requireWhitelistApi, async (req, res) => {
  try {
    const cfg = donationsConfig.getConfig();
    const summary = await donationsDb.getRoleSummary(req.session.steamId);
    const lifetimePrices = {};
    for (const tier of cfg.tiers) {
      const quote = quoteLifetime(summary, tier.id, cfg);
      lifetimePrices[tier.id] = quote.ok
        ? { amount: quote.amount, plan: quote.plan, fromRole: quote.fromRole }
        : { error: quote.error };
    }
    res.json({
      ok: true,
      role: summary.role,
      lifetimeRole: summary.lifetimeRole,
      monthlyRole: summary.monthlyRole,
      chargeback: summary.chargeback,
      lifetimePrices
    });
  } catch (e) {
    console.error("donations: failed to load the player's roles:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

// The role name comes from the saved role; a row saved before roles were
// recorded falls back to matching its amount against today's prices, for
// the label only.
function publicSubscription(sub) {
  const cfg = donationsConfig.getConfig();
  const tier = (sub.role && findTier(sub.role, cfg)) || tierForAmount(sub.amount, "monthly", cfg);
  return {
    id: sub.squareSubscriptionId,
    role: tier ? tier.name : null,
    amount: sub.amount,
    currency: sub.currency,
    status: sub.status,
    startDate: sub.startDate,
    canceledDate: sub.canceledDate,
    chargedThroughDate: sub.chargedThroughDate,
    cardBrand: sub.cardBrand,
    cardLast4: sub.cardLast4,
    createdAt: sub.createdAt
  };
}

// The signed-in player's own subscriptions only - keyed on the session's
// steamId, so there is no way to list anyone else's.
router.get("/subscriptions", requireAuthApi, requireWhitelistApi, async (req, res) => {
  try {
    const subs = await donationsDb.listSubscriptionsBySteamId(req.session.steamId);
    res.json({ ok: true, subscriptions: subs.map(publicSubscription) });
  } catch (e) {
    console.error("donations: failed to list subscriptions:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

// Nothing can be cancelled from this site: a patron cancels on Patreon, and
// Patreon then tells us (routes/patreon.js).
router.post("/subscriptions/:id/cancel", requireAuthApi, requireWhitelistApi, (req, res) => {
  if (String(req.params.id).trim().startsWith("patreon:")) {
    return res.status(409).json({ ok: false, error: "cancel_on_patreon", message: "This membership comes from Patreon. Cancel it on Patreon and it switches off here by itself." });
  }
  res.status(410).json({ ok: false, error: "payments_closed", message: "Memberships are on Patreon now. If you need help with an older payment, open a ticket in our Discord." });
});

// Ends cancelled monthly memberships once the month they paid for is over
// (the member keeps what they paid for until then). Still needed after PayPal
// and Square were taken out: memberships cancelled before that end here. Every
// half hour, and never keeps the server alive on its own.
async function endFinishedSubscriptions() {
  try {
    const ended = await donationsDb.expireEndedSubscriptions(ukDate());
    if (ended) console.log(`donations: ${ended} cancelled monthly membership(s) reached the end of their paid month.`);
  } catch (e) {
    console.error("donations: could not end finished monthly memberships:", e.message);
  }
}
if (process.env.NODE_ENV !== "test") {
  setTimeout(endFinishedSubscriptions, 60 * 1000).unref();
  setInterval(endFinishedSubscriptions, 30 * 60 * 1000).unref();
}

module.exports = router;
