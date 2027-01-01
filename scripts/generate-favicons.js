"use strict";

// One-time asset generation - NOT part of the normal build/start flow, same
// as optimize-images.js. Run manually with `node scripts/generate-favicons.js`
// whenever assets/logo.png changes.
//
// Generates the actual favicon/touch-icon/manifest-icon set from the "CS"
// logo mark. Previously the site only linked assets/logo.png (176x176, full
// detail) as the favicon - fine at tab size on most browsers since the mark
// is simple, but there was no apple-touch-icon (iOS falls back to a
// screenshot of the page) and no manifest icons (Android "Add to Home
// Screen" gets a generic placeholder). This fills both gaps with icons
// actually sized for where each one renders.

const path = require("path");
const fs = require("fs");
const sharp = require("sharp");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "assets/logo.png");
const OUT_DIR = path.join(ROOT, "assets/icons");

// Matches --color-bg in css/tokens.css. Touch icons need an opaque
// background - the logo PNG is transparent, and iOS/Android composite
// home-screen icons onto whatever's behind the alpha channel (historically
// black, inconsistently). Filling with the site's own dark background
// keeps the icon on-brand instead of leaving it to chance.
const BG = "#0b0e13";

const transparentSizes = [16, 32, 192, 512];
const opaqueSizes = [
  { size: 180, name: "apple-touch-icon.png" } // iOS home screen
];

// Makes the small icons in every size.
async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const src = fs.readFileSync(SRC);

  for (const size of transparentSizes) {
    const out = path.join(OUT_DIR, `favicon-${size}.png`);
    await sharp(src).resize(size, size).png({ compressionLevel: 9 }).toFile(out);
    console.log(`assets/icons/favicon-${size}.png (${size}x${size}, transparent)`);
  }

  for (const { size, name } of opaqueSizes) {
    const out = path.join(OUT_DIR, name);
    await sharp(src)
      .resize(Math.round(size * 0.72), Math.round(size * 0.72)) // padding so the mark doesn't touch the iOS corner mask
      .extend({
        top: Math.round(size * 0.14),
        bottom: Math.round(size * 0.14),
        left: Math.round(size * 0.14),
        right: Math.round(size * 0.14),
        background: BG
      })
      .png({ compressionLevel: 9 })
      .toFile(out);
    console.log(`assets/icons/${name} (${size}x${size}, ${BG} background)`);
  }

  console.log("\nDone.");
}

run().catch((e) => {
  console.error("Favicon generation failed:", e);
  process.exitCode = 1;
});
