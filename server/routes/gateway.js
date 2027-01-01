"use strict";

// The launcher's way in to the Skins Database and Exchange.
//
// Launchers never talk to this website for these. They talk to the community
// host, which checks who is asking and then asks here on their behalf, so the
// launcher shows exactly what these two pages show.
//
// Who may ask: only a caller holding GATEWAY_TOKEN (the host; the same value is
// gateway_token in its web settings file). Read only.
//
// Mounted before the shared /api limiter and the session middleware: every
// request arrives from the host's one address, so the limit here is per player.

const express = require("express");
const rateLimit = require("express-rate-limit");

const { hasTokenFrom } = require("../lib/internalAuth");
const { rateLimitKey } = require("../lib/clientIp");
const skinsRoutes = require("./skins");
const exchangeRoutes = require("./exchange");

const TOKEN_ENV = "GATEWAY_TOKEN";
const STEAM_ID = /^\d{17}$/;

const router = express.Router();

// Wrong or missing token: limited by address, to slow down guessing. The
// host itself (right token) is never counted.
router.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    skip: (req) => hasTokenFrom(req, TOKEN_ENV)
  })
);

router.use((req, res, next) => {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!hasTokenFrom(req, TOKEN_ENV)) {
    return res.status(401).json({ error: "not_authenticated" });
  }
  const steamId = String(req.get("x-cs-steam-id") || "");
  if (!STEAM_ID.test(steamId)) {
    return res.status(400).json({ error: "invalid_steam_id" });
  }
  // The routes below read the player from the session, as they do for the
  // website's own pages. This request never had one (the session middleware
  // runs after this router): a plain object stands in for it, so nothing is
  // stored and no cookie is sent back.
  req.session = { steamId };
  req.askedSteamId = steamId;
  next();
});

// Per player. One phone screen asks for a few lists at once (the results,
// then the filter choices), so this is more generous than the website's own
// 300 per address.
router.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `gateway:${req.askedSteamId}`
  })
);

router.use("/skins", skinsRoutes);
router.use("/exchange", exchangeRoutes);

// Anything else stops here, so it never falls through to the rest of the
// site (and its session middleware).
router.use((req, res) => {
  res.status(404).json({ error: "not_found" });
});

module.exports = router;
