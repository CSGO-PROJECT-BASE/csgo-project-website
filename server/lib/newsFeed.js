// The news feed for the game's main menu (21 Nov 2026).
//
// The News column in the game used to show Valve's old CS:GO blog. It now
// shows our own news, and this file is where it comes from: GET /news.json.
//
// There is only ONE place news is written: views/news.ejs, the News page.
// This file reads that page and turns each month's post (each <h2>) into one
// news item, so a post added to the News page shows up in the game by itself,
// with nothing else to update.
//
// PICTURES. The game cannot show .webp pictures, so the game gets .jpg copies
// kept in assets/update-shots/game/. For each post it uses, in this order:
//   1. game/card-<month>.jpg   (the home page news card for that month)
//   2. game/<first picture in the post>.jpg
//   3. /assets/og-image.jpg     (the site's own link picture)
// A new post with no .jpg copy still works; it just shows the site picture.

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const NEWS_VIEW = path.join(ROOT, "views", "news.ejs");
const GAME_PICTURES = path.join(ROOT, "assets", "update-shots", "game");
const FALLBACK_PICTURE = "/assets/og-image.jpg";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december"];

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function plainText(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function monthLabel(id) {
  const m = /^([a-z]+)-(\d{4})$/.exec(id || "");
  if (!m || !MONTHS.includes(m[1])) return "";
  return m[1].charAt(0).toUpperCase() + m[1].slice(1) + " " + m[2];
}

function gamePictureFor(id, sectionHtml, pictureExists) {
  const names = [];
  const month = /^([a-z]+)-\d{4}$/.exec(id || "");
  if (month) names.push("card-" + month[1]);
  const firstImg = /<img\b[^>]*\bsrc="([^"]+)"/i.exec(sectionHtml);
  if (firstImg) {
    // "/assets/update-shots/after-match-coach-960.webp" -> "after-match-coach"
    const base = path.basename(firstImg[1]).replace(/\.[a-z0-9]+$/i, "").replace(/-\d+$/, "");
    if (base) names.push(base);
  }
  for (const name of names) {
    if (pictureExists(name + ".jpg")) return "/assets/update-shots/game/" + name + ".jpg";
  }
  return FALLBACK_PICTURE;
}

/** The picture address as the page has it, with the -960 size kept. */
function pictureSrc(figureHtml) {
  const img = /<img\b[^>]*\bsrc="([^"]+)"/i.exec(figureHtml);
  return img ? img[1] : "";
}

/** The post's text as plain blocks, in the order the page has them. */
function postBody(sectionHtml) {
  const blocks = [];
  const re = /<(h3|p|ul|ol|figure)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(sectionHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    if (tag === "h3" || tag === "p") {
      const text = plainText(inner);
      if (text) blocks.push({ type: tag === "h3" ? "heading" : "text", text });
    } else if (tag === "ul" || tag === "ol") {
      const items = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let li;
      while ((li = liRe.exec(inner)) !== null) {
        const text = plainText(li[1]);
        if (text) items.push(text);
      }
      if (items.length) blocks.push({ type: "list", items });
    } else {
      const src = pictureSrc(inner);
      if (!src) continue;
      const capMatch = /<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i.exec(inner);
      const capHtml = capMatch ? capMatch[1] : "";
      const strong = /<strong\b[^>]*>([\s\S]*?)<\/strong>/i.exec(capHtml);
      const title = strong ? plainText(strong[1]) : "";
      const caption = plainText(strong ? capHtml.replace(strong[0], " ") : capHtml);
      blocks.push({ type: "picture", src, title, caption });
    }
  }
  return blocks;
}

/**
 * Turns the News page's text into news items, newest first (the order the
 * page is written in). `pictureExists(fileName)` says whether
 * assets/update-shots/game/<fileName> is there.
 */
function parseNewsPage(source, pictureExists) {
  // Leave out the template tags (the head, header and footer includes).
  let html = source.replace(/<%[\s\S]*?%>/g, "");
  // The posts end where the "On this page" column starts.
  const end = html.indexOf('class="legal-toc-col"');
  if (end > 0) html = html.slice(0, end);

  const items = [];
  const headingRe = /<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi;
  const headings = [];
  let m;
  while ((m = headingRe.exec(html)) !== null) {
    headings.push({ attrs: m[1], inner: m[2], start: m.index, after: headingRe.lastIndex });
  }
  headings.forEach((h, i) => {
    const idMatch = /\bid="([^"]+)"/.exec(h.attrs);
    const id = idMatch ? idMatch[1] : "";
    const title = plainText(h.inner);
    if (!id || !title) return;
    const section = html.slice(h.after, i + 1 < headings.length ? headings[i + 1].start : html.length);
    const firstP = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(section);
    const sections = [];
    const h3Re = /<h3\b[^>]*>([\s\S]*?)<\/h3>/gi;
    let s;
    while ((s = h3Re.exec(section)) !== null) {
      const t = plainText(s[1]);
      if (t) sections.push(t);
    }
    const body = postBody(section);
    const image = gamePictureFor(id, section, pictureExists);
    const firstPicture = body.find((block) => block.type === "picture");
    items.push({
      id,
      title,
      date: monthLabel(id) || title,
      summary: firstP ? plainText(firstP[1]) : "",
      sections,
      image,
      link: "/news.html#" + id,
      picture: firstPicture ? firstPicture.src : pictureSrc(section) || image,
      body
    });
  });
  return items;
}

let cache = { mtimeMs: -1, items: [] };

/** The news items, read again only when news.ejs has changed. */
function getNewsItems() {
  const stat = fs.statSync(NEWS_VIEW);
  if (stat.mtimeMs !== cache.mtimeMs) {
    const source = fs.readFileSync(NEWS_VIEW, "utf8");
    const items = parseNewsPage(source, (name) => fs.existsSync(path.join(GAME_PICTURES, name)));
    cache = { mtimeMs: stat.mtimeMs, items };
  }
  return cache.items;
}

/** A page address ("/assets/...") made full; full ones are left alone. */
function fullAddress(origin, address) {
  return /^https?:\/\//i.test(address) ? address : origin + address;
}

function newsFeed(origin) {
  const items = getNewsItems().map((item) => ({
    ...item,
    image: fullAddress(origin, item.image),
    link: fullAddress(origin, item.link),
    picture: fullAddress(origin, item.picture),
    body: item.body.map((block) =>
      block.type === "picture" ? { ...block, src: fullAddress(origin, block.src) } : block)
  }));
  return { site: origin, newsPage: origin + "/news.html", items };
}

/**
 * The newest posts for the Home page of the signed-in site, newest first, so
 * Home always matches the News page (23 Dec 2026, it used to be typed in by
 * hand and still said October).
 */
function latestNews(count) {
  return getNewsItems().slice(0, count).map((item) => ({
    title: item.title,
    date: item.date,
    summary: item.summary,
    link: item.link
  }));
}

module.exports = { newsFeed, latestNews, parseNewsPage, monthLabel, postBody };
