// 23 Dec 2026: words for the page's scripts in the page's language. The page
// puts them in <script type="application/json" id="pageWords"> (server/lib/i18n.js
// scriptWords). Each script keeps its English as the fallback, so a missing
// line shows English, never a key.
(function () {
  'use strict';

  let words = {};
  try {
    const holder = document.getElementById('pageWords');
    if (holder) words = JSON.parse(holder.textContent) || {};
  } catch (e) {
    words = {};
  }

  window.CSWords = function (key, english, vars) {
    let text = typeof words[key] === 'string' && words[key] ? words[key] : english;
    if (vars) {
      text = text.replace(/\{(\w+)\}/g, function (all, name) {
        return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : all;
      });
    }
    return text;
  };
})();
