// The public pages: the menu on a phone, and swapping the sign-in button for
// your account once you are signed in.

(function () {
  'use strict';

  try {
    const menuToggle = document.querySelector('.menu-toggle');
    const nav = document.querySelector('.main-nav');
    const navScrim = document.querySelector('[data-nav-scrim]');

    const setNavOpen = (open) => {
      menuToggle.setAttribute('aria-expanded', String(open));
      menuToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
      nav.classList.toggle('is-open', open);
      if (navScrim) {
        navScrim.hidden = !open;

        if (open) navScrim.offsetHeight;
        navScrim.classList.toggle('is-open', open);
      }

      document.body.style.overflow = open ? 'hidden' : '';
    };

    if (menuToggle && nav) {
      menuToggle.addEventListener('click', () => {
        setNavOpen(menuToggle.getAttribute('aria-expanded') !== 'true');
      });

      if (navScrim) {
        navScrim.addEventListener('click', () => setNavOpen(false));
      }

      nav.querySelectorAll('a').forEach((link) => {
        link.addEventListener('click', () => {
          if (window.matchMedia('(max-width: 879px)').matches) {
            setNavOpen(false);
          }
        });
      });
    }

    if (window.CSAuth && window.CSAuth.getCurrentUser) {
      window.CSAuth.getCurrentUser()
        .then((user) => {
          const loginBtn = document.querySelector('.header-login');
          const accountBtn = document.querySelector('.header-account');
          if (!user) return;
          // 3 Nov 2026: buttons that say something different once signed
          // in, such as the home page's Sign In / Open Dashboard.
          document.querySelectorAll('[data-signed-in-label]').forEach((el) => {
            el.textContent = el.getAttribute('data-signed-in-label');
          });
          if (!accountBtn) return;
          if (loginBtn) loginBtn.hidden = true;
          accountBtn.hidden = false;
          if (window.CSUser) window.CSUser.applyToPage();
        })
        .catch((e) => console.error('Error checking login state:', e));
    }

    // 3 Nov 2026: "On this page" for phones and tablets. The side list is
    // hidden below 1024px, so a fold-out copy goes under the page title.
    const toc = document.querySelector('.legal-toc');
    const anchor = document.querySelector('.legal-content .legal-updated');
    if (toc && anchor && !document.querySelector('.legal-toc-mobile')) {
      const box = document.createElement('details');
      box.className = 'legal-toc-mobile';
      const summary = document.createElement('summary');
      summary.textContent = 'On this page';
      const list = document.createElement('nav');
      list.setAttribute('aria-label', 'On this page');
      toc.querySelectorAll('a[href^="#"]').forEach((link) => {
        const copy = document.createElement('a');
        copy.href = link.getAttribute('href');
        copy.textContent = link.textContent;
        copy.addEventListener('click', () => {
          box.open = false;
        });
        list.appendChild(copy);
      });
      box.appendChild(summary);
      box.appendChild(list);
      anchor.insertAdjacentElement('afterend', box);
    }

    if (window.CSReveal) {
      window.CSReveal.init();
    }
  } catch (e) {
    console.error('Error initializing marketing page:', e);
  }
})();
