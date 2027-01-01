// Steam sign-in, there and back. A banned player may only see the appeal page.

"use strict";

const express = require("express");
const steamOpenId = require("../lib/steamOpenId");
const whitelistDb = require("../lib/whitelistDb");
const { isSafeRedirect } = require("../lib/safeRedirect");

const router = express.Router();

// SITE_URL must be an explicitly-configured, trusted value here - it feeds
// straight into the OpenID realm/return_to Steam redirects back to. Falling
// back to a value derived from the request's Host header would let that
// header (client-controlled, and only as trustworthy as the proxy in front
// of this app) influence where the authentication assertion is sent.
function requireSiteUrl(res) {
  const siteUrl = process.env.SITE_URL;
  if (!siteUrl) {
    console.error("SITE_URL is not set - refusing to start a Steam login (see .env.example).");
    res.status(500).type("text").send("Login is temporarily unavailable. Please try again later.");
    return null;
  }
  return siteUrl;
}

// The host part of SITE_URL, for example "example.com".
function siteHost(siteUrl) {
  try {
    return new URL(siteUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

router.get("/steam", (req, res) => {
  const siteUrl = requireSiteUrl(res);
  if (!siteUrl) {
    return;
  }

  // Steam always sends the player back to SITE_URL. The session cookie only
  // belongs to the address the player started on, so a login started on
  // www.example.com came back to example.com with no
  // session, failed, and then worked on the second try (by then the player
  // was on the right address). Start every login on the SITE_URL address.
  // "canon=1" stops this ever bouncing more than once.
  const wantHost = siteHost(siteUrl);
  const gotHost = String(req.get("host") || "").toLowerCase();
  if (wantHost && gotHost && gotHost !== wantHost && req.query.canon !== "1") {
    const params = new URLSearchParams();
    if (typeof req.query.redirect === "string") {
      params.set("redirect", req.query.redirect);
    }
    params.set("canon", "1");
    return res.redirect(siteUrl + "/auth/steam?" + params.toString());
  }

  const requested = req.query.redirect;
  req.session.postLoginRedirect = isSafeRedirect(requested) ? requested : "/pages/app.html";

  const state = steamOpenId.generateState();
  req.session.steamAuthState = state;

  const authUrl = steamOpenId.buildAuthUrl({
    realm: siteUrl,
    returnTo: siteUrl + "/auth/steam/callback",
    state
  });

  // Save the login check before sending the player to Steam. Without this the
  // redirect went out first and the save finished afterwards, so a slow save
  // to the session store could lose the check and fail the login.
  req.session.save(() => res.redirect(authUrl));
});

router.get("/steam/callback", async (req, res) => {
  const expectedState = req.session.steamAuthState;
  delete req.session.steamAuthState;

  const steamId = await steamOpenId.verifyAssertion(req.query, expectedState);
  const target = req.session.postLoginRedirect || "/pages/app.html";
  delete req.session.postLoginRedirect;

  if (!steamId) {
    return res.redirect("/pages/login.html?error=steam_auth_failed");
  }

  const status = await whitelistDb.getAccessStatus(steamId);
  if (status === whitelistDb.STATUS_BANNED) {
    // Ban appeals (11 Dec 2026): a banned player still can't use the site,
    // but the appeal page needs to know which Steam account this is. It is
    // kept as appealSteamId, which nothing but server/routes/appeal.js reads
    // (every other page checks steamId). A fresh session first, so nothing
    // from before the sign-in carries over.
    return req.session.regenerate((err) => {
      if (err) {
        console.error("Session regenerate error (banned sign-in):", err);
        return res.redirect("/access-denied.html?reason=banned");
      }
      req.session.appealSteamId = steamId;
      req.session.save(() => res.redirect(target === "/appeal.html" ? "/appeal.html" : "/access-denied.html?reason=banned"));
    });
  }
  if (status !== whitelistDb.STATUS_ALLOWED) {
    if (target === "/verify.html" || target === "/messages.html") {
      // Verify on the website (22 Dec 2026): someone who is not in yet does
      // the join check there. Their Steam account is kept as verifySteamId,
      // which nothing but server/routes/verify.js reads (every other page
      // checks steamId), like the ban appeal page. A fresh session first.
      return req.session.regenerate((err) => {
        if (err) {
          console.error("Session regenerate error (verify sign-in):", err);
          return res.redirect("/verify.html");
        }
        req.session.verifySteamId = steamId;
        // The messages page (22 Dec 2026) accepts this sign-in too.
        req.session.save(() => res.redirect(target));
      });
    }
    return res.redirect("/access-denied.html");
  }

  req.session.regenerate((err) => {
    if (err) {
      console.error("Session regenerate error:", err);
      return res.redirect("/pages/login.html?error=steam_auth_failed");
    }
    req.session.steamId = steamId;
    // Save the signed-in session before sending the player on. Without this
    // the next page loaded straight away and asked "am I signed in?" before
    // the save had reached the session store, got "no", and sent the player
    // back to the login page - the "have to sign in twice" bug.
    req.session.save((saveErr) => {
      if (saveErr) {
        console.error("Session save error after Steam login:", saveErr);
      }
      res.redirect(target);
    });
  });
});

module.exports = router;
