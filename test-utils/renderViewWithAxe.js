"use strict";

// Renders a real views/**/*.ejs file exactly as server/index.js does (same
// ejs.renderFile call, same views/ root) and runs axe-core against the
// result in jsdom - real markup, no framework, no fixture drift from the
// actual page. Lives in test-utils/ for the same reason as
// loadClientScript.js (see that file's header): node --test's default file
// discovery would otherwise pick this up as its own (pointless) test file.
//
// Known, accepted limitation: jsdom has no CSS layout engine, so any axe
// rule that needs real computed style/visibility (color-contrast being the
// main one) can't be reliably evaluated here - axe reports those as
// "incomplete" rather than pass/fail rather than guessing, and this helper
// does not fail a check on incomplete results, only on genuine violations.
// This is real, useful coverage for structural/semantic accessibility
// (missing alt text, label associations, ARIA validity, heading/landmark
// structure, duplicate ids) - not a replacement for an occasional real-
// browser/manual contrast check.

const path = require("path");
const fs = require("fs");
const ejs = require("ejs");
const { JSDOM } = require("jsdom");

const VIEWS_ROOT = path.join(__dirname, "..", "views");
const AXE_SOURCE = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

/**
 * @param {string} viewName e.g. "index" or "pages/donations" (no .ejs extension)
 * @param {object} [locals] extra locals beyond the baseline every page gets
 * @returns {Promise<{ html: string, results: import("axe-core").AxeResults, window: import("jsdom").DOMWindow }>}
 */
async function renderViewWithAxe(viewName, locals = {}) {
  const baseLocals = {
    siteOrigin: "http://localhost:3000",
    canonicalUrl: "http://localhost:3000/",
    assetVersion: "test",
    active: null,
    isAdmin: false
  };
  const html = await ejs.renderFile(path.join(VIEWS_ROOT, `${viewName}.ejs`), Object.assign(baseLocals, require("../server/lib/i18n").pageLocals("en", ""), locals));

  const dom = new JSDOM(html, { url: "http://localhost:3000/", runScripts: "dangerously" });
  const window = dom.window;
  const scriptEl = window.document.createElement("script");
  scriptEl.textContent = AXE_SOURCE;
  window.document.body.appendChild(scriptEl);
  // axe attaches itself to window.axe synchronously once the injected
  // <script> finishes executing (it's a plain UMD build, no async init) -
  // one microtask/macrotask tick is enough margin either way.
  await new Promise((resolve) => setTimeout(resolve, 0));

  const results = await new Promise((resolve, reject) => {
    window.axe.run(window.document, {}, (err, res) => (err ? reject(err) : resolve(res)));
  });

  return { html, results, window };
}

module.exports = { renderViewWithAxe };
