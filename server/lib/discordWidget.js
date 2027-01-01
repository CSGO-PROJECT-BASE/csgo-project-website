// Asks our bot for the staff list, keeps the last good one.

"use strict";

const fs = require("fs");
const path = require("path");

// Backs the Team tab on the Project page (server/routes/team.js). The bot
// itself now decides both who's on the roster and which group they're in -
// see csgo-project-bot's cogs/roster_api.py, which returns everyone
// currently holding the Owner or Moderators Discord role, live. There's no
// website-side list of Discord IDs to maintain any more - promote/demote
// someone in Discord and the website just reflects it on the next fetch.
//
// Also why this isn't Discord's own public "server widget" JSON endpoint:
// that only ever lists members who are BOTH online AND in a channel visible
// to the widget - anyone offline (or just not in a visible channel)
// silently doesn't appear at all, rather than showing as offline. The bot's
// own gateway connection sees real presence for every member in the guild.

// Short on purpose - js/project.js polls this every 10s while the Team tab
// is open so a role change shows up on the website within a few seconds
// instead of needing a page reload. This just needs to be shorter than
// that poll interval so each poll tick actually reaches the bot instead of
// repeatedly hitting the same cached response.
const CACHE_TTL_MS = 8 * 1000;
const FETCH_TIMEOUT_MS = 4000;

const ROSTER_API_URL = process.env.DISCORD_ROSTER_API_URL;
const ROSTER_API_TOKEN = process.env.DISCORD_ROSTER_API_TOKEN;

// Survives a server restart, not just a bot blip while the process stays up
// (the in-memory `cache` below already handles that case fine - see the
// `if (cache) return cache;` branch in fetchRoster). Without this, a
// restart that happens to land while the bot is unreachable throws away a
// perfectly good last-known roster and shows the full "unavailable" empty
// state until the bot answers again, even though nothing about the roster
// itself actually changed.
const PERSIST_PATH = path.join(__dirname, "..", "data", "team-roster-cache.json");

function persistRoster(groups) {
  fs.writeFile(PERSIST_PATH, JSON.stringify({ groups, cachedAt: Date.now() }), (err) => {
    if (err) console.warn("discordWidget: failed to persist roster cache:", err.message);
  });
}

function readPersistedRoster() {
  try {
    const raw = fs.readFileSync(PERSIST_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.groups)) return null;
    return parsed;
  } catch {
    return null; // No file yet, or it's corrupt - either way, nothing to fall back to.
  }
}

let cache = null;
// The one bot request in flight, shared by every page load that arrives
// while it is running, so a busy Team page makes one call to the bot, not one
// per visitor.
let inFlight = null;

async function fetchRoster() {
  if (cache && cache.expiresAt > Date.now()) {
    return cache;
  }
  if (!inFlight) {
    inFlight = fetchRosterNow().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function fetchRosterNow() {

  if (!ROSTER_API_URL || !ROSTER_API_TOKEN) {
    // Not configured - fail the same way an unreachable bot does, rather
    // than a distinct third state the frontend would need to know about.
    cache = { groups: [], expiresAt: Date.now() + CACHE_TTL_MS, disabled: true };
    return cache;
  }

  try {
    const res = await fetch(ROSTER_API_URL, {
      headers: { Authorization: `Bearer ${ROSTER_API_TOKEN}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) {
      throw new Error(`status ${res.status}`);
    }
    const body = await res.json();
    // Defensive normalization rather than trusting the bot's shape blindly -
    // it's a separate process/repo, so a future change on that side fails
    // closed here (empty roster) instead of the website throwing on it.
    const groups = Array.isArray(body.groups)
      ? body.groups.map((g) => ({
          name: String(g && g.name),
          members: Array.isArray(g && g.members)
            ? g.members.map((m) => ({
                discordId: String(m.discordId),
                online: Boolean(m.online),
                username: m.username || null,
                avatarUrl: m.avatarUrl || null
              }))
            : []
        }))
      : [];
    cache = { groups, expiresAt: Date.now() + CACHE_TTL_MS, disabled: false };
    persistRoster(groups);
    return cache;
  } catch (e) {
    console.warn("discordWidget: roster API fetch failed (is the bot running?):", e.message);

    if (cache) {
      // Keep showing the last good roster, and wait a full cache period
      // before asking the bot again. Before, an expired cache was returned
      // without a new expiry, so while the bot was down every single Team
      // page load waited the full 4 second timeout.
      cache = { ...cache, expiresAt: Date.now() + CACHE_TTL_MS };
      return cache;
    }

    const persisted = readPersistedRoster();
    if (persisted) {
      console.warn(
        `discordWidget: falling back to the roster cached on disk from ${new Date(persisted.cachedAt).toISOString()}`
      );
      cache = { groups: persisted.groups, expiresAt: Date.now() + CACHE_TTL_MS, disabled: false, stale: true };
      return cache;
    }

    cache = { groups: [], expiresAt: Date.now() + 5000, disabled: true };
    return cache;
  }
}

async function getTeamRoster() {
  const { groups, disabled, stale } = await fetchRoster();
  // Field name kept as widgetEnabled (rather than renamed to something like
  // rosterApiEnabled) so server/routes/team.js, js/project.js, and
  // views/pages/project.ejs's #teamWidgetDisabledNotice didn't all need
  // touching for what's an internal data-source swap, not a behavior change.
  return { groups, widgetEnabled: !disabled, stale: Boolean(stale) };
}

module.exports = { getTeamRoster };
