"use strict";

// Writes the Discord thank-you message for a payment. It does NOT post it.
//
// HOW THANK-YOUS WORK NOW (23 September 2026)
// The website used to post the thank-you itself, first through the Discord
// bot's HTTP relay (cogs/donations_api.py) and from 4 September through a
// Discord webhook (DISCORD_DONATIONS_WEBHOOK_URL). Neither ever reliably
// posted anything: the webhook address was never set on the live site, the
// post was tried only in the few seconds after the payment, and a payment
// that turned paid later through a Square webhook was never announced at all.
//
// Now every paid payment waits in the database (donators.discord_notified_at
// is NULL) until the Discord bot picks it up. The bot's supporter_roles cog
// asks the internal DB API for waiting thank-yous every minute
// (server/db-api/index.js, POST /bot/rpc -> supporter.listPendingThanks),
// posts each one, and marks it done. If the bot is offline for an hour,
// the thank-yous go out when it is back. Nothing on the website needs a
// Discord address or token any more.
//
// This module only turns a waiting payment into the sentence to post, using
// the templates in server/data/donations-config.json.

const donationsConfig = require("./donationsConfig");
const steamApi = require("./steamApi");

function formatAmount(amount, currency) {
  // Intl.NumberFormat needs a real ISO currency code - "GBP"/en-GB matches the
  // rest of the site. Falls back to a plain "X.XX CUR" for anything unknown.
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(amount);
  } catch {
    return `${Number(amount).toFixed(2)} ${currency}`;
  }
}

function roleName(roleId, cfg) {
  const tier = (cfg.tiers || []).find((t) => t.id === roleId);
  return tier ? tier.name : "supporter";
}

// plan: "lifetime" | "upgrade" | "monthly" | null (a plain donation from
// before roles existed, which uses the lifetime wording).
function renderMessage({ donorName, role, plan, amount, currency, showAmount }) {
  const cfg = donationsConfig.getConfig();
  let template;
  if (plan === "monthly") {
    template = showAmount ? cfg.discordSubscriptionTemplate : cfg.discordSubscriptionTemplateNoAmount;
  } else if (plan === "upgrade") {
    template = showAmount ? cfg.discordUpgradeTemplate : cfg.discordUpgradeTemplateNoAmount;
  } else {
    template = showAmount ? cfg.discordMessageTemplate : cfg.discordMessageTemplateNoAmount;
  }
  return String(template)
    .replace(/{donorName}/g, donorName)
    .replace(/{role}/g, roleName(role, cfg))
    .replace(/{amount}/g, showAmount ? formatAmount(amount, currency) : "");
}

// The name shown in the thank-you: the config's anonymous name, or the
// player's Steam name. Never throws - a Steam outage just gives "A player".
async function resolveDonorName(steamId, isAnonymous) {
  const cfg = donationsConfig.getConfig();
  if (isAnonymous) return cfg.discordAnonymousName;
  try {
    const summary = await steamApi.getPlayerSummary(steamId);
    return summary.personaName || "A player";
  } catch (e) {
    console.warn("discordDonationNotifier: Steam name lookup failed, using 'A player':", e.message);
    return "A player";
  }
}

// A waiting payment (donationsDb.listPendingThanks) -> the message to post.
async function buildThanks(row) {
  const donorName = await resolveDonorName(row.steamId, row.isAnonymous);
  return renderMessage({
    donorName,
    role: row.role,
    plan: row.plan,
    amount: row.amount,
    currency: row.currency,
    showAmount: row.showAmount
  });
}

module.exports = { renderMessage, resolveDonorName, buildThanks, formatAmount };
