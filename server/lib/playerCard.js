"use strict";

// One player's name and picture (23 Dec 2026).
//
// The NAME is ours: players.display_name when the player chose one, their
// stored Steam name otherwise, which is exactly what the launcher shows. The
// lists (leaderboard, friends, chat, skins) already read it the same way.
// Steam's own name is only for someone we have no name for yet, such as a
// first sign-in. The PICTURE is the Steam address our host saved, or else
// comes from Steam now (playerPictures.js).

const steamApi = require("./steamApi");
const adminDb = require("./adminDb");
const playerPictures = require("./playerPictures");

async function nameFromDatabase(steamId) {
  try {
    // With a full Steam ID this reads that one player and nothing else, and
    // the VPS already answers it, so nothing new is needed there.
    const row = (await adminDb.searchPlayers(steamId)).find((p) => p.steamId === steamId);
    return (row && row.personaName) || null;
  } catch (e) {
    console.error("Failed to read a player's name from the database:", e.message);
    return null;
  }
}

async function getPlayerCard(steamId) {
  const [ourName, saved] = await Promise.all([nameFromDatabase(steamId), playerPictures.getSaved([steamId])]);
  const savedPicture = saved.get(steamId) || null;
  // With a name and a picture of our own, Steam is only asked its quick
  // question, for the country on the profile. steamApi.js logs any failure.
  const pages = !(ourName && savedPicture);
  const fromSteam = await steamApi.getPlayerSummary(steamId, { pages }).catch(() => null);
  const card = fromSteam || { steamId, personaName: null, avatarUrl: null, profileUrl: null, countryCode: null };
  return { ...card, personaName: ourName || card.personaName, avatarUrl: savedPicture || card.avatarUrl };
}

module.exports = { getPlayerCard };
