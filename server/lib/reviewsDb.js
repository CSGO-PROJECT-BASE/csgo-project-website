"use strict";

// Player reviews (2 Nov 2026, sql/migrations/reviews.sql).
//
// Players leave a review from the "leave-feedback" channel in our Discord.
// The Discord bot sends it to the internal DB API (server/db-api/index.js,
// POST /bot/rpc -> saveReview), which saves it here. The website then shows
// the reviews on /reviews.html and the average on the home page, mixed with
// our Trustpilot score (server/lib/trustpilot.js, server/routes/reviews.js).
//
// One review per Discord account. Leaving another one replaces the old one.
//
// The "hidden" column:
//   0  shown on the website
//   1  hidden by staff (the "Hide from website" button in Discord). It stays
//      hidden even if the player edits their review, until staff show it again.
//   2  held back because it had a word from the bot's banned word list.
//      Staff see it in Discord and can show it if it is fine.
// Hidden reviews are left out of the list AND the average.

const { getPool, isConfigured } = require("./writeDb");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";

const MAX_NAME = 40;
const MAX_TEXT = 1000;
const PAGE_SIZE_MAX = 50;

let warnedNoTable = false;

function noTable(e) {
  return e && (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146);
}

function migrationNeeded() {
  const err = new Error("migration_needed: run sql/migrations/reviews.sql");
  err.code = "MIGRATION_NEEDED";
  err.migration = "sql/migrations/reviews.sql";
  return err;
}

function warnNoTable() {
  if (warnedNoTable) return;
  warnedNoTable = true;
  console.warn(
    "reviewsDb: the website_reviews table is missing. Run sql/migrations/reviews.sql on the database host. " +
      "Until then the site shows the Trustpilot score only."
  );
}

// Plain text only: no control characters, and squashed so a review can't be
// a wall of blank lines. Line breaks are kept (at most two in a row).
// Characters that are dropped: control characters (except a line break),
// and the invisible ones that can flip text backwards or hide words.
function droppedChar(code) {
  return (
    (code < 32 && code !== 10) ||
    code === 127 ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function cleanText(value, max) {
  const text = String(value == null ? "" : value).replace(/\r\n?/g, "\n");
  let out = "";
  for (const ch of text) {
    if (!droppedChar(ch.codePointAt(0))) out += ch;
  }
  return out.replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

function isId(value) {
  return typeof value === "string" && /^[0-9]{5,20}$/.test(value);
}

// Checks and tidies what the bot sent. Throws with status 400 on anything
// that isn't a proper review, so the DB API answers bad_request.
function cleanReview(review) {
  const bad = (why) => {
    const err = new Error(`bad review: ${why}`);
    err.status = 400;
    return err;
  };
  if (!review || typeof review !== "object") throw bad("not an object");
  const discordId = String(review.discordId || "");
  if (!isId(discordId)) throw bad("discordId");
  const steamId = review.steamId == null || review.steamId === "" ? null : String(review.steamId);
  if (steamId !== null && !/^7656119[0-9]{10}$/.test(steamId)) throw bad("steamId");
  const stars = Number(review.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw bad("stars");
  const name = cleanText(review.name, MAX_NAME).replace(/\n/g, " ");
  if (!name) throw bad("name");
  const text = cleanText(review.text, MAX_TEXT);
  const held = review.held === true;
  return { discordId, steamId, stars, name, text, held };
}

// Saves (or replaces) one player's review.
// -> { id, created, hidden }
async function saveReview(review) {
  const r = cleanReview(review);
  if (!isConfigured()) throw new Error("Write DB is not configured");
  const now = Math.floor(Date.now() / 1000);
  const hidden = r.held ? 2 : 0;
  try {
    const pool = getPool();
    const [before] = await pool.query("SELECT id FROM website_reviews WHERE discord_id = ?", [r.discordId]);
    await pool.query(
      `INSERT INTO website_reviews (discord_id, steam_id, display_name, stars, body, hidden, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         steam_id = VALUES(steam_id),
         display_name = VALUES(display_name),
         stars = VALUES(stars),
         body = VALUES(body),
         hidden = IF(hidden = 1, 1, VALUES(hidden)),
         updated_at = VALUES(updated_at)`,
      [r.discordId, r.steamId, r.name, r.stars, r.text, hidden, now, now]
    );
    const [rows] = await pool.query("SELECT id, hidden FROM website_reviews WHERE discord_id = ?", [r.discordId]);
    return { id: Number(rows[0].id), created: before.length === 0, hidden: Number(rows[0].hidden) };
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// For /cs live feedback in Discord: true when the table is there, otherwise
// the "run sql/migrations/reviews.sql" error.
async function reviewsReady() {
  if (!isConfigured()) throw new Error("Write DB is not configured");
  try {
    await getPool().query("SELECT id FROM website_reviews LIMIT 1");
    return true;
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// Staff pressed Hide or Show in Discord. -> the review, or null if there is
// no review with that number.
async function setReviewHidden(id, hidden) {
  const reviewId = Number(id);
  if (!Number.isInteger(reviewId) || reviewId < 1) {
    const err = new Error("bad review id");
    err.status = 400;
    throw err;
  }
  if (!isConfigured()) throw new Error("Write DB is not configured");
  try {
    const pool = getPool();
    await pool.query("UPDATE website_reviews SET hidden = ? WHERE id = ?", [hidden ? 1 : 0, reviewId]);
    const [rows] = await pool.query(
      "SELECT id, discord_id, display_name, stars, hidden FROM website_reviews WHERE id = ?",
      [reviewId]
    );
    if (!rows[0]) return null;
    return {
      id: Number(rows[0].id),
      discordId: String(rows[0].discord_id),
      name: rows[0].display_name,
      stars: Number(rows[0].stars),
      hidden: Number(rows[0].hidden)
    };
  } catch (e) {
    if (noTable(e)) throw migrationNeeded();
    throw e;
  }
}

// The reviews shown on the website, newest first.
// -> { reviews: [{ id, name, stars, text, date }], total, page, pages }
async function listReviews(page = 1, perPage = 10) {
  const size = Math.min(Math.max(Number(perPage) || 10, 1), PAGE_SIZE_MAX);
  const wanted = Math.max(Math.floor(Number(page) || 1), 1);
  const empty = { reviews: [], total: 0, page: 1, pages: 0 };
  if (!isConfigured()) return empty;
  try {
    const pool = getPool();
    const [countRows] = await pool.query("SELECT COUNT(*) AS n FROM website_reviews WHERE hidden = 0");
    const total = Number(countRows[0].n) || 0;
    const pages = Math.ceil(total / size);
    const current = Math.min(wanted, Math.max(pages, 1));
    const [rows] = await pool.query(
      `SELECT id, display_name, stars, body, updated_at FROM website_reviews
       WHERE hidden = 0 ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      [size, (current - 1) * size]
    );
    return {
      reviews: rows.map((row) => ({
        id: Number(row.id),
        name: row.display_name,
        stars: Number(row.stars),
        text: row.body || "",
        date: new Date(Number(row.updated_at) * 1000).toISOString()
      })),
      total,
      page: current,
      pages
    };
  } catch (e) {
    if (noTable(e)) {
      warnNoTable();
      return empty;
    }
    throw e;
  }
}

// Our own reviews added up (shown ones only).
// -> { count, sum, average, breakdown: { 1: n, 2: n, 3: n, 4: n, 5: n } }
async function getOwnSummary() {
  const summary = { count: 0, sum: 0, average: null, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  if (!isConfigured()) return summary;
  try {
    const [rows] = await getPool().query(
      "SELECT stars, COUNT(*) AS n FROM website_reviews WHERE hidden = 0 GROUP BY stars"
    );
    for (const row of rows) {
      const stars = Number(row.stars);
      const n = Number(row.n) || 0;
      if (stars >= 1 && stars <= 5) {
        summary.breakdown[stars] += n;
        summary.count += n;
        summary.sum += stars * n;
      }
    }
    summary.average = summary.count ? summary.sum / summary.count : null;
    return summary;
  } catch (e) {
    if (noTable(e)) {
      warnNoTable();
      return summary;
    }
    throw e;
  }
}

const localExports = { saveReview, setReviewHidden, reviewsReady, listReviews, getOwnSummary, cleanReview, cleanText };

// In DB_MODE=remote (the website on cPanel) the reads go through the VPS's
// internal DB API, which has "reviewsDb" on its /rpc list. The website never
// writes reviews itself: only the bot does, through /bot/rpc.
module.exports = REMOTE_MODE
  ? makeRemoteProxy("reviewsDb", localExports, ["listReviews", "getOwnSummary"], {
      getOwnSummary: 60 * 1000,
      listReviews: 60 * 1000
    })
  : localExports;
