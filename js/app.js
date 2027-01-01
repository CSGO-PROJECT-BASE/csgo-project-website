// Start of every signed-in page: must be signed in, unread chat count.

(function () {
  'use strict';

  try {
    if (!window.CSAuth) {
      console.warn('CSAuth not available');
      return;
    }

    window.CSAuth.requireAuth({ fallback: '../pages/login.html' }).then(function (ok) {
      if (!ok) return;

      try {
        if (window.CSUser) {
          window.CSUser.applyToPage();
        }
      } catch (e) {
        console.error('Error populating current user info:', e);
      }

      try {
        if (window.CSTabs) {
          window.CSTabs.init();
        }
      } catch (e) {
        console.error('Error initializing tabs:', e);
      }

      try {
        if (window.CSReveal) {
          window.CSReveal.init();
        }
      } catch (e) {
        console.error('Error initializing scroll reveal:', e);
      }

      const logoutButtons = document.querySelectorAll("[data-action='logout']");
      logoutButtons.forEach(function (button) {
        button.addEventListener('click', function (event) {
          event.preventDefault();
          try {
            window.CSAuth.logout().then(function () {
              window.location.replace('../pages/login.html');
            });
          } catch (e) {
            console.error('Logout error:', e);
            window.location.replace('../pages/login.html');
          }
        });
      });

      // Real unread-message count on the Chat nav item, everywhere the
      // sidebar/bottom-nav appears - not just on the Chat page itself.
      // /api/chat/conversations already computes per-conversation unread
      // counts (js/chat.js's own thread-list badges use the same field);
      // this just sums them once per page load.
      //
      // Skipped on the Chat page itself (#chatThreadList present): js/chat.js's
      // own loadConversations() already fetches this exact endpoint AND calls
      // CSUtil.setChatBadge with the same total moments later - firing this
      // duplicate request there was pure waste (two near-simultaneous GETs
      // for identical data, on the one page that's about to compute and set
      // the badge itself anyway).
      if (!document.getElementById('chatThreadList')) {
        (async function () {
          try {
            const res = await fetch('/api/chat/conversations', { credentials: 'same-origin' });
            if (!res.ok) return;
            const { conversations } = await res.json();
            const total = (conversations || []).reduce(function (sum, c) { return sum + (c.unread || 0); }, 0);
            if (window.CSUtil) window.CSUtil.setChatBadge(total);
          } catch (e) {
            console.error('Error loading unread chat count:', e);
          }
        })();
      }

      const sidebarLinks = document.querySelectorAll('.sidebar-nav .nav-item[href]:not([href="#"])');
      sidebarLinks.forEach(function (link) {
        link.addEventListener('click', function (event) {
          try {
            const href = link.getAttribute('href');
            if (!href) return;

            const targetUrl = new URL(href, window.location.href).href;
            if (targetUrl === window.location.href) {
              event.preventDefault();
            }
          } catch (e) {
            console.error('Navigation error:', e);
          }
        });
      });
    });
  } catch (e) {
    console.error('Error initializing app:', e);
  }
})();
