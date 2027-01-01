"use strict";

// Bearer-token auth for the internal DB API (server/db-api/index.js) - same
// 401-JSON shape as server/lib/authMiddleware.js's requireAuthApi, but
// checking a shared secret instead of a session, since the only caller here
// is the website itself (possibly running on a different host entirely -
// see deploy/DB-API-DEPLOY.md), not a browser. Mirrors the
// `Authorization: Bearer <token>` convention server/lib/discordWidget.js
// already uses to call a comparable internal service - just on the
// receiving end instead of the calling end this time.

const crypto = require("crypto");

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // Different lengths would throw inside crypto.timingSafeEqual rather than
  // just comparing false - length alone isn't secret, so checking it first
  // doesn't leak anything a same-length attempt's timing wouldn't already.
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function bearerFrom(req) {
  const header = req.headers.authorization || "";
  const match = /^Bearer (.+)$/.exec(header);
  return match ? match[1] : null;
}

// True only when the request carries exactly the token in env var `envName`.
// An unset variable never matches anything.
function hasTokenFrom(req, envName) {
  const expected = process.env[envName];
  if (!expected) return false;
  const given = bearerFrom(req);
  return Boolean(given) && timingSafeEqual(given, expected);
}

// True only when the request carries the exact configured token. Split out
// from the middleware so server/db-api/index.js's rate limiter can use it
// as its `skip` - the limiter exists to slow down token guessing, so it
// must never count (let alone block) the one caller that already has the
// right token, even if that caller happens to share an outbound IP with
// whoever is guessing (shared hosting).
function hasValidBearerToken(req) {
  return hasTokenFrom(req, "INTERNAL_API_TOKEN");
}

// The four callers of the internal DB API each have their own token, so a
// leaked game server config or bot .env can only do what that caller does:
//   INTERNAL_API_TOKEN  the website            -> /rpc, /health
//   BOT_API_TOKEN       the Discord bot        -> /bot/rpc
//   GAME_API_TOKEN      the game servers       -> /game/*
//   HOST_API_TOKEN      the host on the VPS    -> /host/* (24 Dec 2026)
const TOKEN_ENVS = ["INTERNAL_API_TOKEN", "BOT_API_TOKEN", "GAME_API_TOKEN", "HOST_API_TOKEN"];

function hasAnyValidToken(req) {
  return TOKEN_ENVS.some((name) => hasTokenFrom(req, name));
}

// Middleware for one caller's routes. Fails closed: with the variable unset
// every request is refused.
function requireTokenFrom(envName) {
  return function requireToken(req, res, next) {
    if (!process.env[envName]) {
      return res.status(500).json({ error: "server_not_configured" });
    }
    if (!hasTokenFrom(req, envName)) {
      return res.status(401).json({ error: "not_authenticated" });
    }
    next();
  };
}

function requireBearerToken(req, res, next) {
  if (!process.env.INTERNAL_API_TOKEN) {
    // Fails closed - a misconfigured deployment refuses every call rather
    // than accidentally accepting requests with nothing real to check
    // against. server/db-api/index.js also refuses to even start without
    // this set in production; this only matters for local/dev use.
    return res.status(500).json({ error: "server_not_configured" });
  }
  if (!hasValidBearerToken(req)) {
    return res.status(401).json({ error: "not_authenticated" });
  }
  next();
}

module.exports = { requireBearerToken, hasValidBearerToken, hasTokenFrom, hasAnyValidToken, requireTokenFrom };
