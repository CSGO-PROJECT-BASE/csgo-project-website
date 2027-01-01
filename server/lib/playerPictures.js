"use strict";

// Players' pictures (23 Dec 2026), in this order:
//   1. the Steam address our own host saved,
//   2. asking Steam, slowly (steamApi.js), only for players with none saved,
//   3. nothing, and the page shows the stand-in.
// Never throws because of the saved ones: when they cannot be read (an older
// database, or the VPS part not updated yet) everyone goes to step 2.

const steamApi = require("./steamApi");
const playerPicturesDb = require("./playerPicturesDb");

const AGAIN_MS = 5 * 60 * 1000;
const REST_MS = 60 * 1000;
const WAIT_MS = 1500;
const LOG_EVERY_MS = 60 * 60 * 1000;
const MAX_REMEMBERED = 5000;

const remembered = new Map(); // steamId -> { url (null: none saved), at }
let restUntil = 0;
let lastLogAt = -Infinity;

function remember(steamId, url) {
  remembered.delete(steamId);
  remembered.set(steamId, { url, at: Date.now() });
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
}

async function read(steamIds) {
  try {
    const saved = new Map((await playerPicturesDb.getSavedPictures(steamIds)).map((p) => [p.steamId, p.avatarUrl]));
    // The same check as an address straight from Steam: only Steam's servers.
    for (const id of steamIds) remember(id, steamApi.steamPicture(saved.get(id)));
  } catch (e) {
    restUntil = Date.now() + REST_MS;
    if (Date.now() - lastLogAt > LOG_EVERY_MS) {
      lastLogAt = Date.now();
      console.error("Saved pictures could not be read, asking Steam instead:", e.message);
    }
  }
}

// Map of steamId -> address, only for players with one saved.
async function getSaved(steamIds) {
  const now = Date.now();
  const due = steamIds.filter((id) => !remembered.has(id) || now - remembered.get(id).at > AGAIN_MS);
  if (due.length && now >= restUntil) {
    let timer;
    await Promise.race([read(due), new Promise((resolve) => { timer = setTimeout(resolve, WAIT_MS); })]);
    clearTimeout(timer);
  }
  const out = new Map();
  for (const id of steamIds) {
    const known = remembered.get(id);
    if (known && known.url) out.set(id, known.url);
  }
  return out;
}

// For the lists. Same shape as steamApi.getPlayerSummaries. A player with a
// saved picture has a name in our own database, so none is given for them.
async function getPictures(steamIds) {
  const unique = [...new Set(steamIds)];
  const saved = await getSaved(unique);
  const others = unique.filter((id) => !saved.has(id));
  const out = others.length ? new Map(await steamApi.getPlayerSummaries(others)) : new Map();
  for (const [steamId, avatarUrl] of saved) out.set(steamId, { steamId, personaName: null, avatarUrl });
  return out;
}

module.exports = { getPictures, getSaved };
