"use strict";

// Verify on the website (22 Dec 2026): /verify.html
//
// For players who can't use Discord (it is blocked in Russia). They sign in
// with Steam, fill in the same short form as the Discord one, and the Discord
// bot runs exactly the same check (server/lib/verifyBot.js). When they pass,
// the invite code shows here with Copy and "Open the launcher". When staff
// need to look, the page says so; staff's question, the answer and the code
// show here when they come back and sign in again. No email, no Discord.
//
// The sign-in: server/routes/auth.js remembers a not-yet-member's Steam
// account as req.session.verifySteamId (NOT steamId), which only this page
// reads, like the ban appeal page does. Banned accounts never get here.
//
// Works with no JavaScript: plain forms sent back to this address with a
// per-session token, and a page that reloads itself while the check runs.
// js/verify.js only adds the Copy button.

const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const verifyBot = require("../lib/verifyBot");
const { clientIp, rateLimitKey } = require("../lib/clientIp");

const router = express.Router();

const DISCORD_INVITE = "https://discord.gg/your-invite";
const CODE_SHAPE = /^[A-Za-z0-9-]{4,40}$/;
const LIMITS = { faceit: 100, fastcup: 200, found: 200, hopes: 1000, answer: 1000 };

function ukDateTime(seconds) {
  if (!seconds) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London"
  }).format(new Date(seconds * 1000));
}

const ERROR_TEXT = {
  missing: "Please answer both questions: how you found us, and what you hope to see.",
  expired_form: "This page was open for too long, so nothing was sent. Please press the button again.",
  no_question: "There's no question from staff waiting for an answer.",
  empty_answer: "Please write your answer first.",
  failed: "Something went wrong and nothing was sent. Please try again in a few minutes."
};

function formToken(req) {
  if (!req.session.verifyFormToken) {
    req.session.verifyFormToken = crypto.randomBytes(24).toString("hex");
  }
  return req.session.verifyFormToken;
}

function tokenMatches(req, sent) {
  const want = req.session.verifyFormToken;
  if (typeof want !== "string" || typeof sent !== "string" || want.length !== sent.length) return false;
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sent));
}

async function steamName(steamId) {
  try {
    const steamApi = require("../lib/steamApi");
    const summary = await steamApi.getPlayerSummary(steamId);
    return summary.personaName || "";
  } catch {
    return "";
  }
}

function clip(value, limit) {
  return String(value == null ? "" : value).slice(0, limit);
}

// Everything views/verify.ejs needs.
async function pageModel(req, { error = null, values = null } = {}) {
  const steamId = req.session.verifySteamId || null;
  const model = {
    noindex: true,
    mode: "signin",
    discordInvite: DISCORD_INVITE,
    signInUrl: "/auth/steam?redirect=" + encodeURIComponent("/verify.html"),
    error: error ? ERROR_TEXT[error] || ERROR_TEXT.failed : null,
    values: values || { faceit: "", fastcup: "", found: "", hopes: "", answer: "" },
    limits: LIMITS,
    state: null,
    token: "",
    steamId: "",
    steamName: "",
    when: ukDateTime,
    code: "",
    codeUntil: 0,
    launcherLink: ""
  };
  if (req.session.steamId) {
    // Already signed in as a member: they have their way in.
    model.mode = "member";
    return model;
  }
  if (!verifyBot.isConfigured()) {
    model.mode = "closed";
    return model;
  }
  if (!steamId) return model;

  model.steamId = steamId;
  model.token = formToken(req);
  let state;
  try {
    [state, model.steamName] = await Promise.all([verifyBot.getState(steamId), steamName(steamId)]);
  } catch (e) {
    console.error("verify page: could not read the check for " + steamId + ":", e.code || e.message);
    model.mode = e.code === "not_set_up" ? "closed" : "error";
    return model;
  }
  model.state = state;
  if (state.status === "approved" && typeof state.code === "string" && CODE_SHAPE.test(state.code)) {
    model.code = state.code;
    model.codeUntil = Number(state.codeUntil) || 0;
    model.launcherLink = "csgoproject://invite/" + encodeURIComponent(state.code);
  }
  const now = Date.now() / 1000;
  const canTry = !state.nextTryAt || state.nextTryAt <= now;
  if (state.status === "not_applied") model.mode = "form";
  else if (state.status === "fix") model.mode = canTry ? "fixform" : "fix";
  else if (state.status === "denied") model.mode = state.retryAt && state.retryAt > now ? "denied" : "form";
  else model.mode = state.status; // checking, review, approved
  return model;
}

router.get("/verify", (req, res) => res.redirect(301, "/verify.html"));

// Review 23 Dec 2026: opening the page asks the bot and Steam, so it has a
// limit of its own (it reloads itself every 8 seconds while a check runs).
const viewLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 90,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey
});

router.get("/verify.html", viewLimiter, async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    const model = await pageModel(req);
    if (model.mode === "checking") res.set("Refresh", "8");
    res.render("verify", model);
  } catch (e) {
    next(e);
  }
});

// "Not you?": signs the verify sign-in out, for a shared PC.
router.post("/verify/sign-out", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
  if (!tokenMatches(req, req.body && req.body.token)) return res.redirect(303, "/verify.html");
  delete req.session.verifySteamId;
  delete req.session.verifyFormToken;
  req.session.save(() => res.redirect(303, "/verify.html"));
});

// The bot keeps its own limits per Steam account and per address; this only
// stops one address hammering the page.
const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey
});

router.post("/verify.html", sendLimiter, express.urlencoded({ extended: false, limit: "8kb" }), async (req, res, next) => {
  const body = req.body || {};
  const values = {
    faceit: clip(body.faceit, LIMITS.faceit).trim(),
    fastcup: clip(body.fastcup, LIMITS.fastcup).trim(),
    found: clip(body.found, LIMITS.found).trim(),
    hopes: clip(body.hopes, LIMITS.hopes).trim(),
    answer: ""
  };
  try {
    res.set("Cache-Control", "no-store");
    const steamId = req.session.verifySteamId;
    if (!steamId || req.session.steamId || !verifyBot.isConfigured()) return res.redirect(303, "/verify.html");
    const again = async (error) => res.status(400).render("verify", await pageModel(req, { error, values }));
    if (!tokenMatches(req, body.token)) return again("expired_form");
    if (!values.found || !values.hopes) return again("missing");
    try {
      await verifyBot.apply(steamId, await steamName(steamId), values, clientIp(req));
    } catch (e) {
      console.error("verify page: sending the form for " + steamId + " failed:", e.code || e.message);
      return again("failed");
    }
    delete req.session.verifyFormToken;
    req.session.save(() => res.redirect(303, "/verify.html"));
  } catch (e) {
    next(e);
  }
});

router.post("/verify/answer", sendLimiter, express.urlencoded({ extended: false, limit: "4kb" }), async (req, res, next) => {
  const body = req.body || {};
  const text = clip(body.answer, LIMITS.answer).trim();
  try {
    res.set("Cache-Control", "no-store");
    const steamId = req.session.verifySteamId;
    if (!steamId || !verifyBot.isConfigured()) return res.redirect(303, "/verify.html");
    const again = async (error) =>
      res.status(400).render("verify", await pageModel(req, { error, values: { faceit: "", fastcup: "", found: "", hopes: "", answer: text } }));
    if (!tokenMatches(req, body.token)) return again("expired_form");
    if (!text) return again("empty_answer");
    try {
      await verifyBot.answer(steamId, text);
    } catch (e) {
      return again(e.code === "no_question" ? "no_question" : "failed");
    }
    delete req.session.verifyFormToken;
    req.session.save(() => res.redirect(303, "/verify.html"));
  } catch (e) {
    next(e);
  }
});

module.exports = router;
