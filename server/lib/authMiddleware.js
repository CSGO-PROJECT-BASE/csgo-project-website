// The gate on pages and answers: signed in, a member, an admin, not banned.

"use strict";

const whitelistDb = require("./whitelistDb");
const adminDb = require("./adminDb");
const { isSafeRedirect } = require("./safeRedirect");

function requireAuth(req, res, next) {
  if (req.session.steamId) {
    return next();
  }
  const target = isSafeRedirect(req.originalUrl) ? req.originalUrl : "/pages/app.html";
  res.redirect(`/pages/login.html?redirect=${encodeURIComponent(target)}`);
}

// Where a player who is turned away is sent. A banned account gets its own
// plain message (10 Nov 2026).
function deniedPage(status) {
  return status === whitelistDb.STATUS_BANNED ? "/access-denied.html?reason=banned" : "/access-denied.html";
}

async function requireWhitelist(req, res, next) {
  const status = await whitelistDb.getAccessStatus(req.session.steamId);
  if (status === whitelistDb.STATUS_ALLOWED) {
    return next();
  }
  req.session.destroy(() => {
    res.redirect(deniedPage(status));
  });
}

function requireAuthApi(req, res, next) {
  if (req.session.steamId) {
    return next();
  }
  res.status(401).json({ error: "not_authenticated" });
}

async function requireWhitelistApi(req, res, next) {
  const status = await whitelistDb.getAccessStatus(req.session.steamId);
  if (status === whitelistDb.STATUS_ALLOWED) {
    return next();
  }
  if (status === whitelistDb.STATUS_BANNED) {
    const answer = () => res.status(403).json({ error: "banned", message: "This Steam account is banned from CS:GO Project." });
    if (req.session && typeof req.session.destroy === "function") {
      return req.session.destroy(answer);
    }
    return answer();
  }
  res.status(403).json({ error: "not_whitelisted" });
}

// Sits after requireAuth/requireWhitelist in the chain (both already
// confirm req.session.steamId is a real, whitelisted account) - this only
// adds the extra admin_whitelist check on top. Redirects rather than 403s,
// same as requireWhitelist, since this guards a full page (/pages/admin.html),
// not an API call.
async function requireAdmin(req, res, next) {
  const admin = await adminDb.isAdmin(req.session.steamId);
  if (admin) {
    return next();
  }
  res.redirect("/pages/app.html");
}

async function requireAdminApi(req, res, next) {
  const admin = await adminDb.isAdmin(req.session.steamId);
  if (admin) {
    return next();
  }
  res.status(403).json({ error: "not_admin" });
}

module.exports = {
  requireAuth,
  requireWhitelist,
  requireAuthApi,
  requireWhitelistApi,
  requireAdmin,
  requireAdminApi
};
