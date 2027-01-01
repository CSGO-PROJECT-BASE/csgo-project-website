"use strict";

// Reviews (2 Nov 2026): reading our Trustpilot score, adding it to the
// Discord reviews, and tidying a review before it is saved.

const test = require("node:test");
const assert = require("node:assert/strict");

for (const key of ["WRITE_DB_HOST", "WRITE_DB_USER", "WRITE_DB_NAME", "DB_MODE"]) process.env[key] = "";

const trustpilot = require("../server/lib/trustpilot");
const reviewsDb = require("../server/lib/reviewsDb");
const reviewsRoute = require("../server/routes/reviews");

// Keep the Trustpilot files these tests write out of the real server/data
// folder (2 Dec 2026).
const tpOs = require("os");
const tpFs = require("fs");
const tpPath = require("path");
const TP_DIR = tpFs.mkdtempSync(tpPath.join(tpOs.tmpdir(), "cs-trustpilot-"));
const TP_LAST_READ = tpPath.join(TP_DIR, "last-read.json");
const TP_HAND_KEPT = tpPath.join(TP_DIR, "hand-kept.json");
function freshTrustpilot(handKept) {
  trustpilot.resetForTests();
  tpFs.rmSync(TP_LAST_READ, { force: true });
  if (handKept) tpFs.writeFileSync(TP_HAND_KEPT, JSON.stringify(handKept));
  else tpFs.rmSync(TP_HAND_KEPT, { force: true });
  trustpilot.useFilesForTests({ handKept: TP_HAND_KEPT, lastRead: TP_LAST_READ });
}
const OLD_HAND_KEPT = { checked: "2026-11-02", stars: { five: 4, four: 1, three: 0, two: 1, one: 0 }, trustScore: 3.9 };
const noVps = async () => {
  throw new Error("no VPS in tests");
};

test("parsePage uses the star counts when the page has them", () => {
  const html =
    '<script>{"businessUnit":{"trustScore":3.9,"numberOfReviews":6},' +
    '"ratings":{"one":0,"two":1,"three":0,"four":1,"five":4}}</script>';
  const out = trustpilot.parsePage(html);
  assert.equal(out.count, 6);
  assert.equal(out.trustScore, 3.9);
  assert.equal(Math.round(out.average * 100) / 100, 4.33);
});

test("parsePage falls back to the search engine block", () => {
  const html =
    '<script type="application/ld+json">{"@type":"LocalBusiness","aggregateRating":' +
    '{"@type":"AggregateRating","bestRating":"5","worstRating":"1","ratingValue":"3.9","reviewCount":"6"}}</script>';
  const out = trustpilot.parsePage(html);
  assert.deepEqual(out, { average: 3.9, trustScore: 3.9, count: 6 });
});

test("parsePage falls back to the page title and description", () => {
  const html =
    '<meta property="og:title" content="CS:GO Project is rated &quot;Great&quot; with 3.9 / 5 on Trustpilot">' +
    '<meta name="description" content="Check out what 6 people have written so far">';
  const out = trustpilot.parsePage(html);
  assert.deepEqual(out, { average: 3.9, trustScore: 3.9, count: 6 });
});

test("parsePage gives up on a page with no score", () => {
  assert.equal(trustpilot.parsePage("<html>are you human?</html>"), null);
  assert.equal(trustpilot.parsePage('"trustScore":9.5,"numberOfReviews":3'), null);
});

test("getTrustpilot keeps going with the .env numbers when Trustpilot can't be read", async () => {
  freshTrustpilot(null);
  process.env.TRUSTPILOT_RATING = "3.9";
  process.env.TRUSTPILOT_REVIEWS = "6";
  const failing = async () => ({ ok: false, status: 403, text: async () => "" });
  const out = await trustpilot.getTrustpilot({ fetchImpl: failing, vpsImpl: noVps });
  assert.equal(out.average, 3.9);
  assert.equal(out.count, 6);
  assert.ok(out.url.includes("trustpilot"));
  assert.ok(out.reviewUrl.includes("/evaluate/"));
  delete process.env.TRUSTPILOT_RATING;
  delete process.env.TRUSTPILOT_REVIEWS;
  trustpilot.resetForTests();
});

test("when Trustpilot can't be read and .env has nothing, the saved star counts are used", async () => {
  freshTrustpilot(OLD_HAND_KEPT);
  delete process.env.TRUSTPILOT_RATING;
  delete process.env.TRUSTPILOT_REVIEWS;
  const failing = async () => ({ ok: false, status: 403, text: async () => "" });
  const out = await trustpilot.getTrustpilot({ fetchImpl: failing, vpsImpl: noVps });
  assert.equal(out.source, "hand-kept file");
  assert.equal(out.count, 6);
  assert.equal(Math.round(out.average * 100) / 100, 4.33); // four 5s, a 4 and a 2
  assert.equal(out.trustScore, 3.9);
  trustpilot.resetForTests();
});

test("a broken saved file is ignored, not a crash", () => {
  const os = require("os");
  const fs = require("fs");
  const path = require("path");
  const file = path.join(os.tmpdir(), "cs-trustpilot-test.json");
  fs.writeFileSync(file, '{"stars":{"five":"lots"}}');
  assert.equal(trustpilot.fromFile(file), null);
  fs.writeFileSync(file, "not json");
  assert.equal(trustpilot.fromFile(file), null);
  assert.equal(trustpilot.fromFile(path.join(os.tmpdir(), "no-such-file.json")), null);
});

test("getTrustpilot reads the page once and keeps the numbers", async () => {
  freshTrustpilot(null);
  let calls = 0;
  const page = async () => {
    calls += 1;
    return { ok: true, status: 200, text: async () => '"trustScore":4.2,"numberOfReviews":10' };
  };
  const first = await trustpilot.getTrustpilot({ fetchImpl: page });
  const second = await trustpilot.getTrustpilot({ fetchImpl: page });
  assert.equal(first.average, 4.2);
  assert.equal(second.count, 10);
  assert.equal(calls, 1);
  trustpilot.resetForTests();
});

test("the real hand-kept file is readable and adds up", () => {
  const real = trustpilot.fromFile(tpPath.join(__dirname, "..", "server", "data", "trustpilot.json"));
  assert.ok(real);
  assert.ok(real.count >= 1);
  assert.ok(real.readAt > 0, "trustpilot.json needs a checked date");
});

test("when Trustpilot turns this server away, the VPS reads it instead", async () => {
  freshTrustpilot(OLD_HAND_KEPT);
  const failing = async () => ({ ok: false, status: 403, text: async () => "" });
  const vps = async () => ({ average: 3.67, trustScore: 3.6, count: 12 });
  const out = await trustpilot.getTrustpilot({ fetchImpl: failing, vpsImpl: vps });
  // The hand-kept file answers straight away; the VPS read lands just after.
  await new Promise((r) => setTimeout(r, 20));
  const next = await trustpilot.getTrustpilot({ fetchImpl: failing, vpsImpl: vps });
  assert.ok(out);
  assert.equal(next.count, 12);
  assert.equal(next.trustScore, 3.6);
  assert.equal(next.source, "trustpilot via the VPS");
  assert.ok(Date.parse(next.readAt) > Date.now() - 60000);
  trustpilot.resetForTests();
});

test("a good read is saved and used again after a restart", async () => {
  freshTrustpilot(OLD_HAND_KEPT);
  const page = async () => ({ ok: true, status: 200, text: async () => '"trustScore":3.6,"numberOfReviews":12' });
  await trustpilot.getTrustpilot({ fetchImpl: page, vpsImpl: noVps });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(tpFs.existsSync(TP_LAST_READ));
  trustpilot.resetForTests(); // a restart: nothing in memory
  let calls = 0;
  const counting = async () => {
    calls += 1;
    return { ok: false, status: 403, text: async () => "" };
  };
  const out = await trustpilot.getTrustpilot({ fetchImpl: counting, vpsImpl: noVps });
  assert.equal(out.count, 12);
  assert.equal(out.source, "trustpilot");
  assert.equal(calls, 0, "a read from a minute ago is still fresh");
  trustpilot.resetForTests();
});

test("a hand-kept file checked after the last good read wins", async () => {
  freshTrustpilot({ checked: "2099-01-01", stars: { five: 9, four: 0, three: 0, two: 0, one: 0 }, trustScore: 4.8 });
  tpFs.writeFileSync(
    TP_LAST_READ,
    JSON.stringify({ average: 4, trustScore: 4, count: 3, source: "trustpilot", readAt: new Date().toISOString() })
  );
  const out = await trustpilot.getTrustpilot({ fetchImpl: async () => ({ ok: false, status: 403 }), vpsImpl: noVps });
  assert.equal(out.count, 9);
  assert.equal(out.source, "hand-kept file");
  trustpilot.resetForTests();
});

test("the VPS end reads the page itself", () => {
  assert.equal(typeof trustpilot.readLive, "function");
});

test("combine counts every review once", () => {
  // 8 Discord reviews adding up to 37 stars, and 6 Trustpilot reviews averaging 4.33.
  const out = reviewsRoute.combine({ count: 8, sum: 37 }, { count: 6, average: 26 / 6 });
  assert.equal(out.count, 14);
  assert.equal(out.average, 4.5); // (37 + 26) / 14 = 4.5
  assert.deepEqual(reviewsRoute.combine({ count: 0, sum: 0 }, null), { count: 0, average: null });
  assert.equal(reviewsRoute.combine(null, { count: 6, average: 3.9 }).average, 3.9);
});

test("cleanReview tidies the words and keeps the checks", () => {
  const out = reviewsDb.cleanReview({
    discordId: "123456789012345678",
    steamId: "76561198000000001",
    stars: 4,
    name: "  Gary‮  ",
    text: "Good fun\r\n\r\n\r\n\r\nwould play again\u0007"
  });
  assert.equal(out.name, "Gary");
  assert.equal(out.text, "Good fun\n\nwould play again");
  assert.equal(out.held, false);
  assert.throws(() => reviewsDb.cleanReview({ discordId: "123456789012345678", stars: 3, name: "x".repeat(5), steamId: "1" }));
  assert.equal(reviewsDb.cleanReview({ discordId: "123456789012345678", stars: 5, name: "A", text: "y".repeat(2000) }).text.length, 1000);
});

test("with no database the site still answers with an empty list and summary", async () => {
  assert.deepEqual(await reviewsDb.listReviews(1), { reviews: [], total: 0, page: 1, pages: 0 });
  const summary = await reviewsDb.getOwnSummary();
  assert.equal(summary.count, 0);
  assert.equal(summary.average, null);
});

// Our Discord support rating (17 Dec 2026).
const supportRating = require("../server/lib/supportRating");
const SUPPORT_FILE = tpPath.join(TP_DIR, "support-rating.json");

test("support rating: the bot's totals are saved and read back", () => {
  supportRating.useFileForTests(SUPPORT_FILE);
  tpFs.rmSync(SUPPORT_FILE, { force: true });
  assert.equal(supportRating.getSupportRating(), null, "nothing before the first rating");
  const saved = supportRating.saveSupportRating({ count: 5, sum: 22, breakdown: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 3 } });
  assert.equal(saved.count, 5);
  assert.equal(saved.average, 4.4);
  const back = supportRating.getSupportRating();
  assert.equal(back.count, 5);
  assert.equal(back.average, 4.4);
  assert.deepEqual(back.breakdown, { 1: 0, 2: 0, 3: 1, 4: 1, 5: 3 });
  assert.match(back.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  // The bot's file uses "4" not 4 for the star counts.
  supportRating.saveSupportRating({ count: 2, sum: 9, breakdown: { "4": 1, "5": 1 } });
  assert.deepEqual(supportRating.getSupportRating().breakdown, { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 });
});

test("support rating: star counts that don't add up are dropped, the totals still count", () => {
  supportRating.useFileForTests(SUPPORT_FILE);
  supportRating.saveSupportRating({ count: 4, sum: 18, breakdown: { 5: 2 } });
  const back = supportRating.getSupportRating();
  assert.equal(back.count, 4);
  assert.equal(back.average, 4.5);
  assert.equal(back.breakdown, null);
});

test("support rating: refuses totals that can't be right", () => {
  for (const bad of [
    null,
    "5",
    { count: -1, sum: 0 },
    { count: 2, sum: 1 },
    { count: 2, sum: 11 },
    { count: 1.5, sum: 5 },
    { count: 0, sum: 3 },
    { count: 1, sum: 5, breakdown: { 5: -1 } }
  ]) {
    assert.throws(() => supportRating.cleanSupport(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
});

test("support rating: a broken file is ignored, not a crash", () => {
  supportRating.useFileForTests(SUPPORT_FILE);
  tpFs.writeFileSync(SUPPORT_FILE, "{ not json");
  assert.equal(supportRating.getSupportRating(), null);
  tpFs.writeFileSync(SUPPORT_FILE, JSON.stringify({ count: 3, sum: 99 }));
  assert.equal(supportRating.getSupportRating(), null);
});

test("support rating: the summary shows it on its own and keeps it out of the review score", async () => {
  freshTrustpilot(OLD_HAND_KEPT);
  // One failed read first, so the summary doesn't try the real Trustpilot.
  await trustpilot.getTrustpilot({
    fetchImpl: async () => {
      throw new Error("no network in tests");
    },
    vpsImpl: noVps
  });
  supportRating.useFileForTests(SUPPORT_FILE);
  supportRating.saveSupportRating({ count: 4, sum: 15, breakdown: { 1: 1, 3: 0, 4: 1, 5: 2 } });
  const summary = await reviewsRoute.buildSummary();
  assert.deepEqual(summary.support, {
    average: 3.8,
    count: 4,
    breakdown: { 1: 1, 2: 0, 3: 0, 4: 1, 5: 2 },
    happyShare: 75
  });
  // The review score is only the Discord reviews and Trustpilot.
  assert.equal(summary.count, (summary.ours.count || 0) + (summary.trustpilot ? summary.trustpilot.count : 0));
  tpFs.rmSync(SUPPORT_FILE, { force: true });
  assert.equal((await reviewsRoute.buildSummary()).support, null);
});
