"use strict";

// The ban appeal page (11 Dec 2026): /appeal.html
//
// A banned player can't sign in to the rest of the website. When they sign in
// with Steam, server/routes/auth.js remembers their Steam account as
// req.session.appealSteamId (NOT steamId), which only this page reads. They
// see their ban and a short form. What they send is saved by
// server/lib/banAppealsDb.js, and the Discord bot opens a staff ticket for it
// within a minute (cogs/ban_appeals.py). Staff's answer shows on this page.
//
// The page works with no JavaScript at all: a plain form, sent back to the
// same address. A per-session token in a hidden field stops another site
// sending the form for someone (the sign-in cookie is also SameSite=Lax).

const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const banAppealsDb = require("../lib/banAppealsDb");
const i18n = require("../lib/i18n");
const { rateLimitKey } = require("../lib/clientIp");

const router = express.Router();

const DISCORD_INVITE = "https://discord.gg/your-invite";

// Days and times in UK time, written out in full ("11 December 2026").
function ukDate(seconds) {
  if (!seconds) return "";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }).format(
    new Date(seconds * 1000)
  );
}

function ukDateTime(seconds) {
  if (!seconds) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London"
  }).format(new Date(seconds * 1000));
}

const SCOPE_TEXT = {
  all: "Everything: the launcher, matches and this website",
  launcher: "The launcher and this website",
  matchmaking: "Matchmaking and this website"
};

function banForPage(ban) {
  return {
    reason: ban.reason || "No reason was written down.",
    scope: SCOPE_TEXT[ban.scope] || SCOPE_TEXT.all,
    since: ukDate(ban.createdAt),
    ends: ban.expiresAt ? ukDateTime(ban.expiresAt) + " (UK time)" : "Never (permanent)"
  };
}

const ERROR_TEXT = {
  answer_short:
    "Please tell staff a bit more. Write at least a couple of full sentences about why your ban should be lifted.",
  not_true: "Please tick the box to say that what you wrote is true.",
  waiting: "You already have an appeal waiting for staff. You will see their answer on this page.",
  too_soon: "You can't send another appeal yet.",
  not_banned: "This Steam account has no active ban, so there is nothing to appeal.",
  closed: "Ban appeals are not open yet. Please try again later.",
  expired_form: "This page was open for too long, so nothing was sent. Please press Send appeal again.",
  failed: "Something went wrong and your appeal was not sent. Please try again in a few minutes."
};

function formToken(req) {
  if (!req.session.appealFormToken) {
    req.session.appealFormToken = crypto.randomBytes(24).toString("hex");
  }
  return req.session.appealFormToken;
}

function tokenMatches(req, sent) {
  const want = req.session.appealFormToken;
  if (typeof want !== "string" || typeof sent !== "string" || want.length !== sent.length) return false;
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sent));
}

// The Steam account this page is about: a banned player's appeal sign-in, or
// an ordinary signed-in player (who will just be told there is no ban).
function appealSteamId(req) {
  return req.session.appealSteamId || req.session.steamId || null;
}

async function steamName(steamId) {
  // Never throws. The same name as everywhere else on the site.
  const playerCard = require("../lib/playerCard");
  return (await playerCard.getPlayerCard(steamId)).personaName || "";
}

// Everything views/appeal.ejs needs.
async function pageModel(req, { error = null, values = null } = {}) {
  const steamId = appealSteamId(req);
  const model = {
    noindex: true,
    mode: "signin",
    discordInvite: DISCORD_INVITE,
    signInUrl: "/auth/steam?redirect=" + encodeURIComponent("/appeal.html"),
    sent: req.query && req.query.sent === "1",
    error: error ? ERROR_TEXT[error] || ERROR_TEXT.failed : null,
    values: values || { discordName: "", answer: "", extra: "" },
    maxAnswer: banAppealsDb.MAX_ANSWER,
    maxExtra: banAppealsDb.MAX_EXTRA,
    maxDiscord: banAppealsDb.MAX_DISCORD,
    bans: [],
    latest: null,
    nextAllowed: "",
    token: "",
    steamId: "",
    steamName: "",
    appealSignIn: false
  };
  // 23 Dec 2026: the two accepted-appeal status lines are in the visitor's
  // language (saved choice, else browser); the rest of the page is English.
  const words = i18n.pageLocals(i18n.pickForHome(req, "appeal"), "appeal");
  model.statusT = words.t;
  model.statusLang = words.lang;
  model.statusDir = words.langDir;
  if (!steamId) return model;

  model.steamId = steamId;
  model.appealSignIn = Boolean(req.session.appealSteamId && !req.session.steamId);
  // The hidden token is on every form on the page (the appeal and "Not you?").
  model.token = formToken(req);
  let state;
  try {
    [state, model.steamName] = await Promise.all([banAppealsDb.getAppealState(steamId), steamName(steamId)]);
  } catch (e) {
    console.error("appeal page: could not read the appeal state for " + steamId + ":", e.message);
    model.mode = "error";
    return model;
  }

  model.bans = state.bans.map(banForPage);
  if (state.latest) {
    model.latest = {
      status: state.latest.status,
      sentOn: ukDate(state.latest.createdAt),
      decidedOn: ukDate(state.latest.decidedAt),
      staffReply: state.latest.staffReply,
      // Accepted, but a ban from after the appeal is still on: staff did not
      // lift that one, so the page must not say the ban is about to go.
      newerBan: state.latest.status === "accepted" &&
        state.bans.some((ban) => ban.createdAt > state.latest.createdAt)
    };
  }
  model.nextAllowed = state.nextAllowedAt ? ukDate(state.nextAllowedAt) : "";

  if (!state.ready) model.mode = "closed";
  else if (!state.bans.length) model.mode = "notbanned";
  else if (state.waiting) model.mode = "waiting";
  else if (state.canAppeal) model.mode = "form";
  else model.mode = "decided";

  return model;
}

router.get("/appeal", (req, res) => res.redirect(301, "/appeal.html"));
router.get("/ban-appeal", (req, res) => res.redirect(301, "/appeal.html"));

router.get("/appeal.html", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.render("appeal", await pageModel(req));
  } catch (e) {
    next(e);
  }
});

// Signs the appeal sign-in out again ("Not you?"), so another Steam account
// can be used on a shared PC. Leaves an ordinary website sign-in alone.
router.post("/appeal/sign-out", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
  if (!tokenMatches(req, req.body && req.body.token)) return res.redirect(303, "/appeal.html");
  delete req.session.appealSteamId;
  delete req.session.appealFormToken;
  req.session.save(() => res.redirect(303, "/appeal.html"));
});

// Ten sends per address every 15 minutes is far more than anyone needs: one
// appeal can wait at a time anyway.
const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey
});

router.post("/appeal.html", sendLimiter, express.urlencoded({ extended: false, limit: "16kb" }), async (req, res, next) => {
  const body = req.body || {};
  const values = {
    discordName: String(body.discordName || "").slice(0, banAppealsDb.MAX_DISCORD),
    answer: String(body.answer || "").slice(0, banAppealsDb.MAX_ANSWER),
    extra: String(body.extra || "").slice(0, banAppealsDb.MAX_EXTRA)
  };
  try {
    res.set("Cache-Control", "no-store");
    const steamId = appealSteamId(req);
    if (!steamId) return res.redirect(303, "/appeal.html");

    const again = async (error) => res.status(400).render("appeal", await pageModel(req, { error, values }));
    if (!tokenMatches(req, body.token)) return again("expired_form");
    if (body.truthful !== "yes") return again("not_true");

    let result;
    try {
      result = await banAppealsDb.submitAppeal(steamId, values);
    } catch (e) {
      console.error("appeal page: saving an appeal for " + steamId + " failed:", e.message);
      return again("failed");
    }
    if (!result || !result.ok) return again((result && result.error) || "failed");

    // A new token for the next form, so a reload can't send this one twice.
    delete req.session.appealFormToken;
    req.session.save(() => res.redirect(303, "/appeal.html?sent=1"));
  } catch (e) {
    next(e);
  }
});

module.exports = router;
module.exports.ukDate = ukDate;
