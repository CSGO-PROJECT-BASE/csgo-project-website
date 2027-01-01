"use strict";

// REPLACED ON 2 NOV 2026. The link preview pictures are now made by
// scripts/make_preview_cards.py (one per page, in assets/og, with the right
// words). This old one would put back the old picture with the wrong tagline,
// so it stops straight away. assets/og-image.jpg is now a copy of
// assets/og/home.jpg, kept for links that still point at it.
console.error("Replaced by scripts/make_preview_cards.py. Nothing was changed.");
process.exit(1);

// One-time asset generation - NOT part of the normal build/start flow, same
// as optimize-images.js. Run manually with `node scripts/generate-social-image.js`
// whenever the wordmark, tagline, or background photo should change.
//
// Builds the Open Graph / Twitter card image (views/partials/head.ejs's
// og:image / twitter:image). Previously those tags pointed at
// assets/logo.png - a 176x176 square icon - which gets pillarboxed and
// looks low-res in the ~1200x630 preview box Discord/Twitter/Slack actually
// render, and carries none of the game's own branding beyond the bare
// monogram. This composites a real banner: the existing marketing hero
// photo, a dark gradient (matching --color-bg in css/tokens.css) for text
// legibility, the logo mark, and the wordmark treatment already used
// elsewhere on the site (the "PROJECT" half in --color-brand-strike).

const path = require("path");
const fs = require("fs");
const sharp = require("sharp");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "assets/og-image.jpg");

const WIDTH = 1200;
const HEIGHT = 630;

// Same tokens as css/tokens.css - kept as literals here since this is a
// standalone Node script, not something that can read a CSS custom
// property.
const COLOR_BG = "#0b0e13";
const COLOR_TEXT = "#f2f5f9";
const COLOR_MUTED = "#a3aebf";
const COLOR_BRAND_STRIKE = "#0080ff";
const COLOR_ACCENT = "#4e82ff";

// Makes the picture that shows when somebody shares the site.
async function run() {
  const bg = await sharp(path.join(ROOT, "assets/login_background.jpg"))
    .resize(WIDTH, HEIGHT, { fit: "cover", position: "attention" })
    .toBuffer();

  // Left-to-right gradient so the wordmark sits on a near-solid dark panel
  // while the right side keeps enough of the photo to read as "a game", not
  // a plain color card.
  const gradient = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="${COLOR_BG}" stop-opacity="0.97" />
          <stop offset="52%" stop-color="${COLOR_BG}" stop-opacity="0.86" />
          <stop offset="100%" stop-color="${COLOR_BG}" stop-opacity="0.25" />
        </linearGradient>
        <linearGradient id="b" x1="0" y1="0" x2="0" y2="1">
          <stop offset="60%" stop-color="${COLOR_BG}" stop-opacity="0" />
          <stop offset="100%" stop-color="${COLOR_BG}" stop-opacity="0.55" />
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#g)" />
      <rect width="100%" height="100%" fill="url(#b)" />
    </svg>
  `);

  const logo = await sharp(path.join(ROOT, "assets/logo.png")).resize(84, 84).toBuffer();

  const text = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
      <style>
        .word { font-family: Arial, "Segoe UI", sans-serif; font-weight: 800; font-size: 76px; letter-spacing: 1px; }
        .tag { font-family: Arial, "Segoe UI", sans-serif; font-weight: 400; font-size: 30px; }
        .pill-text { font-family: Arial, "Segoe UI", sans-serif; font-weight: 700; font-size: 22px; letter-spacing: 2px; }
      </style>

      <rect x="80" y="72" width="150" height="44" rx="22" fill="${COLOR_ACCENT}" fill-opacity="0.16" stroke="${COLOR_ACCENT}" stroke-opacity="0.5" />
      <text x="107" y="101" class="pill-text" fill="${COLOR_ACCENT}">LIVE NOW</text>

      <text x="78" y="300" class="word" fill="${COLOR_TEXT}">CS:GO</text>
      <text x="78" y="380" class="word" fill="${COLOR_BRAND_STRIKE}">PROJECT</text>

      <text x="80" y="450" class="tag" fill="${COLOR_MUTED}">5v5 Tactical FPS &#8212; ELO ladder, live stats, real Steam inventory</text>
    </svg>
  `);

  await sharp(bg)
    .composite([
      { input: gradient, top: 0, left: 0 },
      { input: text, top: 0, left: 0 },
      { input: logo, top: 178, left: 78 }
    ])
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(OUT);

  const stat = fs.statSync(OUT);
  console.log(`assets/og-image.jpg (${WIDTH}x${HEIGHT}, ${(stat.size / 1024).toFixed(1)}KB)`);
}

run().catch((e) => {
  console.error("Social image generation failed:", e);
  process.exitCode = 1;
});
