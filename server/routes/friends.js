// The answers behind the friends page: list, search, ask, accept and remove.

"use strict";

const express = require("express");
const friendsDb = require("../lib/friendsDb");
const playerPictures = require("../lib/playerPictures");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

async function withAvatars(entries) {
  if (!entries.length) return entries;
  let avatars = new Map();
  try {
    avatars = await playerPictures.getPictures(entries.map((e) => e.steamId));
  } catch (e) {
    console.error("Failed to fetch avatars for friends list:", e.message);
  }
  return entries.map((e) => ({
    ...e,
    avatarUrl: (avatars.get(e.steamId) && avatars.get(e.steamId).avatarUrl) || null,

    personaName: e.personaName || (avatars.get(e.steamId) && avatars.get(e.steamId).personaName) || null
  }));
}

router.get("/", async (req, res) => {
  try {
    const links = await friendsDb.listFriendLinks(req.session.steamId);
    res.json({ friends: await withAvatars(links) });
  } catch (e) {
    console.error("Failed to list friends:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/search", async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 64) : "";
    if (!q) return res.json({ players: [] });
    const results = await friendsDb.searchPlayers(q, req.session.steamId);
    res.json({ players: await withAvatars(results) });
  } catch (e) {
    console.error("Failed to search players:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/request", async (req, res) => {
  try {
    const targetSteamId = typeof req.body.steamId === "string" ? req.body.steamId : "";
    if (!/^\d{17}$/.test(targetSteamId)) {
      return res.status(400).json({ error: "invalid_steam_id" });
    }
    const result = await friendsDb.sendFriendRequest(req.session.steamId, targetSteamId);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to send friend request:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/accept", async (req, res) => {
  try {
    const fromSteamId = typeof req.body.steamId === "string" ? req.body.steamId : "";
    if (!/^\d{17}$/.test(fromSteamId)) {
      return res.status(400).json({ error: "invalid_steam_id" });
    }
    const result = await friendsDb.acceptFriendRequest(req.session.steamId, fromSteamId);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to accept friend request:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/remove", async (req, res) => {
  try {
    const otherSteamId = typeof req.body.steamId === "string" ? req.body.steamId : "";
    if (!/^\d{17}$/.test(otherSteamId)) {
      return res.status(400).json({ error: "invalid_steam_id" });
    }
    await friendsDb.removeFriendLink(req.session.steamId, otherSteamId);
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to remove friend:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
