"use strict";

// Loads one or more js/*.js files the same way a real page's <script> tags
// would, into a real (jsdom) DOM - these files are plain browser globals
// (window.CSUtil = ..., not CommonJS/ES modules), so they can't be
// require()'d directly the way every server/lib/*.js file can. This is the
// smallest way to run them for real and get back the window they attached
// themselves to: no framework, no build step, no refactor of the file under
// test - jsdom is a DOM implementation, not a test framework (node:test
// still runs/asserts everything, exactly as it does for every server-side
// test).
//
// Deliberately NOT swapping window.eval for this (tried first): jsdom's
// window.eval doesn't expose `window` as a bare identifier the way a real
// <script src> load does, which breaks every file in js/ (all of them open
// with `window.X = (function () { ... })()`), so this injects real <script>
// elements instead, matching how the page really loads them.
//
// Lives in test-utils/, one level OUTSIDE test/, on purpose: `node --test`'s
// default file discovery treats every .js file under any directory literally
// named test/ or tests/ (at any depth) as its own test file to run -
// verified live, a copy of this file placed at test/helpers/loadClientScript.js
// was picked up and executed as a (trivially passing, 0-assertion) "test" in
// its own right, adding a slow, pointless jsdom-loading no-op to every test
// run. Being outside test/ avoids that without needing any glob/config
// changes to package.json's plain `node --test`.
//
// ASYNC, and why: most files under test (chat.js, donations.js, csdb.js, ...)
// gate their entire body behind `document.addEventListener('DOMContentLoaded',
// ...)`. jsdom fires ITS OWN "natural" DOMContentLoaded asynchronously a tick
// or so after construction, not synchronously - so a script injected right
// after `new JSDOM(...)` returns is registering a listener for an event that
// hasn't happened YET, and firing a synthetic one immediately would race the
// natural one, in practice double-invoking the file's init logic (a real,
// reproducible failure mode verified while building this: setInterval'd
// polling loops starting twice, fetches firing twice). Awaiting the natural
// event first - before any script under test is even injected - means it can
// never fire again afterward, so exactly one manually-dispatched
// DOMContentLoaded (once every script is in place) reliably runs init logic
// exactly once, matching a real page load's guarantee.

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

function runInlineScript(window, code) {
  const scriptEl = window.document.createElement("script");
  scriptEl.textContent = code;
  window.document.body.appendChild(scriptEl);
}

/**
 * @param {string|string[]} relativePaths one or more filenames under js/,
 *   loaded in order (matching real script load order - see
 *   views/partials/scripts.ejs) - e.g. ["util.js", "chat.js"].
 * @param {object} [options]
 * @param {string} [options.html] initial document body markup - should match
 *   the real page's structure closely enough for the file under test's own
 *   getElementById/querySelector calls to find what they expect.
 * @param {string} [options.url]
 * @param {typeof fetch} [options.fetch] installed as window.fetch BEFORE any
 *   script runs, so even a file that calls fetch() during its own
 *   DOMContentLoaded handler sees the mock.
 * @param {(window: import("jsdom").DOMWindow) => void} [options.stub] runs
 *   right before the files under test load - for stubbing globals a real
 *   page would have loaded already (window.CSAuth, window.CSReveal, etc.)
 *   without needing to load (or fully reimplement) that file for real.
 * @param {boolean} [options.dispatchDOMContentLoaded] default true - fire a
 *   synthetic DOMContentLoaded once every script has loaded. Set false if a
 *   test wants to control that moment itself (e.g. to install more stubs
 *   first).
 * @returns {Promise<import("jsdom").DOMWindow>}
 */
async function loadClientScript(relativePaths, options = {}) {
  const dom = new JSDOM(options.html || "<!doctype html><html><body></body></html>", {
    url: options.url || "http://localhost/",
    runScripts: "dangerously",
    pretendToBeVisual: true
  });
  const window = dom.window;

  // Let jsdom's own natural DOMContentLoaded happen FIRST, before injecting
  // anything - see the header comment above for why this ordering is what
  // makes the later manual dispatch exactly-once rather than a race.
  await new Promise((resolve) => {
    if (window.document.readyState !== "loading") resolve();
    else window.document.addEventListener("DOMContentLoaded", resolve, { once: true });
  });

  if (options.fetch) window.fetch = options.fetch;
  if (options.stub) options.stub(window);

  const files = Array.isArray(relativePaths) ? relativePaths : [relativePaths];
  for (const file of files) {
    const code = fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8");
    runInlineScript(window, code);
  }

  if (options.dispatchDOMContentLoaded !== false) {
    window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true, cancelable: true }));
  }

  return window;
}

module.exports = { loadClientScript };
