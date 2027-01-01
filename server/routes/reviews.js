"use strict";

// Reviews (2 Nov 2026). Public, no sign-in needed: the home page and
// /reviews.html are public pages.
//
//   GET /api/reviews/summary
//     The star rating for the home page, /reviews.html and the Discord bot's
//     review score channel. Our own reviews (left in Discord) and our
//     Trustpilot reviews are added together, each review counting once:
//       (stars from our reviews + Trustpilot average x Trustpilot reviews)
//       divided by (our reviews + Trustpilot reviews)
//     -> { average, count, ours: {...}, trustpilot: {...} | null,
//          support: {...} | null }
//     average is out of 5 with one decimal place, or null when there are no
//     reviews anywhere yet.
//     support (17 Dec 2026) is how players rate our Discord support tickets:
//     { average, count, breakdown, happyShare }, or null before the first
//     rating. It is shown beside the reviews but NOT added into average,
//     because a review is about the game and this is about how a ticket went.
//
//   GET /api/reviews?page=1
//     The reviews left in Discord, newest first, ten to a page.

const express = require("express");
const reviewsDb = require("../lib/reviewsDb");
const trustpilot = require("../lib/trustpilot");
const supportRating = require("../lib/supportRating");

const router = express.Router();

function oneDecimal(n) {
  return n === null || n === undefined ? null : Math.round(n * 10) / 10;
}

function combine(ours, tp) {
  const ourCount = ours ? ours.count : 0;
  const ourSum = ours ? ours.sum : 0;
  const tpCount = tp ? tp.count : 0;
  const tpSum = tp ? tp.average * tp.count : 0;
  const count = ourCount + tpCount;
  return { count, average: count ? oneDecimal((ourSum + tpSum) / count) : null };
}

// The support rating as the page shows it. happyShare is the share of
// ratings with 4 or 5 stars, as a whole percentage (null without the star
// counts).
function supportPart(support) {
  if (!support || !support.count) return null;
  const b = support.breakdown;
  return {
    average: oneDecimal(support.average),
    count: support.count,
    breakdown: b || null,
    happyShare: b ? Math.round(((b[4] + b[5]) / support.count) * 100) : null
  };
}

// The numbers at the top of the reviews.
async function buildSummary() {
  const [ours, tp, support] = await Promise.all([
    reviewsDb.getOwnSummary().catch((e) => {
      console.error("reviews: could not read our own reviews:", e.message);
      return null;
    }),
    trustpilot.getTrustpilot(),
    Promise.resolve()
      .then(() => supportRating.getSupportRating())
      .catch((e) => {
        console.error("reviews: could not read the support rating:", e.message);
        return null;
      })
  ]);
  const total = combine(ours, tp);
  return {
    average: total.average,
    count: total.count,
    ours: ours
      ? { average: oneDecimal(ours.average), count: ours.count, breakdown: ours.breakdown }
      : { average: null, count: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, unavailable: true },
    trustpilot: tp
      ? {
          average: oneDecimal(tp.average),
          trustScore: oneDecimal(tp.trustScore),
          count: tp.count,
          // Where the numbers came from and when (2 Dec 2026), so it is easy to
          // see whether the live read is working: "trustpilot" or "trustpilot
          // via the VPS" means live, "hand-kept file" or "settings" means not.
          source: tp.source,
          readAt: tp.readAt,
          url: tp.url,
          reviewUrl: tp.reviewUrl
        }
      : null,
    support: supportPart(support)
  };
}

router.get("/summary", async (req, res) => {
  try {
    const summary = await buildSummary();
    res.set("Cache-Control", "public, max-age=300");
    res.json(summary);
  } catch (e) {
    console.error("reviews: summary failed:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/", async (req, res) => {
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 1000);
  try {
    const result = await reviewsDb.listReviews(page, 10);
    res.set("Cache-Control", "public, max-age=60");
    res.json(result);
  } catch (e) {
    console.error("reviews: list failed:", e.message);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
module.exports.combine = combine;
module.exports.buildSummary = buildSummary;
module.exports.supportPart = supportPart;
