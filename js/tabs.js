// Makes a row of tabs work with the mouse and the keyboard.

(function () {
  'use strict';

  // Sets up one row of tabs.
  function initTablist(tablist) {
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    if (!tabs.length) return;

    function panelFor(tab) {
      const id = tab.getAttribute('aria-controls');
      return id ? document.getElementById(id) : null;
    }

    function select(tab, opts) {
      const options = opts || {};
      tabs.forEach(function (t) {
        const isSelected = t === tab;
        t.setAttribute('aria-selected', String(isSelected));
        t.tabIndex = isSelected ? 0 : -1;
        const panel = panelFor(t);
        if (panel) {
          panel.hidden = !isSelected;

          if (isSelected && window.CSReveal) {
            window.CSReveal.init(panel);
          }
        }
      });
      if (options.focus) tab.focus();
    }

    tabs.forEach(function (tab, index) {
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;

      tab.addEventListener('click', function () {
        select(tab);
      });

      tab.addEventListener('keydown', function (event) {
        let targetIndex = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          targetIndex = (index + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          targetIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          targetIndex = 0;
        } else if (event.key === 'End') {
          targetIndex = tabs.length - 1;
        }
        if (targetIndex !== null) {
          event.preventDefault();
          select(tabs[targetIndex], { focus: true });
        }
      });
    });

    const initiallySelected = tabs.find(function (t) {
      return t.getAttribute('aria-selected') === 'true';
    });
    select(initiallySelected || tabs[0]);
  }

  function init(root) {
    try {
      const scope = root || document;
      scope.querySelectorAll('[role="tablist"]').forEach(initTablist);
    } catch (e) {
      console.error('Error initializing tabs:', e);
    }
  }

  window.CSTabs = { init: init };
})();
