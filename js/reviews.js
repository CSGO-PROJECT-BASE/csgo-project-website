// Reviews (2 Nov 2026). Fills in the star rating on the home page and the
// whole /reviews.html page from /api/reviews/summary and /api/reviews.
//
// Every bit of text a player wrote is put on the page with textContent, never
// as HTML, so a review can't add anything to the page but words.
(function () {
  'use strict';

  let SVG = 'http://www.w3.org/2000/svg';
  let STAR_PATH = 'M12 2.5l2.94 6.06 6.66.92-4.85 4.66 1.18 6.62L12 17.6l-5.93 3.16 1.18-6.62L2.4 9.48l6.66-.92z';
  let summaryPromise = null;

  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) throw new Error('status ' + res.status);
      return res.json();
    });
  }

  function getSummary() {
    if (!summaryPromise) summaryPromise = getJson('/api/reviews/summary');
    return summaryPromise;
  }

  function el(tag, className, text) {
    let node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function starRow() {
    let row = el('span', 'stars__row');
    for (let i = 0; i < 5; i++) {
      let svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      let path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', STAR_PATH);
      svg.appendChild(path);
      row.appendChild(svg);
    }
    return row;
  }

  // Five stars, filled to the rating (4.3 fills four and a bit). Size: 'sm',
  // 'md' or 'lg'.
  function stars(rating, size) {
    let wrap = el('span', 'stars stars--' + (size || 'md'));
    let value = Math.max(0, Math.min(5, Number(rating) || 0));
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', 'Rated ' + formatRating(value) + ' out of 5');
    let fill = el('span', 'stars__fill');
    fill.appendChild(starRow());
    // Applied through the CSSOM, like the rest of the site (no style="").
    fill.style.setProperty('--stars-fill', Math.round((value / 5) * 1000) / 10 + '%');
    wrap.appendChild(starRow());
    wrap.appendChild(fill);
    return wrap;
  }

  function formatRating(n) {
    return (Math.round(Number(n) * 10) / 10).toFixed(1);
  }

  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function formatDate(iso) {
    let date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  // Draws one review.
  function reviewCard(review) {
    let card = el('article', 'review-card');
    let top = el('div', 'review-card__top');
    let badge = el('span', 'review-card__initial', (review.name || '?').trim().charAt(0).toUpperCase() || '?');
    badge.setAttribute('aria-hidden', 'true');
    let who = el('div', 'review-card__who');
    who.appendChild(el('p', 'review-card__name', review.name || 'Player'));
    who.appendChild(el('p', 'review-card__date', formatDate(review.date)));
    top.appendChild(badge);
    top.appendChild(who);
    card.appendChild(top);
    card.appendChild(stars(review.stars, 'sm'));
    if (review.text) {
      review.text.split(/\n+/).forEach(function (line) {
        card.appendChild(el('p', 'review-card__text', line));
      });
    }
    card.appendChild(el('p', 'review-card__source', 'Left in our Discord'));
    return card;
  }

  // The line under the big stars, e.g. "4.3 out of 5 from 14 reviews".
  function summaryLine(summary) {
    return formatRating(summary.average) + ' out of 5 from ' + plural(summary.count, 'review');
  }

  // ---- Home page: the rating under the hero buttons ------------------------
  function fillBadges(summary) {
    document.querySelectorAll('[data-review-badge]').forEach(function (badge) {
      badge.classList.remove('is-loading');
      if (summary.average === null || !summary.count) {
        badge.hidden = true;
        return;
      }
      badge.textContent = '';
      badge.appendChild(stars(summary.average, 'md'));
      badge.appendChild(el('span', 'review-badge__text', summaryLine(summary)));
      badge.hidden = false;
    });
  }

  // ---- Home page: "What players say" -------------------------------------
  function fillHomeSection(summary) {
    let section = document.querySelector('[data-review-section]');
    if (!section || summary.average === null || !summary.count) return;
    let score = section.querySelector('[data-review-score]');
    if (score) {
      score.textContent = '';
      score.appendChild(el('span', 'review-score__number', formatRating(summary.average)));
      score.appendChild(stars(summary.average, 'lg'));
      score.appendChild(el('span', 'review-score__count', 'out of 5 from ' + plural(summary.count, 'review')));
    }
    section.hidden = false;
    let list = section.querySelector('[data-review-latest]');
    if (!list) return;
    getJson('/api/reviews?page=1')
      .then(function (page) {
        let withWords = (page.reviews || []).filter(function (r) {
          return r.text && r.stars >= 4;
        });
        withWords.slice(0, 3).forEach(function (review) {
          list.appendChild(reviewCard(review));
        });
        // 3 Nov 2026: with no written reviews to show yet, a line asking for
        // one instead of an empty gap.
        if (!withWords.length) {
          let ask = el('p', 'reviews-home__empty');
          ask.appendChild(document.createTextNode('Played a few matches? Tell us what you think in the leave-feedback channel in our '));
          let link = el('a', null, 'Discord');
          link.href = 'https://discord.gg/your-invite';
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          ask.appendChild(link);
          ask.appendChild(document.createTextNode('.'));
          list.replaceWith(ask);
        }
      })
      .catch(function () {
        /* the score is already showing; the cards are a bonus */
      });
  }

  // ---- Our Discord support rating (17 Dec 2026) ---------------------------
  // How players rated the help they got in their support tickets. Shown on
  // its own, never mixed into the review score.
  function supportCount(support) {
    return 'out of 5 from ' + plural(support.count, 'support ticket rating');
  }

  // Draws the stars our support got.
  function fillSupport(summary) {
    let support = summary && summary.support;
    let ready = support && support.count && support.average !== null && support.average !== undefined;

    let line = document.querySelector('[data-support-line]');
    if (line) {
      line.textContent = '';
      if (ready) {
        line.appendChild(stars(support.average, 'sm'));
        line.appendChild(
          el('span', 'support-line__text', 'Our Discord support: ' + formatRating(support.average) + ' ' + supportCount(support))
        );
      }
      line.hidden = !ready;
    }

    let block = document.querySelector('[data-support-rating]');
    if (!block) return;
    if (!ready) {
      block.hidden = true;
      return;
    }
    let score = block.querySelector('[data-support-score]');
    if (score) {
      score.textContent = '';
      let row = el('div', 'review-score');
      row.appendChild(el('span', 'review-score__number', formatRating(support.average)));
      row.appendChild(stars(support.average, 'lg'));
      row.appendChild(el('span', 'review-score__count', supportCount(support)));
      score.appendChild(row);
      if (support.happyShare !== null && support.happyShare !== undefined) {
        score.appendChild(el('p', 'support-rating__happy', support.happyShare + '% of players rated their ticket 4 or 5 stars.'));
      }
    }
    block.hidden = false;
  }

  // ---- The reviews page ---------------------------------------------------
  function fillPageSummary(summary) {
    let box = document.querySelector('[data-review-page-summary]');
    if (!box) return;
    box.textContent = '';
    if (summary.average === null || !summary.count) {
      box.appendChild(el('p', 'review-score__count', 'No reviews yet. Be the first!'));
      return;
    }
    let score = el('div', 'review-score');
    score.appendChild(el('span', 'review-score__number', formatRating(summary.average)));
    score.appendChild(stars(summary.average, 'lg'));
    score.appendChild(el('span', 'review-score__count', 'out of 5 from ' + plural(summary.count, 'review')));
    box.appendChild(score);

    let parts = el('ul', 'review-parts');
    let ours = summary.ours || {};
    if (ours.count) {
      parts.appendChild(el('li', null, 'Our Discord: ' + formatRating(ours.average) + ' out of 5 from ' + plural(ours.count, 'review')));
    }
    let tp = summary.trustpilot;
    if (tp && tp.count) {
      let li = el('li');
      li.appendChild(document.createTextNode('Trustpilot: '));
      let link = el('a', null, 'TrustScore ' + formatRating(tp.trustScore) + ' out of 5 from ' + plural(tp.count, 'review'));
      link.href = tp.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      li.appendChild(link);
      parts.appendChild(li);
    }
    box.appendChild(parts);

    let tpButton = document.querySelector('[data-trustpilot-write]');
    if (tpButton && tp && tp.reviewUrl) tpButton.href = tp.reviewUrl;
  }

  // Loads the list of reviews.
  function startList() {
    let list = document.querySelector('[data-review-list]');
    if (!list) return;
    let more = document.querySelector('[data-review-more]');
    let status = document.querySelector('[data-review-status]');
    let page = 0;
    let loading = false;

    function load() {
      if (loading) return;
      loading = true;
      if (more) more.disabled = true;
      getJson('/api/reviews?page=' + (page + 1))
        .then(function (result) {
          page = result.page || page + 1;
          (result.reviews || []).forEach(function (review) {
            list.appendChild(reviewCard(review));
          });
          if (status) {
            status.textContent = result.total
              ? ''
              : 'No reviews from our Discord yet. Leave the first one in the leave-feedback channel.';
          }
          if (more) more.hidden = !(result.pages && page < result.pages);
        })
        .catch(function () {
          if (status) status.textContent = 'The reviews could not be loaded just now. Try again in a minute.';
        })
        .then(function () {
          loading = false;
          if (more) more.disabled = false;
        });
    }

    if (more) more.addEventListener('click', load);
    load();
  }

  // Loads the numbers and starts.
  function start() {
    let needsSummary =
      document.querySelector(
        '[data-review-badge], [data-review-section], [data-review-page-summary], [data-support-rating], [data-support-line]'
      ) !== null;
    if (needsSummary) {
      getSummary()
        .then(function (summary) {
          fillBadges(summary);
          fillHomeSection(summary);
          fillPageSummary(summary);
          fillSupport(summary);
        })
        .catch(function () {
          document.querySelectorAll('[data-review-badge]').forEach(function (badge) {
            badge.classList.remove('is-loading');
            badge.hidden = true;
          });
          let box = document.querySelector('[data-review-page-summary]');
          if (box) box.textContent = 'The rating could not be loaded just now.';
        });
    }
    startList();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
