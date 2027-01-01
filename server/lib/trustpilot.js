"use strict";

// Our Trustpilot score (2 Nov 2026, made live 2 Dec 2026), so the star rating
// on the home page and on /reviews.html counts the Trustpilot reviews as well
// as the ones left in our Discord.
//
// Trustpilot has no free way to ask for a score, so this reads our public
// Trustpilot page every half hour and picks the numbers out of it.
//
//   1. this server reads the Trustpilot page itself
//   2. if that fails and the website reaches its database through the VPS
//      (DB_MODE=remote), the VPS is asked to read the page instead (the
//      db-api service, trustpilot.readLive)
// Every good read is saved in server/data/trustpilot-last-read.json, so a
// restart keeps the latest numbers instead of going back to old ones.
//
// When no read has worked yet, the numbers come from, in this order:
//   1. TRUSTPILOT_RATING and TRUSTPILOT_REVIEWS in .env, if set
//   2. server/data/trustpilot.json: how many reviews gave each number of
//      stars, kept up to date by hand
// If the hand-kept file was checked more recently than the last good read,
// the hand-kept file wins. The score never vanishes from the site.
//
// Two numbers come back:
//   average   the plain average of the stars people gave (5 + 5 + 4 ...
//             divided by how many), when the page shows how many of each
//             star there are. This is what gets mixed with our own reviews,
//             because our own reviews are a plain average too.
//   trustScore  Trustpilot's own score. Trustpilot weighs newer reviews more,
//             so it can be a bit different from the plain average. Shown next
//             to the Trustpilot link because it is what people see there.

const fs = require("fs");
const path = require("path");

const PAGE_URL = (process.env.TRUSTPILOT_URL || "https://uk.trustpilot.com/review/example.com").trim();
const REVIEW_URL = PAGE_URL.replace("/review/", "/evaluate/");
const GOOD_FOR_MS = 30 * 60 * 1000; // read again after half an hour
const RETRY_AFTER_MS = 15 * 60 * 1000; // after a failed read, wait a quarter of an hour
const TIMEOUT_MS = 10 * 1000;
const VPS_TIMEOUT_MS = 15 * 1000; // the VPS has its own ten seconds to read the page

const STAR_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };

function number(value) {
  const n = Number(String(value == null ? "" : value).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function validScore(n) {
  return n !== null && n >= 1 && n <= 5;
}

// Picks our numbers out of the Trustpilot page. Tries the most exact place
// first. Returns null when nothing usable is there.
function parsePage(html) {
  const text = String(html || "");
  let count = null;
  let average = null;
  let trustScore = null;

  // 1. How many of each star: "ratings":{"one":0,"two":1,"three":0,"four":1,"five":4}
  const ratings = text.match(/"ratings"\s*:\s*\{([^{}]*)\}/);
  if (ratings) {
    let n = 0;
    let sum = 0;
    let seen = 0;
    for (const [word, stars] of Object.entries(STAR_WORDS)) {
      const m = ratings[1].match(new RegExp(`"${word}"\\s*:\\s*(\\d+)`));
      if (m) {
        seen += 1;
        n += Number(m[1]);
        sum += Number(m[1]) * stars;
      }
    }
    if (seen === 5 && n > 0) {
      count = n;
      average = sum / n;
    }
  }

  // 2. Trustpilot's own score and review count.
  const score = text.match(/"trustScore"\s*:\s*"?(\d+(?:[.,]\d+)?)/);
  if (score && validScore(number(score[1]))) trustScore = number(score[1]);
  if (count === null) {
    const reviews = text.match(/"numberOfReviews"\s*:\s*\{?\s*(?:"total"\s*:\s*)?(\d+)/);
    if (reviews) count = Number(reviews[1]);
  }

  // 3. The search engine block: "aggregateRating":{..."ratingValue":"3.9","reviewCount":"6"...}
  const aggregate = text.match(/"aggregateRating"\s*:\s*\{([^{}]*)\}/);
  if (aggregate) {
    const value = aggregate[1].match(/"ratingValue"\s*:\s*"?(\d+(?:[.,]\d+)?)/);
    const reviews = aggregate[1].match(/"reviewCount"\s*:\s*"?(\d+)/);
    if (trustScore === null && value && validScore(number(value[1]))) trustScore = number(value[1]);
    if (count === null && reviews) count = Number(reviews[1]);
  }

  // 4. The page title and description: 'rated "Great" with 3.9 / 5' and
  //    'what 6 people have written'.
  if (trustScore === null) {
    const title = text.match(/with\s+(\d+(?:[.,]\d+)?)\s*\/\s*5\s+on\s+Trustpilot/i);
    if (title && validScore(number(title[1]))) trustScore = number(title[1]);
  }
  if (count === null) {
    const people = text.match(/what\s+([\d,]+)\s+(?:people|customers)\s+have/i);
    if (people) count = Number(people[1].replace(/,/g, ""));
  }

  if (average === null) average = trustScore;
  if (!validScore(average) || !Number.isInteger(count) || count < 1) return null;
  return { average, trustScore: trustScore === null ? average : trustScore, count };
}

function fromEnv() {
  const average = number(process.env.TRUSTPILOT_RATING);
  const count = Number(process.env.TRUSTPILOT_REVIEWS);
  if (!validScore(average) || !Number.isInteger(count) || count < 1) return null;
  return { average, trustScore: average, count, source: "settings", readAt: 0 };
}

// The two saved files. Tests point these somewhere else.
const files = {
  // Kept up to date by hand, read fresh each time so a change needs no
  // restart beyond the usual pull.
  handKept: path.join(__dirname, "..", "data", "trustpilot.json"),
  // Written by this file after every good read. Not in git.
  lastRead: path.join(__dirname, "..", "data", "trustpilot-last-read.json")
};

// Reads the review numbers from the file kept by hand.
function fromFile(file = files.handKept) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const stars = saved && saved.stars;
    if (!stars || typeof stars !== "object") return null;
    let count = 0;
    let sum = 0;
    for (const [word, value] of Object.entries(STAR_WORDS)) {
      const n = Number(stars[word] || 0);
      if (!Number.isInteger(n) || n < 0) return null;
      count += n;
      sum += n * value;
    }
    if (!count) return null;
    const average = sum / count;
    const trustScore = validScore(number(saved.trustScore)) ? number(saved.trustScore) : average;
    const checked = Date.parse(saved.checked || "");
    return { average, trustScore, count, source: "hand-kept file", readAt: Number.isFinite(checked) ? checked : 0 };
  } catch (e) {
    if (e.code !== "ENOENT") console.warn(`trustpilot: could not read ${file} (${e.message})`);
    return null;
  }
}

function loadLastRead(file = files.lastRead) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const average = number(saved && saved.average);
    const readAt = Date.parse((saved && saved.readAt) || "");
    if (!validScore(average) || !Number.isInteger(saved.count) || saved.count < 1 || !Number.isFinite(readAt)) return null;
    const trustScore = validScore(number(saved.trustScore)) ? number(saved.trustScore) : average;
    return { average, trustScore, count: saved.count, source: String(saved.source || "trustpilot"), readAt };
  } catch (e) {
    if (e.code !== "ENOENT") console.warn(`trustpilot: could not read ${file} (${e.message})`);
    return null;
  }
}

function saveLastRead(value, file = files.lastRead) {
  const out = {
    _note: "Written by server/lib/trustpilot.js after every good read of our Trustpilot page. Safe to delete.",
    average: value.average,
    trustScore: value.trustScore,
    count: value.count,
    source: value.source,
    readAt: new Date(value.readAt).toISOString()
  };
  try {
    fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  } catch (e) {
    console.warn(`trustpilot: could not save the latest numbers to ${file} (${e.message})`);
  }
}

const state = { value: null, readAt: 0, triedAt: 0, inFlight: null, loaded: false };

async function readPage(fetchImpl = fetch) {
  const res = await fetchImpl(PAGE_URL, {
    headers: {
      // Says plainly who is asking. If Trustpilot turns it away, the VPS or
      // the saved numbers are used instead; nothing tries to get round it.
      "User-Agent": "CsgoProjectWebsite/1.0 (+https://example.com; reads our own Trustpilot score)",
      Accept: "text/html",
      "Accept-Language": "en-GB,en;q=0.9"
    },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) throw new Error(`Trustpilot answered ${res.status}`);
  const parsed = parsePage(await res.text());
  if (!parsed) throw new Error("could not find the score on the Trustpilot page");
  return parsed;
}

// The VPS end: the db-api service calls this (trustpilot.readLive) when the
// website asks. Reads the page from the VPS and sends back what it found.
async function readLive() {
  return readPage();
}

// The website end: asks the VPS to read the page. Only when this website
// reaches its database through the VPS (DB_MODE=remote).
async function askVps() {
  if (process.env.DB_MODE !== "remote") throw new Error("not set up to use the VPS (DB_MODE is not remote)");
  const { callRpc } = require("./dbApiClient");
  const got = await callRpc("trustpilot", "readLive", [], VPS_TIMEOUT_MS);
  const average = number(got && got.average);
  if (!validScore(average) || !Number.isInteger(got.count) || got.count < 1) {
    throw new Error("the VPS sent back no usable numbers");
  }
  return { average, trustScore: validScore(number(got.trustScore)) ? number(got.trustScore) : average, count: got.count };
}

async function readFresh(fetchImpl, vpsImpl) {
  const reasons = [];
  try {
    return { ...(await readPage(fetchImpl)), source: "trustpilot" };
  } catch (e) {
    reasons.push(`this server: ${e.message}`);
  }
  try {
    return { ...(await (vpsImpl || askVps)()), source: "trustpilot via the VPS" };
  } catch (e) {
    reasons.push(`the VPS: ${e.message}`);
  }
  throw new Error(reasons.join("; "));
}

// -> { average, trustScore, count, source, readAt, url, reviewUrl } or null
// when there is nothing at all to show. Never throws and never makes a
// visitor wait long: after the first read, a fresh read runs in the
// background.
//   source  "trustpilot", "trustpilot via the VPS", "settings" (.env) or
//           "hand-kept file"
//   readAt  when those numbers were read (or the hand-kept file was checked)
async function getTrustpilot({ fetchImpl, vpsImpl } = {}) {
  if (!state.loaded) {
    state.loaded = true;
    const saved = loadLastRead();
    if (saved) {
      state.value = saved;
      state.readAt = saved.readAt;
    }
  }
  const now = Date.now();
  const stale = !state.value || now - state.readAt > GOOD_FOR_MS;
  const mayTry = now - state.triedAt > RETRY_AFTER_MS;
  if (stale && mayTry && !state.inFlight) {
    state.triedAt = now;
    state.inFlight = readFresh(fetchImpl, vpsImpl)
      .then((value) => {
        const readAt = Date.now();
        state.value = { ...value, readAt };
        state.readAt = readAt;
        saveLastRead(state.value);
      })
      .catch((e) => {
        console.warn(`trustpilot: could not read the score (${e.message}). Keeping the last one.`);
      })
      .finally(() => {
        state.inFlight = null;
      });
  }
  // Only the first visitor after a restart with nothing saved waits for a
  // read (ten seconds here, then up to fifteen for the VPS).
  if (!state.value && state.inFlight) await state.inFlight;

  let value = state.value;
  const fallback = fromEnv() || fromFile();
  if (fallback && (!value || fallback.readAt > value.readAt)) value = fallback;
  if (!value) return null;
  return {
    average: value.average,
    trustScore: value.trustScore,
    count: value.count,
    source: value.source,
    readAt: value.readAt ? new Date(value.readAt).toISOString() : null,
    url: PAGE_URL,
    reviewUrl: REVIEW_URL
  };
}

function resetForTests() {
  state.value = null;
  state.readAt = 0;
  state.triedAt = 0;
  state.inFlight = null;
  state.loaded = false;
}

function useFilesForTests({ handKept, lastRead } = {}) {
  if (handKept) files.handKept = handKept;
  if (lastRead) files.lastRead = lastRead;
}

module.exports = {
  getTrustpilot,
  readLive,
  parsePage,
  fromFile,
  PAGE_URL,
  REVIEW_URL,
  resetForTests,
  useFilesForTests
};
