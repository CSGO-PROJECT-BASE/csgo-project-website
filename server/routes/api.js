// Who am I, exchange rates, sign out.

"use strict";

const express = require("express");
const playerCard = require("../lib/playerCard");
const fxRates = require("../lib/fxRates");
const hostItems = require("../lib/hostItems");
const { requireAuthApi, requireWhitelistApi } = require("../lib/authMiddleware");

const router = express.Router();

router.get("/me", async (req, res, next) => {
  const steamId = req.session.steamId;
  if (!steamId) {
    return res.status(401).json({ authenticated: false });
  }
  return next();
}, requireWhitelistApi, async (req, res) => {
  const steamId = req.session.steamId;

  const profile = await playerCard.getPlayerCard(steamId);
  res.json({
    authenticated: true,
    steamId,
    personaName: profile.personaName,
    avatarUrl: profile.avatarUrl,
    profileUrl: profile.profileUrl
  });
});

// Backs the currency selector on the Skins Database and Inventory pages
// (js/util.js's CURRENCIES table). Since 11 Nov 2026 the currencies the
// launcher offers use the launcher's own fixed rates, from the host (see
// server/lib/hostItems.js getCurrencies), so a price converted on the website
// is the same number the launcher shows. js/util.js carries the same rates as
// its fallback. The two the launcher does not offer (BRL, RUB) still use the
// live rates (server/lib/fxRates.js). Whitelist-gated like every other app
// data route on this site.
router.get("/fx-rates", requireAuthApi, requireWhitelistApi, async (req, res) => {
  let live = { rates: {}, fetchedAt: null, stale: true, source: "none" };
  try {
    live = await fxRates.getRates();
  } catch (e) {
    console.error("Failed to load FX rates:", e);
  }
  let launcher = null;
  try {
    launcher = await hostItems.getCurrencies();
  } catch (e) {
    console.error("Failed to load the launcher's exchange rates:", e.message);
  }
  if (!Array.isArray(launcher) || !launcher.length) {
    return res.json({ rates: live.rates || {}, fetchedAt: live.fetchedAt, stale: live.stale, source: live.source, launcherCodes: [] });
  }
  const rates = { ...(live.rates || {}) };
  const launcherCodes = [];
  for (const currency of launcher) {
    if (currency && typeof currency.code === "string" && typeof currency.rateFromUsd === "number") {
      rates[currency.code] = currency.rateFromUsd;
      launcherCodes.push(currency.code);
    }
  }
  res.json({ rates, fetchedAt: Date.now(), stale: false, source: "launcher", launcherCodes });
});

router.post("/logout", (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      console.error("Session destroy error:", err);
    }
    res.clearCookie("cs_sid");
    res.json({ ok: true });
  });
});

module.exports = router;
