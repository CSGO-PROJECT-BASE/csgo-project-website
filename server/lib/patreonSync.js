"use strict";

// Pulls the whole member list from Patreon and lines the database up with it
// (18 Nov 2026).
//
// Patreon tells us about each change as it happens (the webhook in
// routes/patreon.js). This is the safety net under that: if one of those
// messages is ever lost, the next pull puts it right. It runs
//   - about a minute after the website starts,
//   - every 30 minutes after that, and
//   - half a minute after any webhook arrives.
//
// It needs the creator's own two keys (PATREON_CREATOR_ACCESS_TOKEN and
// PATREON_CREATOR_REFRESH_TOKEN) as well as the client id and secret. Without
// them it stays off and says so once; linking and the webhook still work.
//
// Patreon swaps the creator's keys when they are renewed (about monthly). The
// newest pair is kept in the database (patreon_settings), so the pair in .env
// only has to be right the first time.
//
// Being careful: a pull only ever takes a membership away when Patreon's
// answer plainly says so. A page that fails, a list cut short or an empty
// list changes nothing.

const patreon = require("./patreon");
const patreonDb = require("./patreonDb");

const EVERY_MS = 30 * 60 * 1000;
const FIRST_RUN_MS = 60 * 1000;
const AFTER_WEBHOOK_MS = 30 * 1000;
const MAX_PAGES = 100;
const BATCH = 25;

let running = false;
let soonTimer = null;
let warnedOff = false;
let discoveredCampaignId = "";
let lastResult = null;

function isConfigured() {
  const cfg = patreon.getConfig();
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.creatorAccessToken && cfg.creatorRefreshToken) && process.env.PATREON_SYNC !== "off";
}

// The campaign number: from .env if set, else whatever the last pull found.
function knownCampaignId() {
  return patreon.getConfig().campaignId || discoveredCampaignId;
}

async function currentTokens() {
  let stored = null;
  try {
    stored = await patreonDb.getCreatorTokens();
  } catch (e) {
    console.error("patreon sync: could not read the saved creator keys, using the ones in .env:", e.message);
  }
  if (stored) return stored;
  const cfg = patreon.getConfig();
  return { accessToken: cfg.creatorAccessToken, refreshToken: cfg.creatorRefreshToken, expiresAt: 0 };
}

// One GET with the creator's key. If Patreon says the key has run out, renews
// it once, saves the new pair, and asks again.
async function getWithRenewal(url, tokens) {
  let answer = await patreon.creatorGet(url, tokens.accessToken);
  if (answer.status !== 401) return answer;
  const fresh = await patreon.refreshCreatorTokens(tokens.refreshToken);
  await patreonDb.saveCreatorTokens(fresh);
  Object.assign(tokens, fresh);
  console.log("patreon sync: the creator key had run out and was renewed.");
  answer = await patreon.creatorGet(url, tokens.accessToken);
  return answer;
}

async function findCampaignId(tokens) {
  const known = knownCampaignId();
  if (known) return known;
  const answer = await getWithRenewal(patreon.campaignsUrl(), tokens);
  if (answer.status !== 200) throw new Error(`Patreon would not list the campaign (${answer.status})`);
  const first = answer.json && Array.isArray(answer.json.data) ? answer.json.data.find((c) => c && c.type === "campaign" && c.id) : null;
  if (!first) throw new Error("Patreon listed no campaign for these keys");
  discoveredCampaignId = String(first.id);
  console.log(`patreon sync: our campaign number is ${discoveredCampaignId}. Put PATREON_CAMPAIGN_ID=${discoveredCampaignId} in .env to save this look-up.`);
  return discoveredCampaignId;
}

// Reads every member from Patreon and saves them.
async function runSync(reason) {
  if (!isConfigured()) {
    if (!warnedOff) {
      warnedOff = true;
      console.log("patreon sync: off (the creator keys are not in .env). Linking and the webhook still work.");
    }
    return null;
  }
  if (running) return null;
  running = true;
  // The same number on every batch of this pull marks "seen in this pull".
  const stamp = Date.now();
  const totals = { reason, listed: 0, saved: 0, skipped: 0, cleared: 0, complete: false };
  try {
    const tokens = await currentTokens();
    const campaignId = await findCampaignId(tokens);
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await getWithRenewal(patreon.membersUrl(campaignId, cursor), tokens);
      if (answer.status !== 200) throw new Error(`Patreon would not send the member list (${answer.status})`);
      const { members, next } = patreon.parseMemberList(answer.json, campaignId);
      for (let i = 0; i < members.length; i += BATCH) {
        const result = await patreonDb.reconcileMembers(members.slice(i, i + BATCH), stamp);
        totals.saved += result.saved;
        totals.skipped += result.skipped;
      }
      totals.listed += members.length;
      if (!next) {
        totals.complete = true;
        break;
      }
      cursor = next;
    }
    if (totals.complete) {
      const done = await patreonDb.finishReconcile(stamp, totals.listed);
      totals.cleared = done.cleared;
    }
    if (totals.saved || totals.cleared || totals.skipped || !totals.complete) {
      console.log(
        `patreon sync (${reason}): ${totals.listed} members read, ${totals.saved} updated, ${totals.cleared} no longer members` +
          (totals.skipped ? `, ${totals.skipped} left alone because Patreon's answer was unclear` : "") +
          (totals.complete ? "." : ". The list was NOT read to the end, so nobody was removed.")
      );
    }
  } catch (e) {
    totals.error = e.message;
    console.error(`patreon sync (${reason}) stopped, nothing was removed:`, e.message);
  } finally {
    running = false;
    lastResult = { ...totals, at: Math.floor(Date.now() / 1000) };
  }
  return totals;
}

// A webhook just arrived: pull the list shortly, once, however many arrive.
function requestSoon() {
  if (!isConfigured() || soonTimer || process.env.NODE_ENV === "test") return;
  soonTimer = setTimeout(() => {
    soonTimer = null;
    runSync("after a webhook");
  }, AFTER_WEBHOOK_MS);
  soonTimer.unref();
}

function start() {
  if (process.env.NODE_ENV === "test") return;
  setTimeout(() => runSync("start-up"), FIRST_RUN_MS).unref();
  setInterval(() => runSync("every 30 minutes"), EVERY_MS).unref();
}

function getLastResult() {
  return lastResult;
}

module.exports = { isConfigured, knownCampaignId, runSync, requestSoon, start, getLastResult };
