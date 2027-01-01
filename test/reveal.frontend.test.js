"use strict";

// js/reveal.js fades things in once they are on screen. It used to wait for
// 15% of the element, which a 200 row leaderboard can never have on screen, so
// the table stayed blank whenever its rows arrived before the first check.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

const SCREEN_HEIGHT = 900;

// Does what a browser does for an element at `top` that is `height` tall.
async function isShown({ top, height }) {
  const window = await loadClientScript("reveal.js", {
    html: '<!doctype html><html><body><div class="reveal" id="box"></div></body></html>',
    stub(win) {
      win.IntersectionObserver = class {
        constructor(callback, options) {
          this.callback = callback;
          this.threshold = options.threshold;
          this.bottom = SCREEN_HEIGHT + parseInt(options.rootMargin.split(" ")[2], 10);
        }
        observe(target) {
          const seen = Math.min(this.bottom, top + height) - Math.max(0, top);
          const isIntersecting = seen >= 0 && seen / height >= this.threshold;
          this.callback([{ target, isIntersecting }]);
        }
        unobserve() {}
      };
    },
  });
  window.CSReveal.init();
  return window.document.getElementById("box").classList.contains("is-visible");
}

test("a table far taller than the screen is shown", async () => {
  assert.equal(await isShown({ top: 572, height: 12103 }), true);
});

test("a normal card on screen is shown, and one below the screen waits", async () => {
  assert.equal(await isShown({ top: 200, height: 300 }), true);
  assert.equal(await isShown({ top: 1200, height: 300 }), false);
});
