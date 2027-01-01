"use strict";

// Our Discord support rating (17 Dec 2026).
//
// When a support ticket in our Discord is closed, the player who opened it
// rates the help they got out of 5 stars (discord bot\cogs\tickets.py). Staff
// closing a ticket can't rate it, so staff never rate their own support.
//
// The bot keeps the running totals. Every few minutes, when they have
// changed, it sends them to the internal DB API on the VPS (POST /bot/rpc ->
// saveSupportRating, from discord bot\cogs\feedback.py), which saves them in
// server/data/support-rating.json. Only the totals are sent: no names, no
// ticket numbers and no reasons.
//
// The website shows the support rating next to the reviews (server/routes/
// reviews.js, js/reviews.js). It is kept apart from the review score: a
// review is about the game, a support rating is about how a ticket went.
//
// In DB_MODE=remote (the website on cPanel) the read goes through the VPS's
// DB API ("supportRating" is on its /rpc list), because the file lives there.

const fs = require("fs");
const path = require("path");
const { makeRemoteProxy } = require("./dbApiClient");

const REMOTE_MODE = process.env.DB_MODE === "remote";
const MAX_COUNT = 1000000;

// Tests point this somewhere else. Not in git.
const files = {
  saved: path.join(__dirname, "..", "data", "support-rating.json")
};

function useFileForTests(file) {
  files.saved = file;
}

function bad(why) {
  const err = new Error(`bad support rating: ${why}`);
  err.status = 400;
  return err;
}

function wholeNumber(value, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
}

// Checks and tidies what the bot sent:
//   { count, sum, breakdown: { 1: n, 2: n, 3: n, 4: n, 5: n } }
// The star counts are used when they add up to the count. If they don't (an
// old copy of the bot's file), the count and the total of the stars are used
// and there is no breakdown. Throws with status 400 on anything else.
function cleanSupport(input) {
  if (!input || typeof input !== "object") throw bad("not an object");
  const count = wholeNumber(input.count, MAX_COUNT);
  const sum = wholeNumber(input.sum, MAX_COUNT * 5);
  if (count === null) throw bad("count");
  if (sum === null) throw bad("sum");
  if (count === 0) {
    if (sum !== 0) throw bad("sum without a count");
    return { count: 0, sum: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  }
  if (sum < count || sum > count * 5) throw bad("sum is outside 1 to 5 stars a rating");

  let breakdown = null;
  if (input.breakdown && typeof input.breakdown === "object") {
    const tidy = {};
    let n = 0;
    let total = 0;
    for (let stars = 1; stars <= 5; stars++) {
      const value = wholeNumber(input.breakdown[stars] ?? input.breakdown[String(stars)] ?? 0, MAX_COUNT);
      if (value === null) throw bad(`breakdown ${stars}`);
      tidy[stars] = value;
      n += value;
      total += value * stars;
    }
    if (n === count && total === sum) breakdown = tidy;
  }
  return { count, sum, breakdown };
}

// The bot sent new totals. -> { count, average }
function saveSupportRating(input) {
  const clean = cleanSupport(input);
  const out = {
    _note:
      "Written by server/lib/supportRating.js when the Discord bot sends our support ticket rating. " +
      "Only totals, no names. Safe to delete: the bot sends it again within a few minutes.",
    count: clean.count,
    sum: clean.sum,
    breakdown: clean.breakdown,
    updatedAt: new Date().toISOString()
  };
  const file = files.saved;
  const temp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(out, null, 2) + "\n");
  fs.renameSync(temp, file);
  return { count: clean.count, average: clean.count ? clean.sum / clean.count : null };
}

// -> { count, average, breakdown, updatedAt }, or null before the first
// rating (or when the file is missing or broken).
function getSupportRating() {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(files.saved, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") console.warn(`supportRating: could not read ${files.saved} (${e.message})`);
    return null;
  }
  let clean;
  try {
    clean = cleanSupport(saved);
  } catch (e) {
    console.warn(`supportRating: ${files.saved} is not right (${e.message})`);
    return null;
  }
  if (!clean.count) return null;
  return {
    count: clean.count,
    average: clean.sum / clean.count,
    breakdown: clean.breakdown,
    updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : null
  };
}

const localExports = { saveSupportRating, getSupportRating, cleanSupport, useFileForTests };

module.exports = REMOTE_MODE
  ? makeRemoteProxy("supportRating", localExports, ["getSupportRating"], { getSupportRating: 60 * 1000 })
  : localExports;
