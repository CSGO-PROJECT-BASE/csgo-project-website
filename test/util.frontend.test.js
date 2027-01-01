"use strict";

// First frontend (client-side) test in this suite - see test-utils/
// loadClientScript.js for how a plain js/*.js browser global gets loaded
// for real (via jsdom) without a build step or refactor. js/util.js is the
// starting point deliberately: escapeHtml is the one function nearly every
// other client file (chat, friends, csdb, exchange, admin, ...) relies on
// to keep user-supplied text (chat messages, persona names, search terms)
// from becoming executable HTML when spliced into innerHTML - a regression
// here is a real, sitewide XSS hole, not a display nit, and it had zero
// coverage before this file.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

async function loadUtil() {
  const window = await loadClientScript("util.js");
  return window.CSUtil;
}

test("escapeHtml escapes all five HTML-significant characters", async () => {
  const CSUtil = await loadUtil();
  assert.equal(
    CSUtil.escapeHtml(`<script>alert('hi')</script> & "quoted"`),
    "&lt;script&gt;alert(&#39;hi&#39;)&lt;/script&gt; &amp; &quot;quoted&quot;"
  );
});

test("escapeHtml neutralizes an attribute-breakout attempt (the actual XSS shape this exists to stop)", async () => {
  const CSUtil = await loadUtil();
  // The realistic attack this guards: a persona name/chat message containing
  // a literal double-quote, spliced into `<img alt="${escapeHtml(name)}">`.
  // If this ever regressed to only escaping &/</>, the closing quote below
  // would break out of the attribute and let onerror execute.
  const malicious = `x" onerror="alert(1)`;
  const escaped = CSUtil.escapeHtml(malicious);
  assert.ok(!escaped.includes('"'), "a literal double-quote must never survive escaping");
  assert.equal(escaped, "x&quot; onerror=&quot;alert(1)");
});

test("escapeHtml treats null/undefined as an empty string rather than the literal text 'null'/'undefined'", async () => {
  const CSUtil = await loadUtil();
  assert.equal(CSUtil.escapeHtml(null), "");
  assert.equal(CSUtil.escapeHtml(undefined), "");
});

test("avatarImgMarkup escapes both the url and alt text, so neither can break out of the attribute it's placed in", async () => {
  const CSUtil = await loadUtil();
  const markup = CSUtil.avatarImgMarkup('http://evil/x.png" onerror="alert(1)', 'Bob "the hacker"');
  assert.ok(!markup.includes('.png" onerror='), "the url must not be able to inject a new attribute");
  assert.match(markup, /^<img src="[^>]*" alt="[^>]*" data-avatar-fallback>$/);
});

test("avatarImgMarkup falls back to the default avatar for a missing url, not an empty/broken src", async () => {
  const CSUtil = await loadUtil();
  const markup = CSUtil.avatarImgMarkup(null, "Someone");
  assert.match(markup, /^<img src="data:image\/svg\+xml,/);
});

test("rarityColor falls back to the restricted color for an unknown rarity, not undefined/blank", async () => {
  const CSUtil = await loadUtil();
  assert.equal(CSUtil.rarityColor("covert"), CSUtil.RARITY_COLORS.covert);
  assert.equal(CSUtil.rarityColor("not-a-real-rarity"), CSUtil.RARITY_COLORS.restricted);
});

test("rankGroupFor maps a Star tier and a lettered tier to their chart color group", async () => {
  const CSUtil = await loadUtil();
  assert.equal(CSUtil.rankGroupFor("Star"), "star");
  assert.equal(CSUtil.rankGroupFor("Gold Nova II"), "g");
  assert.equal(CSUtil.rankGroupFor(null), null);
});

test("describeFxMeta reports the honest 'approximate' state when no live fetch has ever succeeded", async () => {
  const CSUtil = await loadUtil();
  const described = CSUtil.describeFxMeta({ fetchedAt: null, stale: true });
  assert.equal(described.isStale, true);
  assert.match(described.text, /approximate/i);
});

test("describeFxMeta reports fresh, non-stale rates distinctly from a stale fallback", async () => {
  const CSUtil = await loadUtil();
  const fresh = CSUtil.describeFxMeta({ fetchedAt: Date.now() - 1000, stale: false });
  assert.equal(fresh.isStale, false);
  assert.match(fresh.text, /^Live rates/);

  const stale = CSUtil.describeFxMeta({ fetchedAt: Date.now() - 1000, stale: true });
  assert.equal(stale.isStale, true);
  assert.match(stale.text, /last known rates/i);
});

test("avatarImgMarkup never hides the picture: a hidden picture that waits to be scrolled to never loads", async () => {
  const CSUtil = await loadUtil();
  assert.doesNotMatch(CSUtil.avatarImgMarkup("https://avatars.steamstatic.com/a.jpg", "Bob"), /\bhidden\b/);
});
