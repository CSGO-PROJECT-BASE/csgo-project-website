"use strict";

// developers.example.com (22 Nov 2026): the partner API's docs.
//
// The subdomain points at this same Node app (cPanel shares the main site's
// document root with it), so this one piece of code sorts requests by the
// address they were sent to:
//
//   developers.example.com/...   the files in /developers, and the
//                                         brand font, logo and icon from
//                                         /assets. Nothing else: no sign-in,
//                                         no pages of the main site, no /api.
//   example.com/developers       a redirect to the subdomain.
//
// Everything is plain files, so a change to the docs goes live with the next
// git pull on cPanel like any other page. The API itself is on the host
// (api.example.com/v1/partner), not here.

const path = require("path");
const express = require("express");

const DEVELOPERS_DIR = path.join(__dirname, "..", "..", "developers");
const PUBLIC_ADDRESS = "https://developers.example.com/";

// The names this site answers to. DEVELOPERS_HOSTS in .env can add more
// (comma separated), for example developers.localhost for testing.
function developerHosts() {
  const extra = (process.env.DEVELOPERS_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set(["developers.example.com", ...extra]);
}

// The page calls the API from the browser in "Try it", so the API's address
// is the one place outside this site it may connect to.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' https://api.example.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join("; ");

// Shared with the main site rather than copied: the brand font, the logo and
// the site icon.
function isSharedBrandFile(urlPath) {
  return urlPath.startsWith("/assets/fonts/") || urlPath === "/assets/logo.png" || urlPath === "/favicon.ico";
}

const files = express.static(DEVELOPERS_DIR, {
  index: "index.html",
  etag: true,
  // The docs change when the site is pulled; the CSS and JS carry a ?v= on
  // the page, so a short cache is enough.
  maxAge: 5 * 60 * 1000,
  dotfiles: "ignore",
  redirect: false
});

// Serves the pages for developers on their own address.
function middleware(req, res, next) {
  const host = String(req.hostname || "").toLowerCase();
  if (!developerHosts().has(host)) {
    if (req.path === "/developers" || req.path === "/developers/") {
      return res.redirect(301, PUBLIC_ADDRESS);
    }
    return next();
  }

  if (isSharedBrandFile(req.path)) {
    return next();
  }
  res.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).set("Allow", "GET, HEAD").type("text").send("This site only has pages to read.");
  }
  // Only the docs' own four files and the 404 page exist here.
  files(req, res, () => {
    res.status(404).sendFile(path.join(DEVELOPERS_DIR, "404.html"));
  });
}

module.exports = { middleware, developerHosts, DEVELOPERS_DIR };
