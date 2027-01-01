"use strict";

// Messages and tickets for players with no Discord (22 Dec 2026): /messages.html
//
// Players who got in through the website's join check may never have Discord.
// Here they open a ticket, read staff's answers, answer back, and see notices
// from staff. The Discord bot carries everything to and from a staff ticket
// channel (server/lib/messagesDb.js). The launcher's Messages button opens
// this page, and shows a count of unread ones the bot tells the host.
//
// Who can open it: a signed-in player (steamId), or someone still doing the
// website join check (verifySteamId, see server/routes/verify.js). A banned
// sign-in goes to the appeal page instead, as everywhere else.
//
// Works with no JavaScript: plain forms with a per-session token.

const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const messagesDb = require("../lib/messagesDb");
const whitelistDb = require("../lib/whitelistDb");
const { rateLimitKey, clientIp } = require("../lib/clientIp");

const router = express.Router();

const ERROR_TEXT = {
  empty: "Please write your message first.",
  open_already: "You already have a ticket open. Write in that one, and staff will see it.",
  too_many: "You've sent a lot today. Please wait until tomorrow, or write in your open ticket.",
  closed: "That ticket is closed. Open a new one if you still need help.",
  not_yours: "That ticket isn't yours.",
  expired_form: "This page was open for too long, so nothing was sent. Please press the button again.",
  too_long: "Your message is longer than 2,000 letters. Please make it shorter; your words are still in the box.",
  busy: "Staff have a lot of tickets open right now. Please try again in an hour; your words are still in the box.",
  // A timeout can come after the message was saved, so never say "nothing was sent".
  failed: "Something went wrong, so your message may not have been sent. Check your messages below before sending it again."
};
// Long enough for 2,000 letters in any language (form encoding makes one Russian letter 6 bytes).
const KEEP_TYPED = 8000;

function formToken(req) {
  if (!req.session.messagesFormToken) {
    req.session.messagesFormToken = crypto.randomBytes(24).toString("hex");
  }
  return req.session.messagesFormToken;
}

function tokenMatches(req, sent) {
  const want = req.session.messagesFormToken;
  if (typeof want !== "string" || typeof sent !== "string" || want.length !== sent.length) return false;
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sent));
}

function whose(req) {
  return req.session.steamId || req.session.verifySteamId || null;
}

// Round 3 (23 Dec 2026): a scramble of the connection's address, so new tickets
// can be counted per connection without keeping the address.
// Round 4: grouped the same way as the site's other limits (rateLimitKey: a whole
// IPv6 home network counts as one connection).
function connectionTag(req) {
  const ip = String(clientIp(req) ? rateLimitKey(req) : "");
  if (!ip) return "";
  return crypto
    .createHash("sha256")
    .update("cs-messages:" + (process.env.SESSION_SECRET || "") + ":" + ip)
    .digest("hex")
    .slice(0, 32);
}

// Only a signed-in player with a game account may use the last few places.
async function hasAccount(req) {
  if (!req.session.steamId) return false;
  try {
    return await whitelistDb.isWhitelisted(req.session.steamId);
  } catch (e) {
    return false;
  }
}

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

// What the Messages page needs.
async function pageModel(req, { error = null, values = null } = {}) {
  const steamId = whose(req);
  const model = {
    noindex: true,
    mode: "signin",
    signInUrl: "/auth/steam?redirect=" + encodeURIComponent("/messages.html"),
    error: error ? ERROR_TEXT[error] || ERROR_TEXT.failed : null,
    values: values || { topic: "", text: "", reply: "", threadId: "" },
    state: null,
    token: "",
    when: ukDateTime,
    maxBody: messagesDb.MAX_BODY,
    topics: messagesDb.TOPICS,
    busyNow: false
  };
  if (!steamId) return model;
  model.token = formToken(req);
  try {
    model.state = await messagesDb.getThreads(steamId);
  } catch (e) {
    console.error("messages page: could not read the messages for " + steamId + ":", e.message);
    model.mode = "error";
    return model;
  }
  model.mode = model.state.ready ? "list" : "closed";
  if (model.state.ready && model.state.canOpen) {
    model.busyNow = (Number(model.state.openTickets) || 0) >= messagesDb.placesFor(await hasAccount(req));
  }
  return model;
}

router.get("/messages", (req, res) => res.redirect(301, "/messages.html"));

router.get("/messages.html", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    const model = await pageModel(req);
    res.render("messages", model);
    // Seen now: the launcher's count goes back to nothing (the bot sends it, however late they read).
    if (model.mode === "list" && model.state.unread > 0) {
      messagesDb
        .markRead(whose(req), messagesDb.newestStaffAt(model.state))
        .catch((e) => console.warn("messages page: mark read failed:", e.message));
    }
  } catch (e) {
    next(e);
  }
});

const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey
});

const form = express.urlencoded({ extended: false, limit: "64kb" });

router.post("/messages/ticket", sendLimiter, form, async (req, res, next) => {
  const body = req.body || {};
  const values = { topic: String(body.topic || ""), text: String(body.text || "").slice(0, KEEP_TYPED), reply: "", threadId: "" };
  try {
    res.set("Cache-Control", "no-store");
    const steamId = whose(req);
    if (!steamId) return res.redirect(303, "/messages.html");
    const again = async (error) => res.status(400).render("messages", await pageModel(req, { error, values }));
    if (!tokenMatches(req, body.token)) return again("expired_form");
    let result;
    try {
      result = await messagesDb.openTicket(steamId, values.topic, values.text, {
        from: connectionTag(req),
        hasAccount: await hasAccount(req)
      });
    } catch (e) {
      console.error("messages page: opening a ticket for " + steamId + " failed:", e.message);
      return again("failed");
    }
    if (!result.ok) return again(result.error);
    delete req.session.messagesFormToken;
    req.session.save(() => res.redirect(303, "/messages.html"));
  } catch (e) {
    next(e);
  }
});

router.post("/messages/reply", sendLimiter, form, async (req, res, next) => {
  const body = req.body || {};
  const values = { topic: "", text: "", reply: String(body.reply || "").slice(0, KEEP_TYPED), threadId: String(body.threadId || "") };
  try {
    res.set("Cache-Control", "no-store");
    const steamId = whose(req);
    if (!steamId) return res.redirect(303, "/messages.html");
    const again = async (error) => res.status(400).render("messages", await pageModel(req, { error, values }));
    if (!tokenMatches(req, body.token)) return again("expired_form");
    let result;
    try {
      result = await messagesDb.reply(steamId, values.threadId, values.reply);
    } catch (e) {
      if (e.status === 400) return again("not_yours");
      console.error("messages page: a reply from " + steamId + " failed:", e.message);
      return again("failed");
    }
    if (!result.ok) return again(result.error);
    delete req.session.messagesFormToken;
    req.session.save(() => res.redirect(303, "/messages.html#thread-" + encodeURIComponent(values.threadId)));
  } catch (e) {
    next(e);
  }
});

router._forTests = { connectionTag };

module.exports = router;
