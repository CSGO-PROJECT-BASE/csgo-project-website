"use strict";

// Steam pictures for the whole site, and Steam names for players our own
// database has no name for (names come from the database first, see
// playerCard.js and the routes).
//
// 23 Dec 2026: this used to have one source (Steam's player lookup, which
// needs STEAM_API_KEY) and gave up when it failed, so one bad answer emptied
// every picture on the site. Now, in this order:
//   1. Steam's player lookup, up to 100 players in one question,
//   2. the player's public Steam page, which needs no key (the launcher uses
//      it too). One question per player, so only for players the lookup did
//      not answer, and asked slowly (see "Gently" below),
//   3. the last picture and name we had, however old.
// getPlayerSummaries never throws and never holds a page up for long: what is
// not known in time is left out, and is ready for the next page view.
// It takes the players in the order they are seen: the first ones of a list
// are asked for first.

const LOOKUP_URL = "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/";
const PAGE_URL = "https://steamcommunity.com/profiles/";

// How old an answer may get before each source is asked again. An old answer
// is still used when nothing newer can be had.
const LOOKUP_AGAIN_MS = 5 * 60 * 1000;
const PAGE_AGAIN_MS = 6 * 60 * 60 * 1000;
const MAX_REMEMBERED = 5000;

// The longest a page view waits: for one or two players, and for a list.
const WAIT_FEW_MS = 3000;
const WAIT_LIST_MS = 1500;

const LOOKUP_TIMEOUT_MS = 4000;
// After a failed lookup nobody asks again for this long.
const LOOKUP_REST_MS = 60 * 1000;
const LOG_EVERY_MS = 10 * 60 * 1000;

// Gently: signing in uses this same Steam address, so too many questions here
// could get sign-ins refused as well. 2 at once, 5 quickly and then one every
// 3 seconds, and a long rest when Steam says "too many" or after 5 failures
// in a row of any kind. After a rest, one more failure means another rest.
const PAGE_TIMEOUT_MS = 4000;
const PAGE_AT_ONCE = 2;
const PAGE_BURST = 5;
const PAGE_EVERY_MS = 3000;
const PAGE_REST_MS = 10 * 60 * 1000;
const PAGE_FAILS_BEFORE_REST = 5;
const PAGE_RETRY_MS = 10 * 60 * 1000;
const PAGE_QUEUE_MAX = 400;

const remembered = new Map(); // steamId -> { data, at }
const lastLogAt = new Map(); // which source -> when it was last logged
let lookupRestUntil = 0;
const lookingUp = new Map(); // steamId -> the lookup it is part of right now

// Players waiting for their public page: { steamId, place }. The lowest place
// goes first: 0 for one asked for alone (your own picture, a profile), then 1
// for the top of any list, 2 for the second, and so on.
const queue = [];
const waiting = new Map(); // steamId -> { promise, done }, queued or running
const pageRetryAt = new Map(); // steamId -> when a failed page may be asked again
let running = 0;
let tokens = PAGE_BURST;
let tokensAt = Date.now();
let pageRestUntil = 0;
let pageFails = 0; // in a row
let pageTimer = null;

function setCapped(map, key, value) {
  // Re-adding moves it to the end, so the first key is always the oldest.
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value);
}

function olderThan(steamIds, ms) {
  const now = Date.now();
  return steamIds.filter((id) => !remembered.has(id) || now - remembered.get(id).at > ms);
}

// Our own short words for what went wrong. The error itself is never logged,
// so nothing it carries (such as an address with the key in it) can be.
function reasonFor(e) {
  if (e && e.ourReason) return e.ourReason;
  if (e && (e.name === "TimeoutError" || e.name === "AbortError")) return "timeout";
  const code = e && e.cause && e.cause.code;
  if (/^[A-Z_]{3,40}$/.test(String(code))) return "could not connect, " + code;
  return "the answer could not be read";
}

function problem(ourReason) {
  return Object.assign(new Error(ourReason), { ourReason });
}

function logSometimes(source, text) {
  if (Date.now() - (lastLogAt.get(source) || 0) < LOG_EVERY_MS) return;
  lastLogAt.set(source, Date.now());
  console.error(text);
}

// Names are plain text: no control characters, and no longer than Steam allows.
function cleanName(value) {
  if (typeof value !== "string") return null;
  return Array.from(value).filter((c) => c >= " " && c !== "\u007f").slice(0, 64).join("").trim() || null;
}

// Steam's older picture server, by its exact name and only its folder of
// player pictures: other companies use the same network. The page rules in
// server/index.js (imgSrc) allow the same two.
const OLDER_PICTURES = "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/";

// Only pictures on Steam's own picture addresses.
function steamPicture(value) {
  try {
    const url = new URL(value);
    const newer = url.protocol === "https:" && !url.port && !url.username && url.hostname.endsWith(".steamstatic.com");
    return newer || url.href.startsWith(OLDER_PICTURES) ? url.href : null;
  } catch {
    return null;
  }
}

// Asks Steam for names and pictures.
async function askLookup(steamIds) {
  const apiKey = process.env.STEAM_API_KEY;
  if (!apiKey) throw problem("STEAM_API_KEY is not configured");
  const url = LOOKUP_URL + "?" + new URLSearchParams({ key: apiKey, steamids: steamIds.join(",") }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
  if (!response.ok) throw problem("status " + response.status);
  const body = await response.json();
  const players = (body && body.response && body.response.players) || [];
  for (const player of players) {
    setCapped(remembered, player.steamid, {
      at: Date.now(),
      data: {
        steamId: player.steamid,
        personaName: cleanName(player.personaname),
        avatarUrl: steamPicture(player.avatarfull),
        profileUrl: player.profileurl || null,
        // Only present when the player's Steam profile privacy allows it -
        // absent (not an empty string) otherwise, so callers can fall back.
        countryCode: player.loccountrycode || null
      }
    });
  }
}

function xmlValue(xml, tag) {
  const start = xml.indexOf("<" + tag + ">");
  if (start === -1) return null;
  const end = xml.indexOf("</" + tag + ">", start);
  if (end === -1) return null;
  const inside = xml.slice(start + tag.length + 2, end).trim();
  return inside.startsWith("<![CDATA[") && inside.endsWith("]]>") ? inside.slice(9, -3) : inside;
}

// Reads the name and picture from the public Steam page.
async function askPage(steamId) {
  const response = await fetch(PAGE_URL + steamId + "/?xml=1", { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
  if (response.status === 429 || response.status === 403) pageRestUntil = Date.now() + PAGE_REST_MS;
  if (!response.ok) throw problem("status " + response.status);
  const xml = await response.text();
  const personaName = cleanName(xmlValue(xml, "steamID"));
  const avatarUrl = steamPicture(xmlValue(xml, "avatarFull"));
  if (!personaName && !avatarUrl) throw problem("no name or picture on the page");
  const before = remembered.get(steamId);
  setCapped(remembered, steamId, {
    at: Date.now(),
    data: {
      steamId,
      personaName,
      avatarUrl,
      profileUrl: PAGE_URL + steamId + "/",
      countryCode: (before && before.data.countryCode) || null
    }
  });
}

function finish(steamId) {
  const entry = waiting.get(steamId);
  waiting.delete(steamId);
  if (entry) entry.done();
}

function runQueue() {
  const now = Date.now();
  if (now < pageRestUntil) {
    // Told to stop: let everyone waiting go. A later page view asks again.
    for (const { steamId } of queue.splice(0)) finish(steamId);
    return;
  }
  tokens = Math.min(PAGE_BURST, tokens + (now - tokensAt) / PAGE_EVERY_MS);
  tokensAt = now;
  while (queue.length && running < PAGE_AT_ONCE) {
    let next = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].place < queue[next].place) next = i;
    }
    // The last quick question is kept for a player asked for alone, so your
    // own picture does not wait behind the leaderboard.
    if (tokens < (queue[next].place === 0 ? 1 : 2)) break;
    tokens -= 1;
    running += 1;
    const { steamId } = queue.splice(next, 1)[0];
    askPage(steamId)
      .then(() => { pageFails = 0; })
      .catch((e) => {
        pageFails += 1;
        if (pageFails >= PAGE_FAILS_BEFORE_REST) pageRestUntil = Date.now() + PAGE_REST_MS;
        setCapped(pageRetryAt, steamId, Date.now() + PAGE_RETRY_MS);
        logSometimes("page", "A public Steam page could not be read: " + reasonFor(e) + ".");
      })
      .then(() => {
        running -= 1;
        finish(steamId);
        runQueue();
      });
  }
  if (queue.length && !pageTimer) {
    pageTimer = setTimeout(() => {
      pageTimer = null;
      runQueue();
    }, PAGE_EVERY_MS);
    pageTimer.unref();
  }
}

// Puts these players in the queue and resolves when all of them are done.
function askPages(steamIds) {
  const now = Date.now();
  if (now < pageRestUntil) return Promise.resolve();
  const wanted = steamIds.filter((id) => /^\d{17}$/.test(id) && !(pageRetryAt.get(id) > now));
  const alone = wanted.length <= 2;
  wanted.forEach((steamId, i) => {
    const place = alone ? 0 : i + 1;
    if (waiting.has(steamId)) {
      const queued = queue.find((q) => q.steamId === steamId);
      if (queued) queued.place = Math.min(queued.place, place);
      return;
    }
    if (!alone && queue.length >= PAGE_QUEUE_MAX) return;
    let done;
    const promise = new Promise((resolve) => { done = resolve; });
    waiting.set(steamId, { promise, done });
    queue.push({ steamId, place });
  });
  const all = wanted.map((id) => waiting.get(id)).filter(Boolean).map((entry) => entry.promise);
  runQueue();
  return Promise.all(all);
}

async function lookUp(steamIds) {
  try {
    for (let i = 0; i < steamIds.length; i += 100) {
      await askLookup(steamIds.slice(i, i + 100));
    }
  } catch (e) {
    lookupRestUntil = Date.now() + LOOKUP_REST_MS;
    logSometimes(
      "lookup",
      "Steam's player lookup failed: " + reasonFor(e) + ". Using public Steam pages and remembered pictures until it answers."
    );
  }
  for (const id of steamIds) lookingUp.delete(id);
}

async function refresh(steamIds, pages) {
  const due = olderThan(steamIds, LOOKUP_AGAIN_MS);
  // A player already being looked up for someone else is waited for, not
  // asked about twice, so 50 visitors at once make one lookup and not 50.
  const fresh = due.filter((id) => !lookingUp.has(id));
  if (fresh.length && Date.now() >= lookupRestUntil) {
    const lookup = lookUp(fresh);
    for (const id of fresh) lookingUp.set(id, lookup);
  }
  await Promise.all(due.map((id) => lookingUp.get(id)));
  if (pages) await askPages(olderThan(steamIds, PAGE_AGAIN_MS));
}

// pages: false asks Steam's quick lookup only, never the slow public pages.
async function getPlayerSummaries(steamIds, { pages = true } = {}) {
  const uniqueIds = [...new Set(steamIds)];

  if (olderThan(uniqueIds, LOOKUP_AGAIN_MS).length) {
    let timer;
    await Promise.race([
      refresh(uniqueIds, pages),
      new Promise((resolve) => {
        timer = setTimeout(resolve, uniqueIds.length <= 2 ? WAIT_FEW_MS : WAIT_LIST_MS);
      })
    ]);
    clearTimeout(timer);
  }

  const result = new Map();
  for (const id of uniqueIds) {
    const known = remembered.get(id);
    if (known) result.set(id, known.data);
  }
  return result;
}

async function getPlayerSummary(steamId, options) {
  const data = (await getPlayerSummaries([steamId], options)).get(steamId);
  if (!data) {
    throw new Error("Steam gave no name or picture for steamId " + steamId);
  }
  return data;
}

module.exports = { getPlayerSummary, getPlayerSummaries, steamPicture };
