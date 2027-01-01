// Starts the website: safety headers, limits, sign-in sessions, every page
// address, robots.txt, site map, news feed and the /api parts.

"use strict";

require("dotenv").config();

// Must run before express/route modules are required so Sentry's
// auto-instrumentation can see them - see server/lib/sentry.js. A no-op
// (console-only error logging, same as before) until SENTRY_DSN is set.
const Sentry = require("./lib/sentry");

const path = require("path");
const fs = require("fs");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const compression = require("compression");

const { createSessionStore } = require("./lib/sessionStore");
const { rateLimitKey } = require("./lib/clientIp");
const { newsFeed, latestNews } = require("./lib/newsFeed");
const authRoutes = require("./routes/auth");
const apiRoutes = require("./routes/api");
const skinsRoutes = require("./routes/skins");
const exchangeRoutes = require("./routes/exchange");
const gatewayRoutes = require("./routes/gateway");
const statsRoutes = require("./routes/stats");
const friendsRoutes = require("./routes/friends");
const chatRoutes = require("./routes/chat");
const teamRoutes = require("./routes/team");
const inventoryRoutes = require("./routes/inventory");
const adminRoutes = require("./routes/admin");
const donationsRoutes = require("./routes/donations");
const patreonRoutes = require("./routes/patreon");
const reviewsRoutes = require("./routes/reviews");
const liveRoutes = require("./routes/live");
const appealRoutes = require("./routes/appeal");
const verifyRoutes = require("./routes/verify");
const i18n = require("./lib/i18n");
const messagesRoutes = require("./routes/messages");
const adminDb = require("./lib/adminDb");
const crypto = require("crypto");
const patreon = require("./lib/patreon");
const { requireAuth, requireWhitelist, requireAdmin } = require("./lib/authMiddleware");

const app = express();
const PORT = process.env.PORT || 3000;

// When this exact process instance came up, plus (best-effort) which commit
// it's running - both read once at boot, not per-request. Exists purely so
// /healthz can answer "is the server I'm hitting actually running what I
// just saved" without guessing from response behavior, after a session
// where three separate server-side fixes sat unapplied for hours on a
// process nobody realized was stale (started via plain `node
// server/index.js`, not `npm run dev`, so `--watch` was never restarting
// it). git rev-parse is wrapped because it has no reason to ever be able to
// take the server down - a deploy without a .git directory just gets
// gitCommit: null instead of failing to boot.
const startedAt = new Date().toISOString();
let gitCommit = null;
try {
  gitCommit = require("child_process")
    .execSync("git rev-parse --short HEAD", { cwd: __dirname, stdio: ["ignore", "pipe", "ignore"] })
    .toString()
    .trim();
} catch {
  // Not a git checkout, or git isn't installed - fine, healthz just omits it.
}
// Cache-busting token for every CSS/JS <link>/<script> the app renders (see
// ASSET_MAX_AGE_MS below and views/partials/head.ejs/scripts.ejs's `?v=`
// query string) - reuses gitCommit when available so a real deploy busts
// every browser's cache automatically, and falls back to this process's own
// start time otherwise (a plain `node server/index.js` with no .git, or
// `npm run dev`'s --watch restarting mid-session) so a restart still busts
// stale bundles even without a commit to key off. Deliberately NOT the
// per-file mtime/hash a real build pipeline would use - see the maxAge
// comment below for why that's the right amount of complexity for this
// project's current stage, not less.
// The version code is the git commit PLUS a short fingerprint of every file in
// css/ and js/. The commit alone was not enough: on 27 Sep 2026 new files were
// uploaded to the live server without a new commit, so the version code stayed
// the same, and browsers kept showing the old stylesheet for up to 30 days
// (the Shop page's role cards came out unstyled with giant icons). With the
// fingerprint, any change to any CSS or JS file gives a new version code as
// soon as the site restarts, commit or no commit.
function assetFingerprint() {
  try {
    const crypto = require("crypto");
    const fs = require("fs");
    const hash = crypto.createHash("sha1");
    ["css", "js"].forEach((dir) => {
      const full = path.join(__dirname, "..", dir);
      fs.readdirSync(full)
        .filter((name) => /\.(css|js)$/.test(name))
        .sort()
        .forEach((name) => {
          hash.update(name);
          hash.update(fs.readFileSync(path.join(full, name)));
        });
    });
    return hash.digest("hex").slice(0, 8);
  } catch (e) {
    console.warn("Could not fingerprint css/js for cache-busting:", e.message);
    return startedAt.replace(/\D/g, "").slice(0, 12);
  }
}
const searchEngines = require("./lib/searchEngines");
const ASSET_VERSION = (gitCommit ? gitCommit + "-" : "") + assetFingerprint();
const IS_PRODUCTION = process.env.NODE_ENV === "production";

if (!process.env.STEAM_API_KEY) {
  console.warn(
    "STEAM_API_KEY is not set - Steam login will succeed but profile name/avatar " +
      "lookups will fail. Copy .env.example to .env and fill it in."
  );
}
// Catches both "never set" AND "still the literal .env.example placeholder"
// - the latter previously passed this check silently (truthy, non-empty),
// so the site would run fine with every session cookie signed by a secret
// that's public in the repo's own template. In production this refuses to
// start entirely, same as the SITE_URL check above - signing session
// cookies with a known secret is a real vulnerability, not just a nuisance.
const PLACEHOLDER_SESSION_SECRET = "replace_with_a_long_random_string";
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === PLACEHOLDER_SESSION_SECRET) {
  const message =
    "SESSION_SECRET is not set (or still the .env.example placeholder) - session cookies would be " +
    "signed with a secret anyone can read in this repo's template. Set a real random value in .env " +
    "(e.g. `node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"`).";
  if (IS_PRODUCTION) {
    console.error(message + " Refusing to start in production.");
    process.exit(1);
  }
  console.warn(message);
}

if (!IS_PRODUCTION) {
  console.warn(
    `NODE_ENV is "${process.env.NODE_ENV || "(not set)"}", not "production" - session cookies will NOT get ` +
      "the Secure flag. This is expected for local development, but set NODE_ENV=production for any real deployment."
  );
}

// SITE_URL feeds the Steam OpenID realm/return_to (see server/routes/auth.js).
// Falling back to a request-derived value there would let a spoofed Host
// header influence where login assertions are sent, so in production this
// must be explicitly configured rather than silently guessed at.
if (IS_PRODUCTION && !process.env.SITE_URL) {
  console.error("SITE_URL must be set in production (see .env.example). Refusing to start.");
  process.exit(1);
}

app.set("trust proxy", 1);

// Gzips every response over a small size threshold (HTML, JSON, CSS, JS all
// compress well - typically 60-80% smaller over the wire). No downside for
// a server this size; the CPU cost is negligible next to the DB calls each
// request already makes.
app.use(compression());

// A fresh random value for every page. The rules below only allow a <script>
// or <style> block that carries this value.
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString("base64");
  next();
});

// A number used once for each page, so only our own scripts may run.
const cspNonce = (req, res) => `'nonce-${res.locals.cspNonce}'`;
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // No inline <script> tags or inline event-handler attributes remain
        // anywhere in the app (see views/partials/head.ejs's externalized
        // no-fouc.js and js/util.js's avatarImgMarkup, which replaced the
        // last onerror=/onload= attributes) - so an XSS injection this audit
        // missed still can't execute.
        //
        // No outside script is allowed at all. Memberships are on Patreon,
        // which is only a link to patreon.com.
        scriptSrc: ["'self'", cspNonce],
        // Almost every inline style="" attribute in the app was moved to a
        // CSS class/custom-property-via-CSSOM (see the individual "Applied
        // via the CSSOM" comments in js/csdb.js, js/inventory.js, and
        // js/charts.js). styleSrcAttr stays open because the Admin page
        // (js/admin.js) still colours its item pictures with style="".
        styleSrc: ["'self'", "https://fonts.googleapis.com", cspNonce],
        styleSrcAttr: ["'unsafe-inline'"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "https://*.steamstatic.com", "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/", "https://cdn.discordapp.com"],
        connectSrc: ["'self'"],
        // No page on this site frames anything.
        frameSrc: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"]
      }
    },

    crossOriginEmbedderPolicy: false
  })
);

// developers.example.com (22 Nov 2026): the partner API's docs.
// Requests sent to that address get the files in /developers and nothing
// else; example.com/developers redirects there. Placed before the
// rate limits and the sign-in session, which the docs have no use for.
app.use(require("./lib/developersSite").middleware);

// www. goes to the main address, for page views only (20 Dec 2026).
app.use(searchEngines.oneAddress(process.env.SITE_URL));

// The site's public files: css, scripts, pictures, fonts and the installer.
// Sent here, before the sign-in is looked up (19 Dec 2026). Each look up asks
// the VPS twice, and one page has about 17 of these files. They were always
// open to everybody. Nothing that needs a sign-in may go in these three folders.
//
// CSS/JS get a real cache-busting query string now (?v=<%= assetVersion %>
// in views/partials/head.ejs/scripts.ejs, ASSET_VERSION above) - a plain
// long maxAge without that was tried here once before and reverted, because
// during active local development the same file changes without ever
// getting a new "version" to bust the cache with, so a long maxAge just
// meant real edits going silently unseen. ASSET_VERSION only changes on a
// real git commit (or, lacking one, this process's own start time), so it's
// safe to cache aggressively in production - a deploy is exactly the event
// that bumps it - while staying at the original max-age=0 (always
// revalidate; the ETag below still makes that check cheap, a 304 with no
// body) everywhere else, which is the same behavior this file already had
// for local/dev use before this change and is deliberately left alone.
// `assets` have no version in their address, see ASSET_CACHE_SECONDS below.
const ASSET_MAX_AGE_MS = IS_PRODUCTION ? 30 * 24 * 60 * 60 * 1000 : 0;
["css", "js"].forEach((dir) => {
  app.use(`/${dir}`, express.static(path.join(__dirname, "..", dir), { maxAge: ASSET_MAX_AGE_MS, etag: true, immutable: IS_PRODUCTION }));
});
// The game's news panel shows these pictures from here. Helmet tells browsers
// this site's files are for its own pages only, so without this they would show
// as blank boxes. They are public anyway.
app.use(["/assets/update-shots", "/assets/og-image.jpg"], (req, res, next) => {
  res.set("Cross-Origin-Resource-Policy", "cross-origin");
  next();
});
// How long a browser keeps a file from /assets before asking again (19 Dec
// 2026). The fonts never change. A picture put in place of an old one under the
// same name shows within the hour. Everything else, such as the installer, is
// asked about every time. Profile pictures and skins are not here: they come
// from Steam.
const ASSET_CACHE_SECONDS = [
  [/\.(woff2?|ttf)$/i, 30 * 24 * 60 * 60],
  [/\.(webp|jpe?g|png|svg|ico)$/i, 60 * 60]
];
app.use(
  "/assets",
  express.static(path.join(__dirname, "..", "assets"), {
    maxAge: 0,
    etag: true,
    setHeaders: (res, file) => {
      const kept = IS_PRODUCTION && ASSET_CACHE_SECONDS.find(([kind]) => kind.test(file));
      if (kept) res.set("Cache-Control", `public, max-age=${kept[1]}`);
    }
  })
);

// The launcher's Skins Database and Exchange, asked for by the community host on
// a player's behalf. Before the shared /api limiter (every request comes from
// the host's one address) and before the session middleware (no sign-in cookie
// is made for these). See server/routes/gateway.js.
app.use("/api/gateway", gatewayRoutes);

app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey,
    // Chat polling (js/chat.js, every 4s: the conversation list, plus the
    // open thread's messages) is excluded from this shared budget and gets
    // its own, more generous one instead (see chatApiLimiter below) - left
    // in here, a single active chat session can generate up to ~450
    // requests in a 15-minute window on its own, comfortably more than this
    // limiter's 300, which meant an actively-chatting player could 429
    // themselves out of every OTHER /api endpoint too (leaderboard,
    // inventory, friends...) until the window rolled over - a real,
    // reproducible bug in ordinary use, not an abuse scenario. `skip`
    // returning true bypasses this limiter entirely for a matched request
    // (no header, no counter increment), so chat traffic never touches this
    // budget at all rather than merely getting a bigger slice of it.
    skip: (req) => req.path.startsWith("/chat")
  })
);

// Chat's own budget, sized for continuous legitimate use rather than shared
// with the rest of the site - see the skip() comment above for why this
// exists. Sized with real headroom over the ~450 requests/15min a single
// active tab can generate on its own (conversations + open-thread polling
// every 4s): comfortably covers a couple of tabs/windows open at once plus
// jitter (e.g. a visibilitychange catch-up poll), while still bounding a
// runaway client/script to a fraction of what an actual flood would need -
// auth + whitelist gating (every route in server/routes/chat.js requires
// both) is the real defense against an outside abuser, this just stops a
// buggy or malicious authenticated client from hammering indefinitely.
app.use(
  "/api/chat",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey
  })
);

// /auth/steam/callback triggers an outbound verification request to Steam
// for any request shaped like a callback, so it needs its own (tighter) cap
// independent of /api - a real login flow only hits this a couple of times.
// Keyed on the player's real address (server/lib/clientIp.js), not
// Cloudflare's. 60 rather than 30: one sign-in can take three requests here
// (the move to the main address, the start, and Steam's answer), so 30 only
// allowed about ten tries.
app.use(
  "/auth",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateLimitKey
  })
);

const sessionStore = createSessionStore();
// Without SESSION_STORE=mysql the site keeps sign-ins in the memory of one
// running copy of the site. cPanel can run more than one copy at once, and
// restarts them, so a sign-in made on one copy is unknown to the next: the
// player is signed out at random or has to sign in twice.
if (IS_PRODUCTION && !sessionStore) {
  console.error(
    "SESSION_STORE is not working (not set to mysql, or its settings are missing), so sign-ins are only " +
      "kept in memory. Players will be signed out at random and have to sign in twice. See .env.example."
  );
}

app.use(
  session({
    name: "cs_sid",
    secret: process.env.SESSION_SECRET || "dev-only-insecure-secret",
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: IS_PRODUCTION,
      maxAge: 14 * 24 * 60 * 60 * 1000
    }
  })
);

app.set("view engine", "ejs");
// English words for any page the language middleware did not see (23 Dec 2026).
Object.assign(app.locals, i18n.pageLocals(i18n.DEFAULT, ""));
app.set("views", path.join(__dirname, "..", "views"));

// Exposed to every EJS template as res.locals, for the canonical/Open Graph
// tags in views/partials/head.ejs - SEO metadata only (never used for
// anything security-sensitive; compare server/routes/auth.js, which
// deliberately does NOT fall back to the request's Host header).
app.use((req, res, next) => {
  res.locals.siteOrigin = process.env.SITE_URL || `${req.protocol}://${req.get("host")}`;
  res.locals.canonicalUrl = res.locals.siteOrigin + searchEngines.canonicalPath(req.path);
  res.locals.assetVersion = ASSET_VERSION;
  next();
});

// The website in 10 languages (23 Dec 2026, server/lib/i18n.js): /ru/..., /de/... are the
// same pages in that language; "/" opens in the visitor's language; /language saves a choice.
app.use(i18n.middleware);
app.get("/language", i18n.chooseRoute);

// Explicit size cap (defense-in-depth) rather than relying on the library
// default - every JSON body accepted by this app is a handful of short
// fields (friend request steamId, a chat message capped at 2000 chars
// server-side, profile "about" fields capped at 32 chars server-side).
const JSON_BODY_LIMIT = { limit: "16kb" };
app.use("/api/friends", express.json(JSON_BODY_LIMIT));
app.use("/api/chat", express.json(JSON_BODY_LIMIT));
app.use("/api/stats", express.json(JSON_BODY_LIMIT));
app.use("/api/admin", express.json(JSON_BODY_LIMIT));

app.use("/auth", authRoutes);
app.use("/api", apiRoutes);
app.use("/api/skins", skinsRoutes);
app.use("/api/exchange", exchangeRoutes);
app.use("/api/stats", statsRoutes);
app.use("/api/friends", friendsRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/team", teamRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/admin", adminRoutes);
// Reviews from Discord plus our Trustpilot score (2 Nov 2026). Public.
app.use("/api/reviews", reviewsRoutes);
// Live player numbers for the home page (2 Nov 2026). Public.
app.use("/api/live", liveRoutes);
// What a player's membership is, and the monthly total. No payments are taken
// here: Patreon is the only way to pay (server/routes/patreon.js).
app.use("/api/donations", donationsRoutes);
// Patreon (18 Nov 2026): linking a Patreon account, and Patreon's webhook.
// Its own body parser per route, so it is not in the JSON_BODY_LIMIT block above: the
// webhook needs the exact bytes Patreon sent to check their signature.
app.use("/api/patreon", patreonRoutes);
// The safety net under the webhook: pulls the whole member list from Patreon
// every 30 minutes (lib/patreonSync.js). Does nothing until the creator keys
// are in .env, and nothing at all while the tests run.
require("./lib/patreonSync").start();

// Cheap liveness check for a deploy platform's health check / an uptime
// monitor - intentionally does not touch the database, so it reflects
// whether the Node process itself is up, not whether MySQL is reachable.
app.get("/healthz", (req, res) => {
  res.json({
    ok: true,
    pid: process.pid,
    startedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    gitCommit
    // No watchMode field - node --watch consumes that flag in the
    // supervisor process and never passes it down to this one, so
    // process.execArgv/argv/env are all clean of it (confirmed directly:
    // a --watch child logs execArgv: []). A field that always reported
    // false regardless of reality would be worse than no field. To check
    // this directly: Get-CimInstance Win32_Process -Filter "ProcessId =
    // $pid" | Select CommandLine, or just compare startedAt/pid across a
    // restart you triggered yourself.
  });
});

// The installer's size, shown under the Download button (3 Nov 2026). Read
// each time so a newly copied installer shows its own size without a restart.
function installerSizeText() {
  try {
    const bytes = fs.statSync(path.join(__dirname, "..", "assets", "downloads", "CsgoProjectInstaller.exe")).size;
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  } catch {
    return "";
  }
}

app.get(["/", "/index.html"], (req, res) => {
  res.render("index", {
    installerSize: installerSizeText(),
    siteFacts: searchEngines.siteFacts(res.locals.siteOrigin)
  });
});

app.get("/pages/login.html", (req, res) => {
  // 23 Dec 2026: in the visitor's language (saved choice or browser), when it has the words.
  res.set("Vary", "Cookie, Accept-Language");
  res.render("login", { noindex: true, ...i18n.pageLocals(i18n.pickForHome(req, "login"), "") });
});

app.get("/access-denied.html", (req, res) => {
  // ?reason=banned only changes the wording shown; it lets nobody in.
  res.render("access-denied", { noindex: true, banned: req.query.reason === "banned" });
});

// 23 Dec 2026: the legal pages stay English (new versions are with the solicitor). Someone who
// reads another language sees one line at the top, in it, saying the English text is the one that counts.
for (const name of ["privacy", "terms", "eula"]) {
  app.get(`/${name}.html`, (req, res) => {
    res.set("Vary", "Cookie, Accept-Language");
    res.render(name, { legalNotice: i18n.legalNotice(req) });
  });
}
// News in other languages: the English page, with each line swapped for its translation
// (i18n.translateRendered). The page itself stays English, as the game's news feed reads it.
app.get("/news.html", (req, res, next) => {
  res.render("news", (err, html) => {
    if (err) return next(err);
    res.send(i18n.translateRendered(html, res.locals.lang || i18n.DEFAULT, "news"));
  });
});
// The game's main menu News column (21 Nov 2026): the News page's posts as
// JSON, read straight from views/news.ejs (server/lib/newsFeed.js), so a post
// on the News page shows up in the game by itself.
app.get("/news.json", (req, res) => {
  try {
    res.set("Cache-Control", "public, max-age=300");
    res.set("Access-Control-Allow-Origin", "*");
    res.json(newsFeed(res.locals.siteOrigin));
  } catch (err) {
    console.error("news.json failed:", err && err.message);
    res.status(500).json({ items: [] });
  }
});
app.get("/guides.html", (req, res) => {
  res.render("guides");
});
// Player help (31 Oct 2026): install steps, start-up guide, chat commands
// and known issues. The launcher's Help button opens this page.
// Features page (2 Nov 2026): everything a player can do or see.
app.get("/features.html", (req, res) => {
  res.render("features");
});
// For people who search for the game and have never heard of us (20 Dec 2026).
for (const view of ["csgo-matchmaking", "how-to-play-csgo", "csgo-revival-project"]) {
  app.get(`/${view}.html`, (req, res) => {
    res.render(view);
  });
  app.get(`/${view}`, (req, res) => {
    res.redirect(301, `/${view}.html`);
  });
}
// Pages marketing is writing (searchEngines.PAGES_ON_THE_WAY): each one
// answers once its view file is in views/, and says "not found" until then.
for (const [address, view] of Object.entries(searchEngines.PAGES_ON_THE_WAY)) {
  app.get(address, (req, res, next) => {
    if (!searchEngines.viewExists(view)) return next();
    res.render(view);
  });
  const short = address.endsWith(".html") ? address.slice(0, -5) : address.slice(0, -1);
  app.get(short, (req, res, next) => {
    if (!searchEngines.viewExists(view)) return next();
    res.redirect(301, address);
  });
}
app.get("/features", (req, res) => {
  res.redirect(301, "/features.html");
});
// Reviews page (2 Nov 2026). The reviews are loaded by js/reviews.js.
// Ban appeals (11 Dec 2026): /appeal.html, its form and "Not you?".
// Public: a banned player can't sign in to the rest of the site.
app.use(appealRoutes);
// Verify on the website (22 Dec 2026): /verify.html, for players without Discord.
app.use(verifyRoutes);
// Messages and tickets for players with no Discord (22 Dec 2026): /messages.html.
app.use(messagesRoutes);

app.get("/reviews.html", (req, res) => {
  res.render("reviews");
});
app.get("/reviews", (req, res) => {
  res.redirect(301, "/reviews.html");
});
app.get("/help.html", (req, res) => {
  res.render("help");
});
app.get("/help", (req, res) => {
  res.redirect(301, "/help.html");
});
// Short addresses for the other public pages (22 Dec 2026): /guides, /news
// and /terms used to say the page did not exist.
for (const name of ["guides", "news", "terms", "privacy", "eula"]) {
  app.get(`/${name}`, (req, res) => {
    res.redirect(301, `/${name}.html`);
  });
}

// "stats" was dropped intentionally - views/pages/stats.ejs (+ its dedicated
// js/stats.js, css/stats.css) duplicated the Stats tab already built into
// the Profile page and nothing linked to it. The files themselves have
// since been deleted; this loop's fs.existsSync guard means removing this
// comment block (or the name from APP_PAGES) is optional, not required.
const APP_PAGES = ["app", "profile", "friends", "chat", "csdb", "exchange", "leaderboard", "matches", "inventory", "project"];
APP_PAGES.forEach((name) => {
  const viewPath = path.join(__dirname, "..", "views", "pages", `${name}.ejs`);
  if (!fs.existsSync(viewPath)) {
    return;
  }
  app.get(`/pages/${name}.html`, requireAuth, requireWhitelist, async (req, res) => {
    // Best-effort, same fail-closed-but-never-break-the-page philosophy as
    // whitelistDb.js - the sidebar's Admin link just doesn't show if this
    // fails, nothing on the actual page depends on it.
    let isAdmin = false;
    try {
      isAdmin = await adminDb.isAdmin(req.session.steamId);
    } catch (e) {
      console.error("Failed to check admin status for sidebar:", e.message);
    }
    let news = [];
    if (name === "app") {
      try {
        news = latestNews(2);
      } catch (e) {
        console.error("Failed to read the news for Home:", e.message);
      }
    }
    // 23 Dec 2026: every signed-in page listed under "screens" in locales/languages.json
    // is in the visitor's language (saved choice, else browser) when every line is there.
    const screen = i18n.SETTINGS.screens && i18n.SETTINGS.screens[name] ? name : "";
    const words = screen ? i18n.pageLocals(i18n.pickForHome(req, screen), "") : {};
    if (screen) res.set("Vary", "Cookie, Accept-Language");
    res.render(`pages/${name}`, { active: name, isAdmin, news, ...words });
  });
});

// Admin-only dashboard (server/lib/adminDb.js, server/routes/admin.js) -
// not in APP_PAGES above because it needs the extra requireAdmin gate none
// of those other pages do.
app.get("/pages/admin.html", requireAuth, requireWhitelist, requireAdmin, (req, res) => {
  res.render("pages/admin", { active: "admin", isAdmin: true });
});

// Shop (was called Donations until 27 Sep 2026) - not in APP_PAGES above
// because it needs one extra local none of those other pages do: where our
// Patreon page is. Gated the same as every other app page.
// Old address - anyone with it bookmarked (or an old link in Discord) lands
// on the Shop instead of a Not Found page.
app.get("/pages/donations.html", (req, res) => {
  res.redirect(301, "/pages/shop.html");
});
app.get("/pages/shop.html", requireAuth, requireWhitelist, async (req, res) => {
  let isAdmin = false;
  try {
    isAdmin = await adminDb.isAdmin(req.session.steamId);
  } catch (e) {
    console.error("Failed to check admin status for sidebar:", e.message);
  }
  // 23 Dec 2026: in the visitor's language, the same as the other signed-in pages.
  const words = i18n.SETTINGS.screens && i18n.SETTINGS.screens.shop ? i18n.pageLocals(i18n.pickForHome(req, "shop"), "") : {};
  if (words.lang) res.set("Vary", "Cookie, Accept-Language");
  res.render("pages/shop", {
    active: "shop",
    isAdmin,
    patreonPageUrl: patreon.getConfig().pageUrl,
    ...words
  });
});

// Read-only view of another player's profile - reuses the profile.ejs
// template (viewSteamId tells it to hide every edit affordance) rather than
// duplicating the whole page. Reached from a friend's row on /pages/friends.html.
app.get("/pages/player.html", requireAuth, requireWhitelist, (req, res) => {
  const steamId = typeof req.query.steamId === "string" ? req.query.steamId : "";
  if (!/^\d{17}$/.test(steamId)) {
    return res.status(400).type("text").send("Invalid steamId.");
  }
  // 23 Dec 2026: in the visitor's language, like their own profile.
  res.set("Vary", "Cookie, Accept-Language");
  res.render("pages/profile", { active: "friends", viewSteamId: steamId, ...i18n.pageLocals(i18n.pickForHome(req, "profile"), "") });
});

// Generated (rather than served as a static file) only so the Sitemap: line
// can be an absolute URL, per spec, using whichever origin this deployment
// is actually running on - see res.locals.siteOrigin above.
app.get("/robots.txt", (req, res) => {
  res.type("text").send(
    "User-agent: *\n" +
      "Allow: /\n" +
      "# Everything under /pages/ requires a whitelisted Steam login\n" +
      "# (server/lib/authMiddleware.js) - an unauthenticated crawler hitting any of\n" +
      "# these only ever sees a redirect to /pages/login.html, so there's no\n" +
      "# content here worth indexing.\n" +
      "Disallow: /pages/\n" +
      "Disallow: /access-denied.html\n\n" +
      `Sitemap: ${res.locals.siteOrigin}/sitemap.xml\n`
  );
});

app.get("/sitemap.xml", (req, res) => {
  res.type("application/xml").send(searchEngines.sitemap(res.locals.siteOrigin));
});

// The site icon (2 Nov 2026). Google and browsers ask for /favicon.ico by
// themselves; it used to answer with nothing, so Google picked the
// see-through logo and showed it on white. This is the logo on a dark square.
app.get("/favicon.ico", (req, res) => {
  res.set("Cache-Control", "public, max-age=86400");
  res.type("image/x-icon").sendFile(path.join(__dirname, "..", "assets", "favicon.ico"));
});

// Catches any request that didn't match a route above - without this,
// Express falls back to its own bare-bones default 404 page ("Cannot GET
// /whatever"), unbranded and inconsistent with the rest of the site (which
// already has a matching styled page for the other non-2xx case,
// access-denied.html). /api and /auth get JSON instead of HTML, same
// convention the error handler below already uses.
app.use((req, res) => {
  res.status(404);
  if (req.path.startsWith("/api/") || req.path.startsWith("/auth/")) {
    return res.json({ error: "not_found" });
  }
  // Use the callback form so render errors are handled locally rather than
  // propagating as unhandled Express errors (e.g. during a dev-mode watcher
  // restart before views/not-found.ejs is saved to disk).
  const notFoundWords = res.locals.pageName ? {} : i18n.pageLocals(i18n.pickForHome(req, "not-found"), "");
  res.render("not-found", notFoundWords, (err, html) => {
    if (err) {
      res.type("text").send("Page not found.");
    } else {
      res.send(html);
    }
  });
});

// Reports anything that reaches here to Sentry (when configured) and then
// passes it on unchanged to the existing handler below, so the response the
// client actually gets is identical either way - this only adds visibility.
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  if (res.headersSent) {
    return next(err);
  }
  res.status(500);
  if (req.path.startsWith("/api/") || req.path.startsWith("/auth/")) {
    res.json({ error: "internal_error" });
  } else {
    res.type("text").send("Something went wrong.");
  }
});

// Only bind a port when this file is run directly (`npm start`/`npm run dev`)
// - required so test/*.test.js can import the configured `app` and start it
// on its own ephemeral port instead.
if (require.main === module) {
  // Fail fast if critical view templates are missing - catches incomplete
  // checkouts or deleted files before the first request hits a render() call
  // and returns an opaque 500 instead. Matches the existing fast-fail pattern
  // used above for SESSION_SECRET and SITE_URL.
  const REQUIRED_VIEWS = ["index", "not-found", "login", "access-denied"].map((name) =>
    path.join(__dirname, "..", "views", `${name}.ejs`)
  );
  const missingViews = REQUIRED_VIEWS.filter((f) => !fs.existsSync(f));
  if (missingViews.length > 0) {
    missingViews.forEach((f) =>
      console.error(`Missing required view: ${path.relative(path.join(__dirname, ".."), f)} — was the repo fully checked out?`)
    );
    process.exit(1);
  }

  const server = app.listen(PORT, () => {
    const siteUrl = process.env.SITE_URL || `http://localhost:${PORT}`;
    console.log(`CS:GO Project server running at ${siteUrl}`);
  });

  // Without this, a listen failure (most commonly EADDRINUSE - this exact
  // port already held by another process, e.g. two processes briefly
  // overlapping mid-restart under `node --watch`) is an unhandled
  // exception: a full raw stack trace to the console and, once Sentry's
  // wired up, a noisier captured event than the situation deserves. This
  // gives the common case one clear, actionable log line instead - still a
  // hard exit (a server that failed to bind its port has nothing left to
  // do), still reported to Sentry when configured (a listen failure in a
  // real deployment, as opposed to a local dev restart race, is still
  // worth knowing about) - just with a message that says what actually
  // happened instead of a bare stack trace.
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `Port ${PORT} is already in use - is another instance of this server already running? ` +
          "(Expected/harmless if this is `node --watch` restarting and briefly overlapping the previous process.)"
      );
    } else {
      console.error("Failed to start server:", err);
    }
    if (process.env.SENTRY_DSN) {
      Sentry.captureException(err);
      // Gives the SDK a moment to actually send the event before the
      // process exits - process.exit() right after captureException()
      // would otherwise race the outbound network call and could drop it.
      Sentry.close(2000).finally(() => process.exit(1));
    } else {
      process.exit(1);
    }
  });

  // PM2 sends SIGINT on `pm2 restart`/`pm2 stop` and waits (kill_timeout,
  // 1600ms by default) before SIGKILL. Stop accepting new connections and
  // let in-flight requests finish so a redeploy doesn't cut off a
  // half-written donation or chat message mid-response. Same pattern as
  // server/db-api/index.js.
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`server: received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

module.exports = app;
