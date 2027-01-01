"use strict";

// Patreon (18 Nov 2026): the only way to buy a membership.
//
// Three jobs, all here so the routes stay short:
//   1. "Link Patreon": send a signed-in player to Patreon, and read back who
//      they are and which of our tiers they hold.
//   2. Check that a webhook really came from Patreon (X-Patreon-Signature is
//      an HMAC-MD5 of the exact request body, keyed with the webhook secret).
//   3. Turn Patreon's member document into the few facts we keep.
//
// Settings, all from .env:
//   PATREON_CLIENT_ID, PATREON_CLIENT_SECRET   the API client's keys
//   PATREON_REDIRECT_URI                       https://example.com/api/patreon/link/callback
//   PATREON_WEBHOOK_SECRET                     shown when the webhook is made
//   PATREON_CAMPAIGN_ID                        optional: only this campaign counts
//   PATREON_CREATOR_ACCESS_TOKEN,
//   PATREON_CREATOR_REFRESH_TOKEN              the creator's own keys, used only to
//                                              pull the member list (lib/patreonSync.js)
//   PATREON_PAGE_URL                           optional: where "Join on Patreon" goes

const crypto = require("crypto");

const AUTHORIZE_URL = "https://www.patreon.com/oauth2/authorize";
const TOKEN_URL = "https://www.patreon.com/api/oauth2/token";
const IDENTITY_URL = "https://www.patreon.com/api/oauth2/v2/identity";
const CAMPAIGNS_URL = "https://www.patreon.com/api/oauth2/v2/campaigns";
const USER_AGENT = "CsgoProjectWebsite";
const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_PAGE_URL = "https://www.patreon.com/c/your-page/membership";

// Our two tiers, by the names used inside the database since before the
// rename: "donator" is Supporter, "supporter" is Supporter+.
const ROLE_SUPPORTER = "donator";
const ROLE_SUPPORTER_PLUS = "supporter";

function getConfig() {
  const env = process.env;
  return {
    clientId: String(env.PATREON_CLIENT_ID || "").trim(),
    clientSecret: String(env.PATREON_CLIENT_SECRET || "").trim(),
    redirectUri: String(env.PATREON_REDIRECT_URI || "").trim(),
    webhookSecret: String(env.PATREON_WEBHOOK_SECRET || "").trim(),
    campaignId: String(env.PATREON_CAMPAIGN_ID || "").trim(),
    creatorAccessToken: String(env.PATREON_CREATOR_ACCESS_TOKEN || "").trim(),
    creatorRefreshToken: String(env.PATREON_CREATOR_REFRESH_TOKEN || "").trim(),
    pageUrl: String(env.PATREON_PAGE_URL || "").trim() || DEFAULT_PAGE_URL
  };
}

function isLinkConfigured() {
  const cfg = getConfig();
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.redirectUri);
}

function isWebhookConfigured() {
  return Boolean(getConfig().webhookSecret);
}

function isValidUserId(id) {
  return /^\d{1,20}$/.test(String(id || ""));
}

function buildAuthorizeUrl(state) {
  const cfg = getConfig();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: "identity identity.memberships",
    state
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

// Finishes the sign-in with Patreon.
async function exchangeCode(code) {
  const cfg = getConfig();
  const body = new URLSearchParams({
    code: String(code),
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error"
  });
  if (!res.ok) throw new Error(`Patreon refused the sign-in code (${res.status})`);
  const json = await res.json();
  if (!json || typeof json.access_token !== "string" || !json.access_token) {
    throw new Error("Patreon sent no access token");
  }
  return json.access_token;
}

async function fetchIdentity(accessToken, campaignId) {
  const params = new URLSearchParams({
    include: "memberships.currently_entitled_tiers,memberships.campaign",
    "fields[user]": "full_name",
    "fields[member]": "patron_status,currently_entitled_amount_cents,last_charge_status,next_charge_date",
    "fields[tier]": "title,amount_cents"
  });
  const res = await fetch(`${IDENTITY_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error"
  });
  if (!res.ok) throw new Error(`Patreon would not say who this is (${res.status})`);
  return parseIdentity(await res.json(), campaignId || getConfig().campaignId);
}

// The signature is hex. Compared in constant time, and never against an
// empty secret (an unset secret must not make every body "valid").
function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac("md5", secret).update(rawBody).digest("hex");
  const given = String(signature).trim().toLowerCase();
  if (given.length !== expected.length || !/^[0-9a-f]+$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, "utf8"), Buffer.from(expected, "utf8"));
}

function normaliseTitle(title) {
  return String(title || "").toLowerCase().replace(/\s+/g, "");
}

// Which of our two tiers a set of held Patreon tier names means. The names
// are matched first ("Supporter+" before "Supporter"); the amount is only the
// fallback for a tier that was renamed on Patreon or sent without its name.
// Only call this for someone who holds a tier.
function roleForEntitlement(titles, amountCents) {
  const names = (titles || []).map(normaliseTitle).filter(Boolean);
  if (names.some((n) => n === "supporter+" || n === "supporterplus")) return ROLE_SUPPORTER_PLUS;
  if (names.some((n) => n === "supporter")) return ROLE_SUPPORTER;
  const plusMin = Number(process.env.PATREON_PLUS_MIN_CENTS) || 800;
  const baseMin = Number(process.env.PATREON_SUPPORTER_MIN_CENTS) || 400;
  const cents = Number(amountCents) || 0;
  if (cents >= plusMin) return ROLE_SUPPORTER_PLUS;
  if (cents >= baseMin) return ROLE_SUPPORTER;
  return null;
}

function dateOnly(value) {
  const text = String(value || "");
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

function secondsOf(value) {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

function relationIds(resource, name) {
  const data = resource && resource.relationships && resource.relationships[name] && resource.relationships[name].data;
  if (Array.isArray(data)) return data.map((d) => String(d.id));
  return data && data.id ? [String(data.id)] : [];
}

// True when the document really says which tiers the member holds (even if
// that is "none"). False when that part is missing, which must never be read
// as "holds nothing".
function entitlementKnown(member) {
  const rel = member && member.relationships && member.relationships.currently_entitled_tiers;
  return Boolean(rel && Array.isArray(rel.data));
}

// What Patreon says about one member.
function memberFacts(member, included, patreonUserId, fullName) {
  const attrs = (member && member.attributes) || {};
  const tierIds = new Set(relationIds(member, "currently_entitled_tiers"));
  const titles = (included || [])
    .filter((r) => r && r.type === "tier" && tierIds.has(String(r.id)))
    .map((r) => (r.attributes && r.attributes.title) || "");
  const amountCents = Number(attrs.currently_entitled_amount_cents) || 0;
  // Only someone Patreon says holds a tier has a role. A tier whose name is
  // not in the document still counts: the amount decides which one it is.
  // Someone Patreon calls a former patron holds nothing, whatever else is listed.
  const former = attrs.patron_status === "former_patron";
  const role = tierIds.size > 0 && !former ? roleForEntitlement(titles, amountCents) : null;
  return {
    patreonUserId: String(patreonUserId),
    memberId: member && member.id ? String(member.id) : null,
    fullName: fullName ? String(fullName).slice(0, 128) : null,
    role,
    patronStatus: attrs.patron_status ? String(attrs.patron_status) : null,
    lastChargeStatus: attrs.last_charge_status ? String(attrs.last_charge_status) : null,
    nextChargeDate: dateOnly(attrs.next_charge_date),
    amountCents,
    // 24 Dec 2026, for the cups' double rewards. Only the member list asks for
    // these; left out when Patreon did not say, which changes nothing.
    ...(attrs.pledge_relationship_start === undefined ? {} : { pledgeStart: secondsOf(attrs.pledge_relationship_start) }),
    ...(attrs.is_gifted === undefined && attrs.is_free_trial === undefined
      ? {}
      : { notPaying: attrs.is_gifted === true || attrs.is_free_trial === true }),
    campaignId: relationIds(member, "campaign")[0] || null
  };
}

// One page of the campaign's member list. `known` says whether the page
// really stated which tiers that member holds.
function parseMemberList(payload, campaignId) {
  const data = payload && Array.isArray(payload.data) ? payload.data : null;
  if (!data) throw new Error("Patreon's member list was not a list");
  const included = payload.included || [];
  const members = [];
  for (const member of data) {
    if (!member || member.type !== "member") continue;
    const userId = relationIds(member, "user")[0];
    if (!isValidUserId(userId)) continue;
    const user = included.find((r) => r && r.type === "user" && String(r.id) === userId);
    const name = (member.attributes && member.attributes.full_name) || (user && user.attributes && user.attributes.full_name) || null;
    const facts = memberFacts(member, included, userId, name);
    if (!facts.campaignId && campaignId) facts.campaignId = String(campaignId);
    members.push({ ...facts, known: entitlementKnown(member) });
  }
  const cursors = payload.meta && payload.meta.pagination && payload.meta.pagination.cursors;
  const next = cursors && typeof cursors.next === "string" && cursors.next ? cursors.next : null;
  return { members, next };
}

// What one batch of the member list should change. Pure, so the rules are
// tested directly (test/patreon.test.js):
//   - a listed member is saved when anything we keep about them is different
//   - a listed member whose tiers the list did not state is left alone when
//     that would take a membership away (never guess "holds nothing")
// Taking a tier from somebody who is not on the list at all is a separate
// step, done once the whole list has been read (patreonDb.finishReconcile).
// current: [{ patreonUserId, role, patronStatus, lastChargeStatus, nextChargeDate, amountCents }]
function planReconcile({ current = [], listed = [] } = {}) {
  const have = new Map(current.map((m) => [String(m.patreonUserId), m]));
  const seen = new Set();
  const save = [];
  let skipped = 0;
  for (const m of listed) {
    const id = String(m.patreonUserId);
    if (seen.has(id)) continue;
    seen.add(id);
    const old = have.get(id);
    if (!m.known && !m.role) {
      // Nothing certain to say. Only matters if it would remove something.
      if (old && old.role) skipped += 1;
      continue;
    }
    const same =
      old &&
      (old.role || null) === (m.role || null) &&
      (old.patronStatus || null) === (m.patronStatus || null) &&
      (old.lastChargeStatus || null) === (m.lastChargeStatus || null) &&
      (old.nextChargeDate || null) === (m.nextChargeDate || null) &&
      (Number(old.amountCents) || 0) === (Number(m.amountCents) || 0) &&
      // Only compared once the database can keep them (sql/migrations/gifts.sql).
      (old.pledgeStart === undefined || !m.pledgeStart || old.pledgeStart === m.pledgeStart) &&
      (old.notPaying === undefined || typeof m.notPaying !== "boolean" || old.notPaying === m.notPaying);
    if (!same) save.push(m);
  }
  return { save, skipped };
}

// ---- the creator's own keys (only for pulling the member list) -------------

// Renews our own sign-in with Patreon.
async function refreshCreatorTokens(refreshToken) {
  const cfg = getConfig();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: String(refreshToken),
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error"
  });
  if (!res.ok) throw new Error(`Patreon would not renew the creator key (${res.status})`);
  const json = await res.json();
  if (!json || !json.access_token || !json.refresh_token) throw new Error("Patreon sent no new creator key");
  return {
    accessToken: String(json.access_token),
    refreshToken: String(json.refresh_token),
    expiresAt: Math.floor(Date.now() / 1000) + (Number(json.expires_in) || 0)
  };
}

// A GET with the creator's key. Returns { status, json } and never throws on
// a refusal, so the caller can tell "key ran out" (401) from the rest.
async function creatorGet(url, accessToken) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error"
  });
  // A refusal may come with no JSON at all; the status is what matters then.
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function campaignsUrl() {
  return CAMPAIGNS_URL;
}

function membersUrl(campaignId, cursor) {
  const params = new URLSearchParams({
    include: "currently_entitled_tiers,user",
    "fields[member]":
      "full_name,patron_status,currently_entitled_amount_cents,last_charge_status,next_charge_date,pledge_relationship_start,is_gifted,is_free_trial",
    "fields[tier]": "title,amount_cents",
    "fields[user]": "full_name",
    "page[count]": "200"
  });
  if (cursor) params.set("page[cursor]", cursor);
  return `${CAMPAIGNS_URL}/${encodeURIComponent(campaignId)}/members?${params.toString()}`;
}

// A webhook body ("data" is the member). Null when it is not a member
// document or names no patron.
function parseWebhookMember(payload) {
  const data = payload && payload.data;
  if (!data || data.type !== "member") return null;
  const userId = relationIds(data, "user")[0];
  if (!isValidUserId(userId)) return null;
  const user = (payload.included || []).find((r) => r && r.type === "user" && String(r.id) === userId);
  const name = (data.attributes && data.attributes.full_name) || (user && user.attributes && user.attributes.full_name) || null;
  return memberFacts(data, payload.included, userId, name);
}

// The answer to "who is signing in". Always names the patron; `member` is
// null when they hold no membership of ours.
function parseIdentity(payload, campaignId) {
  const data = payload && payload.data;
  if (!data || data.type !== "user" || !isValidUserId(data.id)) throw new Error("Patreon's answer named no user");
  const fullName = (data.attributes && data.attributes.full_name) || null;
  const members = (payload.included || []).filter((r) => r && r.type === "member");
  const facts = members.map((m) => memberFacts(m, payload.included, data.id, fullName));
  const ours = campaignId ? facts.filter((f) => f.campaignId === campaignId) : facts;
  const member = ours.find((f) => f.role) || ours[0] || null;
  return { patreonUserId: String(data.id), fullName: fullName ? String(fullName).slice(0, 128) : null, member };
}

module.exports = {
  ROLE_SUPPORTER,
  ROLE_SUPPORTER_PLUS,
  getConfig,
  isLinkConfigured,
  isWebhookConfigured,
  isValidUserId,
  buildAuthorizeUrl,
  exchangeCode,
  fetchIdentity,
  verifyWebhookSignature,
  roleForEntitlement,
  parseWebhookMember,
  parseIdentity,
  parseMemberList,
  planReconcile,
  refreshCreatorTokens,
  creatorGet,
  campaignsUrl,
  membersUrl
};
