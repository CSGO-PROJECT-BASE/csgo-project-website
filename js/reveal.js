// Lets parts of the public pages fade in as you scroll to them.

(function () {
  'use strict';

  // Finds everything that fades in and watches when it comes on the screen.
  function init(root) {
    try {
      const scope = root || document;
      const targets = scope.querySelectorAll('.reveal:not(.is-visible)');
      if (!targets.length) return;

      if (!('IntersectionObserver' in window)) {
        targets.forEach(function (el) {
          el.classList.add('is-visible');
        });
        return;
      }

      // Elements above the fold all become "intersecting" within the same
      // frame on page load, so without a stagger every .reveal on the page
      // animates at the exact same instant - a jarring single clump of
      // motion instead of a smooth cascade. Give each one a default delay
      // based on its order on the page (a handful of pages already tune
      // this per-section via nth-child CSS rules with higher specificity -
      // those keep winning over this generic fallback).
      targets.forEach(function (el, i) {
        // Checking el.style (inline only) missed every page's own nth-child
        // CSS rules that set --reveal-delay with a tuned value - those are
        // never on the inline style, so this always "won" over them anyway
        // (inline beats any class selector), silently overriding hand-tuned
        // stagger order with the generic document-order fallback. Reading
        // the resolved value via getComputedStyle sees CSS-set values too.
        if (!getComputedStyle(el).getPropertyValue('--reveal-delay').trim()) {
          el.style.setProperty('--reveal-delay', Math.min(i * 60, 360) + 'ms');
        }
      });

      // Shown once its first 40 pixels are on screen. It used to wait for 15% of
      // the element, which a 200 row leaderboard can never have on screen, so
      // the table stayed blank whenever its rows arrived first (20 Dec 2026).
      const observer = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-visible');
              observer.unobserve(entry.target);
            }
          });
        },
        { threshold: 0, rootMargin: '0px 0px -40px 0px' }
      );

      targets.forEach(function (el) {
        observer.observe(el);
      });
    } catch (e) {
      console.error('Error initializing scroll reveal:', e);
    }
  }

  window.CSReveal = { init: init };
})();
