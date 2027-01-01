// Runs before the page is drawn: puts the narrow menu back at once if that is
// how you left it, so it does not jump.

(function () {
  'use strict';
  // Was an inline <script> in views/partials/app-sidebar.ejs - the site's
  // CSP is script-src 'self' with no 'unsafe-inline'/nonce/hash, so it was
  // silently blocked by every browser and the "remember my collapsed
  // sidebar" preference never actually applied. Moved to its own
  // same-origin file (satisfies 'self', no CSP change needed) and left
  // referenced from the exact same spot in the markup - a plain <script
  // src="..."> with no async/defer still blocks parsing and runs
  // synchronously right there, so this still lands before first paint and
  // avoids a flash of the wrong sidebar width, same as the inline version
  // was meant to.
  try {
    if (localStorage.getItem('cs-sidebar-collapsed') === 'true') {
      document.getElementById('appSidebar').classList.add('is-collapsed');
      document.querySelector('.app-shell').classList.add('is-sidebar-collapsed');
    }
  } catch (e) {}
})();
