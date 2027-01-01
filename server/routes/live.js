"use strict";

// GET /api/live (2 Nov 2026): the live player numbers on the home page.
// Public. -> { players, online, searching, inMatch, minuteAt, fresh }
// See server/lib/liveNumbersDb.js.

const express = require("express");
const liveNumbersDb = require("../lib/liveNumbersDb");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const numbers = await liveNumbersDb.getLiveNumbers();
    res.set("Cache-Control", "public, max-age=30");
    res.json(numbers);
  } catch (e) {
    console.error("live: could not read the player numbers:", e.message);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
