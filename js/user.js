// Puts the signed-in player's name, picture and masked Steam ID on the page.

(function () {
  'use strict';

  // Puts your name, picture and shortened Steam id on the page.
  function applyToPage() {
    try {
      if (!window.CSAuth || !window.CSAuth.getCurrentUser) {
        return Promise.resolve();
      }

      return window.CSAuth.getCurrentUser().then(function (user) {
        if (!user) {
          return;
        }

        try {
          if (user.personaName) {
            document.querySelectorAll('[data-current-user="name"]').forEach(function (el) {
              el.textContent = user.personaName;
            });
          }

          // Masked SteamID64 for identity-card subtitles (e.g. dashboard/profile
          // hero) - matches the "first 7 digits + asterisks" convention used
          // everywhere else a SteamID is shown for flavor rather than as a
          // copyable value.
          if (user.steamId) {
            document.querySelectorAll('[data-current-user="steamid-masked"]').forEach(function (el) {
              el.textContent = 'SteamID: ' + user.steamId.slice(0, 7) + '*'.repeat(user.steamId.length - 7);
            });
          }

          document.querySelectorAll('img[data-current-user="avatar"]').forEach(function (img) {
            const alt = user.personaName ? user.personaName + "'s avatar" : 'Your avatar';
            if (window.CSUtil && window.CSUtil.setAvatar) {
              window.CSUtil.setAvatar(img, user.avatarUrl, alt);
            } else if (user.avatarUrl) {
              // A few pages do not load util.js.
              img.addEventListener('error', function () { img.hidden = true; }, { once: true });
              img.alt = alt;
              img.src = user.avatarUrl;
              img.hidden = false;
            }
          });
        } catch (e) {
          console.error('Error applying current user info to page:', e);
        }
      });
    } catch (e) {
      console.error('Error initializing current user info:', e);
      return Promise.resolve();
    }
  }

  window.CSUser = { applyToPage: applyToPage };
})();
