// Already signed in: straight on to the page they came for.

(function () {
  'use strict';

  // The panel starts hidden (see .is-checking in login.css) to avoid a
  // flash of the login form for an already-signed-in user while the
  // isAuthenticated() check below is in flight. Every exit path from this
  // IIFE - success, early return, or thrown error - must reveal it, or a
  // user stuck on a broken CSAuth would see nothing at all.
  const panel = document.querySelector('.auth-panel');
  function revealPanel() {
    if (panel) panel.classList.remove('is-checking');
  }

  try {
    if (window.CSReveal) {
      window.CSReveal.init();
    }

    const steamButton = document.querySelector('.steam-login');
    if (!steamButton || !window.CSAuth) {
      console.warn('Steam button or CSAuth not available');
      revealPanel();
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const rawRedirect = params.get('redirect');

    const redirectTarget =
      rawRedirect && window.CSAuth.isSafeRedirect && window.CSAuth.isSafeRedirect(rawRedirect)
        ? rawRedirect
        : null;

    if (params.get('error') === 'steam_auth_failed') {
      const errorEl = document.querySelector('.auth-error');
      if (errorEl) {
        errorEl.textContent = 'Steam sign-in failed or was cancelled. Please try again.';
        errorEl.hidden = false;
      }
    }

    window.CSAuth.isAuthenticated().then(function (alreadyIn) {
      if (!alreadyIn) {
        revealPanel();
        return;
      }
      try {
        if (redirectTarget) {
          window.location.replace(redirectTarget);
        } else if (window.CSAuth.goToApp) {
          window.CSAuth.goToApp();
        }
      } catch (e) {
        console.error('Redirect error:', e);
        revealPanel();
      }
    }).catch(function (e) {
      console.error('Auth check failed:', e);
      revealPanel();
    });

    steamButton.addEventListener('click', function (event) {
      event.preventDefault();

      try {
        window.CSAuth.login(redirectTarget);
      } catch (e) {
        console.error('Login error:', e);
      }
    });
  } catch (e) {
    console.error('Error initializing login page:', e);
    revealPanel();
  }
})();
