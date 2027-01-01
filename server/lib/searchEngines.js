"use strict";

// What search engines get from us (20 Dec 2026): one address for the site, the
// site map, and a short description of the project in the form they read.

const fs = require("fs");
const path = require("path");

const VIEWS = path.join(__dirname, "..", "..", "views");

// Every page a search engine should know. Add a new public page here.
const PUBLIC_PAGES = {
  "/": "index",
  "/csgo-matchmaking.html": "csgo-matchmaking",
  "/how-to-play-csgo.html": "how-to-play-csgo",
  "/csgo-revival-project.html": "csgo-revival-project",
  "/features.html": "features",
  "/news.html": "news",
  "/guides.html": "guides",
  "/help.html": "help",
  "/reviews.html": "reviews",
  "/privacy.html": "privacy",
  "/terms.html": "terms",
  "/eula.html": "eula"
};

// Pages being written (22 Dec 2026, marketing). Each one goes live by itself:
// its route and its place in the site map only appear once its view file is
// there. Pages in other languages (/ru/, /de/features.html) come from
// server/lib/i18n.js since 23 Dec 2026, not from here.
const PAGES_ON_THE_WAY = {
  "/is-it-safe.html": "is-it-safe"
};

function viewExists(view) {
  return fs.existsSync(path.join(VIEWS, `${view}.ejs`));
}

/** Every public page whose view is there, as [address, view]. */
function livePages() {
  const ready = Object.entries(PAGES_ON_THE_WAY).filter(([, view]) => viewExists(view));
  return [...Object.entries(PUBLIC_PAGES), ...ready];
}

/** The page's one true address: the home page also answers at /index.html. */
function canonicalPath(pathname) {
  return pathname === "/index.html" ? "/" : pathname;
}

function lastChanged(view) {
  try {
    return fs.statSync(path.join(VIEWS, `${view}.ejs`)).mtime.toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function sitemap(origin) {
  // Required here, not at the top: i18n reads the locales folder once at start.
  const i18n = require("./i18n");
  const pages = [...new Set(livePages().map(([, view]) => view))];
  const rows = [...livePages(), ...i18n.translatedAddresses(pages)].map(([url, view]) => {
    const changed = lastChanged(view);
    return `  <url><loc>${origin}${url}</loc>${changed ? `<lastmod>${changed}</lastmod>` : ""}</url>`;
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    rows.join("\n") +
    "\n</urlset>\n"
  );
}

/** Who we are, for the home page's <head>. Only facts the page also says. */
function siteFacts(origin) {
  const facts = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${origin}/#organization`,
        name: "CS:GO Project",
        url: `${origin}/`,
        logo: `${origin}/assets/icons/favicon-192.png`,
        sameAs: ["https://discord.gg/your-invite"]
      },
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: "CS:GO Project",
        url: `${origin}/`,
        inLanguage: "en-GB",
        publisher: { "@id": `${origin}/#organization` }
      }
    ]
  };
  // "<" is written as a code so nothing in here can ever close the script tag.
  return JSON.stringify(facts).replace(/</g, "\\u003c");
}

/**
 * www.example.com shows the same pages as example.com, so
 * search engines see two sites. People are sent to the main address (SITE_URL)
 * for good. Only page views: sign-in, the API, news.json and files that the
 * game, the app or the installer may fetch are left alone.
 */
function oneAddress(siteUrl) {
  let main = null;
  try {
    main = siteUrl ? new URL(siteUrl) : null;
  } catch {
    main = null;
  }
  return (req, res, next) => {
    const isPage = req.path === "/" || req.path.endsWith(".html");
    if (!main || !isPage || !["GET", "HEAD"].includes(req.method) || req.hostname !== `www.${main.hostname}`) {
      return next();
    }
    return res.redirect(301, main.origin + req.originalUrl);
  };
}

module.exports = { PUBLIC_PAGES, PAGES_ON_THE_WAY, livePages, viewExists, canonicalPath, sitemap, siteFacts, oneAddress };
