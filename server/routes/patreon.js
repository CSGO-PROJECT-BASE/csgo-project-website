"use strict";

// Patreon (18 Nov 2026). Mounted at /api/patreon.
//
//   GET  /status          what the Shop page shows: linked or not, which tier
//   GET  /join            the "Join on Patreon" buttons: links first if the
//                         player has not linked yet, then on to our Patreon page
//   GET  /link/start      sends a signed-in player to Patreon to sign in
//   GET  /link/callback   Patreon sends them back here; the accounts are linked
//   POST /unlink          undoes the link
//   POST /webhook         Patreon tells us a member joined, changed or left
//
// The webhook is the only route with no signed-in player behind it. It is
// trusted only when its signature matches the webhook secret, and it reads
// the raw request body for that, which is why this router has no shared body
// parser (the same arrangement as routes/donations.js).

const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");

const { requireAuthApi, requireWhitelistApi, requireAuth } = require("../lib/authMiddleware");
const patreon = require("../lib/patreon");
const patreonDb = require("../lib/patreonDb");
const patreonSync = require("../lib/patreonSync");

const router = express.Router();

const SHOP_PAGE = "/pages/shop.html";

const linkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.session.steamId
});

function backToShop(res, result) {
  res.redirect(`${SHOP_PAGE}?patreon=${encodeURIComponent(result)}`);
}

router.get("/status", requireAuthApi, requireWhitelistApi, async (req, res) => {
  try {
    const status = await patreonDb.getStatus(req.session.steamId);
    res.json({ ok: true, ready: patreon.isLinkConfigured(), pageUrl: patreon.getConfig().pageUrl, ...status });
  } catch (e) {
    console.error("patreon: failed to read a player's Patreon status:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

function startLink(req, res, then) {
  const state = crypto.randomBytes(24).toString("hex");
  req.session.patreonLinkState = state;
  req.session.patreonLinkThen = then === "join" ? "join" : "shop";
  req.session.save(() => res.redirect(patreon.buildAuthorizeUrl(state)));
}

router.get("/link/start", requireAuth, linkLimiter, (req, res) => {
  if (!patreon.isLinkConfigured()) return backToShop(res, "not_ready");
  startLink(req, res, "shop");
});

// "Join on Patreon". Signing in with Patreon BEFORE paying means that when
// Patreon tells us about the new member we already know which player it is,
// so the membership switches on at once. A player who has linked already, or
// a site where linking is not set up yet, goes straight to the Patreon page.
router.get("/join", requireAuth, linkLimiter, async (req, res) => {
  const pageUrl = patreon.getConfig().pageUrl;
  if (!patreon.isLinkConfigured()) return res.redirect(pageUrl);
  try {
    const status = await patreonDb.getStatus(req.session.steamId);
    if (status && status.linked) return res.redirect(pageUrl);
  } catch (e) {
    console.error("patreon: could not check the link before joining:", e.message);
  }
  startLink(req, res, "join");
});

router.get("/link/callback", requireAuth, linkLimiter, async (req, res) => {
  const expected = req.session.patreonLinkState;
  const then = req.session.patreonLinkThen;
  delete req.session.patreonLinkState;
  delete req.session.patreonLinkThen;
  const given = Buffer.from(String(req.query.state || ""), "utf8");
  const wanted = Buffer.from(String(expected || ""), "utf8");
  // The state proves this answer belongs to the sign-in THIS browser started.
  // Compared as bytes: a state with a non-English letter in it has the same
  // number of letters but more bytes, and timingSafeEqual throws on that,
  // which left the page loading forever (25 Nov 2026).
  if (!expected || given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) {
    return backToShop(res, "expired");
  }
  if (req.query.error || !req.query.code) return backToShop(res, "cancelled");
  try {
    const token = await patreon.exchangeCode(String(req.query.code));
    const identity = await patreon.fetchIdentity(token, patreonSync.knownCampaignId());
    await patreonDb.linkAccount({ steamId: req.session.steamId, patreonUserId: identity.patreonUserId });
    // What Patreon says right now, so a membership bought before linking
    // switches on at once instead of waiting for the next webhook.
    const member = identity.member || { patreonUserId: identity.patreonUserId, role: null };
    await patreonDb.saveMember({ ...member, patreonUserId: identity.patreonUserId, fullName: identity.fullName });
    // Came from a "Join on Patreon" button and holds nothing yet: on to the
    // Patreon page to pick a tier.
    if (then === "join" && !(identity.member && identity.member.role)) return res.redirect(patreon.getConfig().pageUrl);
    backToShop(res, "linked");
  } catch (e) {
    console.error("patreon: linking a Patreon account failed:", e.message);
    backToShop(res, "failed");
  }
});

router.post("/unlink", requireAuthApi, requireWhitelistApi, linkLimiter, async (req, res) => {
  try {
    await patreonDb.unlinkAccount(req.session.steamId);
    res.json({ ok: true });
  } catch (e) {
    console.error("patreon: unlinking a Patreon account failed:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

router.post("/webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  const cfg = patreon.getConfig();
  if (!cfg.webhookSecret) {
    console.error("patreon: a webhook arrived but PATREON_WEBHOOK_SECRET is not set. Nothing was changed.");
    return res.status(503).json({ ok: false, error: "not_configured" });
  }
  if (!patreon.verifyWebhookSignature(req.body, req.get("X-Patreon-Signature"), cfg.webhookSecret)) {
    return res.status(401).json({ ok: false, error: "bad_signature" });
  }
  let payload;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.status(400).json({ ok: false, error: "bad_json" });
  }
  const event = String(req.get("X-Patreon-Event") || "");
  const member = patreon.parseWebhookMember(payload);
  // Something other than a member (or another campaign's): thanked and ignored,
  // so Patreon does not keep sending it again.
  const ourCampaign = patreonSync.knownCampaignId();
  if (!member || (ourCampaign && member.campaignId && member.campaignId !== ourCampaign)) {
    return res.json({ ok: true, ignored: true });
  }
  // A member who has been deleted holds nothing, whatever the body still lists.
  if (event === "members:delete") member.role = null;
  try {
    const result = await patreonDb.saveMember(member);
    console.log(`patreon: ${event || "webhook"} for patron ${member.patreonUserId}: ${result.role || "no tier"}${result.steamId ? "" : " (not linked to a player yet)"}`);
    // Something changed on Patreon: pull the whole list shortly as well, so
    // anything an earlier lost message left wrong is put right too.
    patreonSync.requestSoon();
    res.json({ ok: true });
  } catch (e) {
    // A 5xx makes Patreon try again later, which is what we want here.
    console.error("patreon: saving a webhook failed:", e.message);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

module.exports = router;
