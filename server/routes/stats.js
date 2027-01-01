// Home summary, profile, leaderboard, About.

"use strict";

const express = require("express");
const eloDb = require("../lib/eloDb");
const friendsDb = require("../lib/friendsDb");
const profileDb = require("../lib/profileDb");
const playerPictures = require("../lib/playerPictures");
const playerCard = require("../lib/playerCard");
const donationsDb = require("../lib/donationsDb");
const adminDb = require("../lib/adminDb");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

router.get("/home-summary", async (req, res) => {
  try {
    const steamId = req.session.steamId;
    // Same reasoning as /me below: friends presence is a nice-to-have on the
    // home page, not core data. It shouldn't be able to take profile/match
    // data down with it if the friends DB call fails independently.
    const [profile, recentMatches, friends, career, joinedAt] = await Promise.all([
      eloDb.getEloProfile(steamId),
      // Was limit 1 (a single match for the ticker's "Recent Match" stat) -
      // bumped to 4 so the dashboard's recent-matches feed has enough rows
      // to show without a second round-trip. recentMatch (singular, first
      // element) is kept alongside the array for the existing ticker stat.
      eloDb.getMatchHistory(steamId, 4),
      friendsDb.getFriendsPresence(steamId).catch((e) => {
        console.error("Failed to load friends presence for home summary:", e.message);
        return { total: 0, online: 0 };
      }),
      // Win rate/K-D for the dashboard's 4-tile stat strip - same helper the
      // profile page already uses for its own ticker, best-effort like the
      // other secondary widgets above so a failure here can't take down the
      // core profile/match data the rest of the page depends on.
      eloDb.getCareerStats(steamId).catch((e) => {
        console.error("Failed to load career stats for home summary:", e.message);
        return null;
      }),
      // "Member since" chip on the dashboard's identity hero - same lookup
      // /me already does for the Profile about-card, best-effort here too.
      profileDb.getJoinedAt(steamId).catch((e) => {
        console.error("Failed to load joinedAt for home summary:", e.message);
        return null;
      })
    ]);
    const shown = eloDb.hidePlacementRatings(recentMatches);
    res.json({ profile, recentMatch: shown[0] || null, recentMatches: shown, friends, career, joinedAt });
  } catch (e) {
    console.error("Failed to load home summary:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Shared by /me and /player/:steamId - the only difference between "your own
// profile" and "viewing someone else's" is whose steamId goes in, and that
// the someone-else route never exposes a way to write about-info back (the
// POST /about route below always writes to req.session.steamId, never a
// param, so a viewer can only ever edit their own row regardless).
async function loadProfileBundle(steamId) {
  // About-card data (joinedAt/overrides/steamProfile) is best-effort - the
  // write DB grant for website_player_profile may not be applied yet, and
  // Steam profile lookups can fail independently. None of that should ever
  // be able to take down the elo/career/match data the rest of the page
  // depends on, so each is caught on its own instead of sharing the
  // Promise.all with the calls that must succeed.
  // 5 Oct 2026: membership and staff, for the colour of the name and the
  // badges beside it. Best-effort like the About card: before the membership
  // setup has been run on the VPS this simply says "ordinary player".
  const [profile, career, matches, joinedAt, overrides, steamProfile, roles, staff] = await Promise.all([
    eloDb.getEloProfile(steamId),
    eloDb.getCareerStats(steamId),
    eloDb.getMatchHistory(steamId, 100),
    profileDb.getJoinedAt(steamId).catch((e) => { console.error("Failed to load joinedAt:", e.message); return null; }),
    profileDb.getAboutOverrides(steamId).catch((e) => { console.error("Failed to load about overrides:", e.message); return null; }),
    playerCard.getPlayerCard(steamId),
    donationsDb.getRoleSummary(steamId).catch(() => null),
    adminDb.isAdmin(steamId).catch(() => false)
  ]);
  const role = roles && (roles.role === "donator" || roles.role === "supporter") ? roles.role : "player";
  return {
    // "donator" is shown as Supporter and "supporter" as Supporter+.
    flair: { role, staff: staff === true },
    profile,
    career,
    // Done here as well as in eloDb so placement ratings stay hidden even
    // while the VPS copy of the server folder is an older one.
    matches: eloDb.hidePlacementRatings(matches),
    steamId,
    personaName: (steamProfile && steamProfile.personaName) || null,
    avatarUrl: (steamProfile && steamProfile.avatarUrl) || null,
    about: {
      joinedAt,
      // Steam only reports loccountrycode when the viewer's profile privacy
      // allows it - null (shown as "-") otherwise. No self-report override
      // for country; map/style always come from website_player_profile.
      country: (steamProfile && steamProfile.countryCode) || null,
      favoriteMap: overrides ? overrides.favoriteMap : null,
      playStyle: overrides ? overrides.playStyle : null
    }
  };
}

router.get("/me", async (req, res) => {
  try {
    res.json(await loadProfileBundle(req.session.steamId));
  } catch (e) {
    console.error("Failed to load stats for current user:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// Read-only view of another player's profile - same shape as /me. Any
// authenticated, whitelisted user can view any other (consistent with the
// leaderboard already showing everyone's rating/persona publicly); nothing
// here lets a viewer write to the viewed player's data.
router.get("/player/:steamId", async (req, res) => {
  const steamId = req.params.steamId;
  if (!/^\d{17}$/.test(steamId)) {
    return res.status(400).json({ error: "invalid_steam_id" });
  }
  try {
    res.json(await loadProfileBundle(steamId));
  } catch (e) {
    console.error("Failed to load stats for player " + steamId + ":", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/about", async (req, res) => {
  try {
    const steamId = req.session.steamId;
    const { favoriteMap, playStyle } = req.body || {};
    await profileDb.upsertAbout(steamId, { favoriteMap, playStyle });
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to update about profile:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

// ?mode=competitive (default), wingman or league. The first two are player
// ladders with the same shape; league is a team ladder (see eloDb.js).
router.get("/leaderboard", async (req, res) => {
  const mode = ["competitive", "wingman", "league"].includes(req.query.mode) ? req.query.mode : "competitive";
  try {
    if (mode === "league") {
      const league = await eloDb.getLeagueLeaderboard();
      return res.json({ mode, season: league.season, teams: league.teams });
    }

    const players = await eloDb.getLeaderboard(200, mode);

    let avatars = new Map();
    try {
      avatars = await playerPictures.getPictures(players.map((p) => p.steamId));
    } catch (e) {
      console.error("Failed to fetch leaderboard avatars:", e.message);
    }

    res.json({
      mode,
      players: players.map((p) => ({
        ...p,
        avatarUrl: (avatars.get(p.steamId) && avatars.get(p.steamId).avatarUrl) || null,
        personaName: p.personaName || (avatars.get(p.steamId) && avatars.get(p.steamId).personaName) || null
      }))
    });
  } catch (e) {
    console.error("Failed to load leaderboard:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
