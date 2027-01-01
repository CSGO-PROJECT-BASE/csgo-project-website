"use strict";

// The game's news feed (server/lib/newsFeed.js), 21 Nov 2026.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { parseNewsPage, newsFeed, monthLabel, postBody } = require("../server/lib/newsFeed");

const SAMPLE = `<%- include('partials/head', { title: 'News' }) %>
<h2 id="december-2026" class="reveal">December 2026 Update</h2>
<p class="reveal">Snow &amp; ice on Dust 2, and &quot;faster&quot; queues.</p>
<h3 class="reveal">Maps</h3>
<ul><li>One</li></ul>
<img src="/assets/update-shots/snow-dust-960.webp" />
<span class="news-anchor"></span><h2 id="november-2026" class="reveal">November 2026 Update</h2>
<p class="reveal">XP and Prestige.</p>
<h3>Fair play</h3><h3>Fixes</h3>
<img src="/assets/update-shots/after-match-coach-960.webp" />
<div class="legal-toc-col"><h2 id="not-a-post">On this page</h2></div>
<%- include('partials/footer') %>`;

test("each month's heading becomes one item, newest first", () => {
  const items = parseNewsPage(SAMPLE, () => false);
  assert.deepStrictEqual(items.map((i) => i.id), ["december-2026", "november-2026"]);
  assert.strictEqual(items[0].title, "December 2026 Update");
  assert.strictEqual(items[0].date, "December 2026");
  assert.strictEqual(items[0].summary, 'Snow & ice on Dust 2, and "faster" queues.');
  assert.deepStrictEqual(items[1].sections, ["Fair play", "Fixes"]);
  assert.strictEqual(items[1].link, "/news.html#november-2026");
});

test("pictures: the month card first, then the post's first picture, then the site picture", () => {
  const have = new Set(["card-november.jpg", "snow-dust.jpg"]);
  const items = parseNewsPage(SAMPLE, (name) => have.has(name));
  assert.strictEqual(items[0].image, "/assets/update-shots/game/snow-dust.jpg");
  assert.strictEqual(items[1].image, "/assets/update-shots/game/card-november.jpg");
  const none = parseNewsPage(SAMPLE, () => false);
  assert.strictEqual(none[0].image, "/assets/og-image.jpg");
});

test("month labels", () => {
  assert.strictEqual(monthLabel("august-2026"), "August 2026");
  assert.strictEqual(monthLabel("stats-page"), "");
});

test("the real News page gives at least one item with full addresses", () => {
  const feed = newsFeed("https://www.example.com");
  assert.ok(feed.items.length >= 1);
  for (const item of feed.items) {
    assert.ok(item.title && item.summary, item.id + " has a title and summary");
    assert.ok(item.link.startsWith("https://www.example.com/news.html#"));
    assert.ok(item.image.startsWith("https://www.example.com/assets/"));
    assert.ok(/\.jpg$/.test(item.image), "the game cannot show .webp: " + item.image);
    const local = path.join(__dirname, "..", item.image.replace("https://www.example.com/", ""));
    assert.ok(fs.existsSync(local), "picture is there: " + local);
  }
});


test("the post body comes out as headings, text, lists and pictures, in order", () => {
  const html = `<p class="reveal">Lead with a <a href="/features.html">link</a>.</p>
<h3 class="reveal">Fair play</h3>
<ul class="reveal"><li>One &amp; two</li><li><strong>Three</strong> four</li></ul>
<div class="news-shots"><figure class="app-shot reveal">
  <a href="/assets/update-shots/coach.webp"><img src="/assets/update-shots/coach-960.webp" alt="x" /></a>
  <figcaption><strong>After-match coach</strong> What went well.</figcaption>
</figure></div>`;
  assert.deepStrictEqual(postBody(html), [
    { type: "text", text: "Lead with a link ." },
    { type: "heading", text: "Fair play" },
    { type: "list", items: ["One & two", "Three four"] },
    { type: "picture", src: "/assets/update-shots/coach-960.webp", title: "After-match coach", caption: "What went well." }
  ]);
});

test("no HTML gets through to the phone app", () => {
  const html = `<p>Hi <script>alert(1)</script><b>there</b></p><ul><li><img src=x onerror=alert(1)>ok</li></ul>`;
  const text = JSON.stringify(postBody(html));
  assert.ok(!/[<>]/.test(text), text);
});

test("the phone picture is the post's first picture, or the game picture when it has none", () => {
  const items = parseNewsPage(SAMPLE, () => false);
  assert.strictEqual(items[0].picture, "/assets/update-shots/snow-dust-960.webp");
  const bare = parseNewsPage(`<h2 id="may-2027">May 2027 Update</h2><p>Text.</p>`, () => false);
  assert.strictEqual(bare[0].picture, "/assets/og-image.jpg");
  assert.deepStrictEqual(bare[0].body, [{ type: "text", text: "Text." }]);
});

test("the real News page gives every post a body with full picture addresses", () => {
  const feed = newsFeed("https://www.example.com");
  for (const item of feed.items) {
    assert.ok(item.body.length >= 2, item.id + " has a body");
    assert.ok(item.picture.startsWith("https://www.example.com/assets/"), item.picture);
    for (const block of item.body) {
      if (block.type !== "picture") continue;
      assert.ok(block.src.startsWith("https://www.example.com/assets/"), block.src);
      const local = path.join(__dirname, "..", block.src.replace("https://www.example.com/", ""));
      assert.ok(fs.existsSync(local), "picture is there: " + local);
    }
  }
});

test("latestNews gives the newest entries first, ready for the Home page", () => {
  const { latestNews } = require("../server/lib/newsFeed");
  const two = latestNews(2);
  assert.equal(two.length, 2);
  for (const item of two) {
    assert.ok(item.title && item.summary && item.link);
  }
  assert.deepEqual(two[0], latestNews(1)[0]);
});
