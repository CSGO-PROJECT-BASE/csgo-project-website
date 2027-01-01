"use strict";

// js/reviews.js (2 Nov 2026): the star rating on the home page and the
// reviews page. Mainly checks that a review's words go on the page as plain
// text, never as HTML.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

const SUMMARY = {
  average: 4.4,
  count: 14,
  ours: { average: 4.6, count: 8, breakdown: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 6 } },
  trustpilot: {
    average: 4.3,
    trustScore: 3.9,
    count: 6,
    url: "https://uk.trustpilot.com/review/example.com",
    reviewUrl: "https://uk.trustpilot.com/evaluate/example.com"
  }
};

const PAGE = {
  reviews: [
    { id: 2, name: '<img src=x onerror="alert(1)">', stars: 5, text: "<b>Great</b> servers\nno lag", date: "2026-11-02T10:00:00.000Z" },
    { id: 1, name: "Gary", stars: 4, text: "", date: "2026-11-01T10:00:00.000Z" }
  ],
  total: 12,
  page: 1,
  pages: 2
};

function fakeFetch(summary, page) {
  return async (url) => ({
    ok: true,
    status: 200,
    json: async () => (String(url).includes("/summary") ? summary : page)
  });
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("home page: the badge shows the stars and the score", async () => {
  const window = await loadClientScript("reviews.js", {
    html: "<a data-review-badge hidden></a><section data-review-section hidden><div data-review-score></div><div data-review-latest></div></section>",
    fetch: fakeFetch(SUMMARY, PAGE)
  });
  await tick();
  const badge = window.document.querySelector("[data-review-badge]");
  assert.equal(badge.hidden, false);
  assert.match(badge.textContent, /4\.4 out of 5 from 14 reviews/);
  assert.equal(badge.querySelector(".stars").getAttribute("aria-label"), "Rated 4.4 out of 5");
  const fill = badge.querySelector(".stars__fill").style.getPropertyValue("--stars-fill");
  assert.equal(fill, "88%");
  const section = window.document.querySelector("[data-review-section]");
  assert.equal(section.hidden, false);
  // Only reviews with words and 4 or 5 stars are picked for the home page.
  assert.equal(section.querySelectorAll(".review-card").length, 1);
});

test("home page: nothing shows when there are no reviews anywhere", async () => {
  const window = await loadClientScript("reviews.js", {
    html: "<a data-review-badge hidden></a><section data-review-section hidden></section>",
    fetch: fakeFetch({ average: null, count: 0, ours: { count: 0 }, trustpilot: null }, { reviews: [] })
  });
  await tick();
  assert.equal(window.document.querySelector("[data-review-badge]").hidden, true);
  assert.equal(window.document.querySelector("[data-review-section]").hidden, true);
});

test("reviews page: names and words are plain text, and Show more appears when there is another page", async () => {
  const window = await loadClientScript("reviews.js", {
    html:
      '<div data-review-page-summary></div><a data-trustpilot-write href="#"></a>' +
      "<div data-review-list></div><p data-review-status></p><button data-review-more hidden></button>",
    fetch: fakeFetch(SUMMARY, PAGE)
  });
  await tick();
  const doc = window.document;
  assert.equal(doc.querySelectorAll("[data-review-list] img").length, 0, "a name must never become an image tag");
  assert.equal(doc.querySelectorAll("[data-review-list] b").length, 0, "review words must never become HTML");
  const names = [...doc.querySelectorAll(".review-card__name")].map((n) => n.textContent);
  assert.deepEqual(names, ['<img src=x onerror="alert(1)">', "Gary"]);
  assert.equal(doc.querySelectorAll(".review-card__text").length, 2, "one paragraph per line");
  assert.equal(doc.querySelector("[data-review-more]").hidden, false);
  assert.match(doc.querySelector("[data-review-page-summary]").textContent, /Trustpilot: TrustScore 3\.9 out of 5 from 6 reviews/);
  assert.equal(doc.querySelector("[data-trustpilot-write]").href, SUMMARY.trustpilot.reviewUrl);
});

test("home page: with no written reviews, a line asks for one instead of an empty gap", async () => {
  const window = await loadClientScript("reviews.js", {
    html: '<a data-review-badge class="is-loading"></a><section data-review-section hidden><div data-review-score></div><div data-review-latest></div></section>',
    fetch: fakeFetch(SUMMARY, { reviews: [{ id: 1, name: "Gary", stars: 5, text: "", date: "2026-11-01T10:00:00.000Z" }] })
  });
  await tick();
  const doc = window.document;
  assert.equal(doc.querySelector("[data-review-badge]").classList.contains("is-loading"), false);
  assert.match(doc.querySelector(".reviews-home__empty").textContent, /leave-feedback channel/);
  assert.equal(doc.querySelectorAll(".review-card").length, 0);
});

// Our Discord support rating (17 Dec 2026).
const WITH_SUPPORT = {
  ...SUMMARY,
  support: { average: 4.6, count: 27, breakdown: { 1: 1, 2: 0, 3: 1, 4: 5, 5: 20 }, happyShare: 93 }
};

test("reviews page: the support rating shows on its own", async () => {
  const window = await loadClientScript("reviews.js", {
    html:
      "<div data-review-page-summary></div>" +
      "<section data-support-rating hidden><div data-support-score></div></section>" +
      "<div data-review-list></div><p data-review-status></p><button data-review-more hidden></button>",
    fetch: fakeFetch(WITH_SUPPORT, PAGE)
  });
  await tick();
  const doc = window.document;
  const block = doc.querySelector("[data-support-rating]");
  assert.equal(block.hidden, false);
  assert.match(block.textContent, /4\.6/);
  assert.match(block.textContent, /out of 5 from 27 support ticket ratings/);
  assert.match(block.textContent, /93% of players rated their ticket 4 or 5 stars/);
  // The review score above is untouched by it.
  assert.match(doc.querySelector("[data-review-page-summary]").textContent, /out of 5 from 14 reviews/);
});

test("home page: a line under the review score shows the support rating", async () => {
  const window = await loadClientScript("reviews.js", {
    html:
      "<a data-review-badge hidden></a><section data-review-section hidden><div data-review-score></div>" +
      "<a data-support-line hidden></a><div data-review-latest></div></section>",
    fetch: fakeFetch(WITH_SUPPORT, PAGE)
  });
  await tick();
  const line = window.document.querySelector("[data-support-line]");
  assert.equal(line.hidden, false);
  assert.match(line.textContent, /Our Discord support: 4\.6 out of 5 from 27 support ticket ratings/);
  assert.equal(line.querySelector(".stars").getAttribute("aria-label"), "Rated 4.6 out of 5");
});

test("before the first support rating nothing about support shows", async () => {
  const window = await loadClientScript("reviews.js", {
    html:
      "<section data-review-section hidden><div data-review-score></div><a data-support-line hidden></a></section>" +
      "<section data-support-rating hidden><div data-support-score></div></section>",
    fetch: fakeFetch({ ...SUMMARY, support: null }, PAGE)
  });
  await tick();
  assert.equal(window.document.querySelector("[data-support-line]").hidden, true);
  assert.equal(window.document.querySelector("[data-support-rating]").hidden, true);
});
