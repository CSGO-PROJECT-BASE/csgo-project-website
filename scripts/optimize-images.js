"use strict";

// One-time image optimization pass - NOT part of the normal build/start
// flow (see package.json: this isn't wired into any npm script that runs
// automatically). Run manually with `node scripts/optimize-images.js`
// whenever a new oversized source asset gets added.
//
// Resizes each asset down to a reasonable max dimension for how it's
// actually rendered on the site, and re-compresses it. Overwrites files
// in place (git history keeps the originals recoverable if ever needed).

const path = require("path");
const fs = require("fs");
const sharp = require("sharp");

const ROOT = path.join(__dirname, "..");

const jobs = [
  {
    // Sidebar/header logo, rendered at 38-44px - a couple hundred KB was
    // never earned here.
    file: "assets/logo.png",
    maxWidth: 176, // ~4x the largest on-page render size, for crisp HiDPI
    type: "png"
  },
  {
    // CSS background-size:cover hero image, used on the marketing hero,
    // login page, and several app-page hero panels - never rendered wider
    // than a typical desktop viewport. Converted from PNG to JPEG (no
    // transparency was actually used) for a much better compression ratio
    // on a photographic image.
    file: "assets/login_background.jpg",
    maxWidth: 1920,
    type: "jpeg"
  },
  {
    // News-card / map showcase thumbnails, rendered at 330x186 (about
    // 660x372 at 2x DPI) - the originals were full-resolution screenshots.
    file: "assets/maps/dust2.jpg",
    maxWidth: 900,
    type: "jpeg"
  },
  {
    file: "assets/maps/inferno.jpg",
    maxWidth: 900,
    type: "jpeg"
  },
  {
    file: "assets/maps/mirage.jpg",
    maxWidth: 900,
    type: "jpeg"
  },
  {
    file: "assets/maps/nuke.jpg",
    maxWidth: 900,
    type: "jpeg"
  },
  {
    // News-card thumbnail for the "Weapon Skin Showcase" post, rendered at
    // the same 330x186 as the map thumbnails above.
    file: "assets/weapon-skins.jpg",
    maxWidth: 900,
    type: "jpeg"
  }
];

// Makes the pictures smaller.
async function run() {
  console.log("Optimizing images...\n");
  let totalBefore = 0;
  let totalAfter = 0;

  for (const job of jobs) {
    const fullPath = path.join(ROOT, job.file);
    if (!fs.existsSync(fullPath)) {
      console.warn(`Skipping ${job.file} - not found`);
      continue;
    }

    const before = fs.statSync(fullPath).size;
    const buffer = fs.readFileSync(fullPath);
    let pipeline = sharp(buffer).resize({ width: job.maxWidth, withoutEnlargement: true });

    if (job.type === "png") {
      pipeline = pipeline.png({ compressionLevel: 9, palette: true });
    } else {
      pipeline = pipeline.jpeg({ quality: 78, mozjpeg: true });
    }

    const output = await pipeline.toBuffer();
    fs.writeFileSync(fullPath, output);

    const after = output.length;
    totalBefore += before;
    totalAfter += after;

    console.log(
      `${job.file}: ${(before / 1024).toFixed(1)}KB -> ${(after / 1024).toFixed(1)}KB ` +
        `(-${(100 - (after / before) * 100).toFixed(0)}%)`
    );
  }

  console.log(
    `\nTotal: ${(totalBefore / 1024).toFixed(1)}KB -> ${(totalAfter / 1024).toFixed(1)}KB ` +
      `(-${(100 - (totalAfter / totalBefore) * 100).toFixed(0)}%)`
  );
}

run().catch((e) => {
  console.error("Image optimization failed:", e);
  process.exitCode = 1;
});
