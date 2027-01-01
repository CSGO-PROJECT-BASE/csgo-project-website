// Live player numbers on the home page (2 Nov 2026). Reads /api/live once a
// minute while the page is open and on screen. Stays hidden until there is
// something to show. When the launcher's host has not counted for a few
// minutes, only the total number of players is shown.
(function () {
  'use strict';

  const REFRESH_MS = 60 * 1000;
  const LIVE_KEYS = ['online', 'searching', 'inMatch'];
  // Hidden when they are 0 (3 Nov 2026), so the site doesn't look empty at
  // quiet times. Players and Online now always show.
  const HIDE_AT_ZERO = ['searching', 'inMatch'];
  let loadedOnce = false;
  let timer = null;

  function format(n) {
    return Number(n).toLocaleString('en-GB');
  }

  function show(box, numbers) {
    let any = false;
    box.querySelectorAll('[data-live]').forEach(function (item) {
      const key = item.getAttribute('data-live');
      const value = numbers[key];
      const usable =
        typeof value === 'number' &&
        (key === 'players' || (numbers.fresh && LIVE_KEYS.indexOf(key) !== -1)) &&
        !(value === 0 && HIDE_AT_ZERO.indexOf(key) !== -1);
      item.hidden = !usable;
      if (usable) {
        item.querySelector('[data-live-value]').textContent = format(value);
        any = true;
      }
    });
    box.hidden = !any;
    box.classList.remove('is-loading');
    loadedOnce = true;
  }

  function load(box) {
    fetch('/api/live', { headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('status ' + res.status);
        return res.json();
      })
      .then(function (numbers) {
        show(box, numbers || {});
      })
      .catch(function () {
        // Keep whatever was showing and try again next minute. If nothing has
        // ever loaded, give the space back instead of leaving a blank gap.
        if (!loadedOnce) {
          box.hidden = true;
          box.classList.remove('is-loading');
        }
      });
  }

  function start() {
    const box = document.querySelector('[data-live-numbers]');
    if (!box) return;
    load(box);
    timer = setInterval(function () {
      if (!document.hidden) load(box);
    }, REFRESH_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load(box);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  window.CSLiveNumbers = { stop: function () { clearInterval(timer); } };
})();
