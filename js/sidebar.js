// The menu on the left of the signed-in pages: makes it narrow or wide,
// remembers which, and moves the highlight as you point at it.

(function () {
  'use strict';
  const W = window.CSWords || function (key, english, vars) { return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english; };

  let STORAGE_KEY = 'cs-sidebar-collapsed';

  document.addEventListener('DOMContentLoaded', function () {
    try {
      let sidebar = document.getElementById('appSidebar');
      let shell = document.querySelector('.app-shell');
      let toggleBtn = sidebar && sidebar.querySelector('.sidebar-collapse-btn');
      if (!sidebar || !shell || !toggleBtn) return;

      function applyCollapsed(collapsed) {
        sidebar.classList.toggle('is-collapsed', collapsed);

        shell.classList.toggle('is-sidebar-collapsed', collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
        toggleBtn.setAttribute('aria-label', collapsed ? W('common.js.sidebar.expandSidebar', 'Expand sidebar') : W('common.js.sidebar.collapseSidebar', 'Collapse sidebar'));
        toggleBtn.setAttribute('data-tooltip', collapsed ? W('common.js.sidebar.expand', 'Expand') : W('common.js.sidebar.collapse', 'Collapse'));
      }

      toggleBtn.addEventListener('click', function () {
        let collapsed = !sidebar.classList.contains('is-collapsed');
        applyCollapsed(collapsed);
        try {
          localStorage.setItem(STORAGE_KEY, String(collapsed));
        } catch (e) {

        }
      });

      let nav = sidebar.querySelector('.sidebar-nav');
      let indicator = sidebar.querySelector('.sidebar-hover-indicator');
      if (nav && indicator) {
        let items = Array.from(nav.querySelectorAll('.nav-item'));
        function moveIndicatorTo(item) {
          // offsetTop / offsetLeft are measured from the top of the menu's
          // own scrolling content, which is where the highlight lives. The
          // old sum (item's place on screen minus the menu's place on screen)
          // left out how far the menu had been scrolled, so once the menu was
          // scrolled the highlight sat that far above the row (5 Oct 2026).
          indicator.style.width = item.offsetWidth + 'px';
          indicator.style.height = item.offsetHeight + 'px';
          indicator.style.transform =
            'translate(' + item.offsetLeft + 'px, ' + item.offsetTop + 'px)';
          nav.classList.add('is-hovering');
        }
        function hideIndicator() {
          nav.classList.remove('is-hovering');
        }
        items.forEach(function (item) {
          item.addEventListener('mouseenter', function () { moveIndicatorTo(item); });
          item.addEventListener('focus', function () { moveIndicatorTo(item); });
        });
        nav.addEventListener('mouseleave', hideIndicator);
        sidebar.addEventListener('focusout', function (e) {
          if (!nav.contains(e.relatedTarget)) hideIndicator();
        });
      }

      let tooltipEl = document.createElement('div');
      tooltipEl.className = 'tooltip sidebar-tooltip';
      tooltipEl.setAttribute('role', 'status');
      document.body.appendChild(tooltipEl);

      function showTooltip(target) {
        if (!sidebar.classList.contains('is-collapsed')) return;
        let label = target.getAttribute('data-tooltip');
        if (!label) return;
        tooltipEl.textContent = label;
        let rect = target.getBoundingClientRect();
        tooltipEl.style.left = rect.right + 12 + 'px';
        tooltipEl.style.top = rect.top + rect.height / 2 + 'px';
        tooltipEl.classList.add('is-visible');
      }
      function hideTooltip() {
        tooltipEl.classList.remove('is-visible');
      }
      sidebar.querySelectorAll('[data-tooltip]').forEach(function (el) {
        el.addEventListener('mouseenter', function () { showTooltip(el); });
        el.addEventListener('mouseleave', hideTooltip);
        el.addEventListener('focus', function () { showTooltip(el); });
        el.addEventListener('blur', hideTooltip);
      });
    } catch (e) {
      console.error('Error initializing sidebar:', e);
    }

    // Mobile "More" sheet - the 5-slot bottom nav (visible below 640px, see
    // app.css) has no room for Profile/Friends/Inventory/Skins
    // Database/Project, so this button reveals them in a small popover
    // instead of those pages having no mobile nav path at all.
    try {
      let moreBtn = document.getElementById('bottomNavMoreBtn');
      let moreSheet = document.getElementById('bottomNavMoreSheet');
      let moreBackdrop = document.getElementById('bottomNavMoreBackdrop');
      if (moreBtn && moreSheet && moreBackdrop) {
        function closeMoreSheet() {
          moreSheet.hidden = true;
          moreBackdrop.hidden = true;
          moreBtn.setAttribute('aria-expanded', 'false');
        }
        function openMoreSheet() {
          moreSheet.hidden = false;
          moreBackdrop.hidden = false;
          moreBtn.setAttribute('aria-expanded', 'true');
          let firstItem = moreSheet.querySelector('.bottom-nav-more-item');
          if (firstItem) firstItem.focus();
        }
        moreBtn.addEventListener('click', function () {
          if (moreSheet.hidden) {
            openMoreSheet();
          } else {
            closeMoreSheet();
          }
        });
        moreBackdrop.addEventListener('click', closeMoreSheet);
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && !moreSheet.hidden) {
            closeMoreSheet();
            moreBtn.focus();
          }
        });
      }
    } catch (e) {
      console.error('Error initializing mobile more-sheet:', e);
    }
  });
})();
