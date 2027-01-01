// Conversations, messages, read.

"use strict";

const express = require("express");
const chatDb = require("../lib/chatDb");
const playerPictures = require("../lib/playerPictures");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

function isSteamId(value) {
  return typeof value === "string" && /^\d{17}$/.test(value);
}

router.get("/conversations", async (req, res) => {
  try {
    const conversations = await chatDb.listConversations(req.session.steamId);
    let avatars = new Map();
    try {
      avatars = await playerPictures.getPictures(conversations.map((c) => c.steamId));
    } catch (e) {
      console.error("Failed to fetch avatars for chat conversations:", e.message);
    }
    res.json({
      conversations: conversations.map((c) => ({
        ...c,
        avatarUrl: (avatars.get(c.steamId) && avatars.get(c.steamId).avatarUrl) || null,
        personaName: c.personaName || (avatars.get(c.steamId) && avatars.get(c.steamId).personaName) || null
      }))
    });
  } catch (e) {
    console.error("Failed to list chat conversations:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/:steamId/messages", async (req, res) => {
  try {
    if (!isSteamId(req.params.steamId)) return res.status(400).json({ error: "invalid_steam_id" });
    const messages = await chatDb.listMessages(req.session.steamId, req.params.steamId, 100);
    res.json({ messages });
  } catch (e) {
    console.error("Failed to load chat messages:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/:steamId/messages", async (req, res) => {
  try {
    if (!isSteamId(req.params.steamId)) return res.status(400).json({ error: "invalid_steam_id" });
    const body = typeof req.body.body === "string" ? req.body.body : "";
    const result = await chatDb.sendMessage(req.session.steamId, req.params.steamId, body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true, message: result.message });
  } catch (e) {
    console.error("Failed to send chat message:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/:steamId/read", async (req, res) => {
  try {
    if (!isSteamId(req.params.steamId)) return res.status(400).json({ error: "invalid_steam_id" });
    await chatDb.markRead(req.session.steamId, req.params.steamId);
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to mark chat thread read:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
