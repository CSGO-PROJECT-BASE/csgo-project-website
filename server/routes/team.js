// Answers /api/team: the staff list shown on the Project page.

"use strict";

const express = require("express");
const discordWidget = require("../lib/discordWidget");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi);

router.get("/", async (req, res) => {
  try {
    const roster = await discordWidget.getTeamRoster();
    res.json(roster);
  } catch (e) {
    console.error("Failed to load team roster:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
