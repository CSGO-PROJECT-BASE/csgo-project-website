// Shared helpers: safe text, small messages, pictures, numbers, currencies,
// drop-down lists, keyboard focus.

window.CSUtil = (function () {
  'use strict';

  // Escapes all five HTML-significant characters, so this is safe to use
  // both for text content and for values interpolated into a quoted HTML
  // attribute (e.g. src="${escapeHtml(url)}") - a DOM textContent/innerHTML
  // round-trip (the previous implementation) only escapes &, < and >, which
  // leaves attribute values open to a quote-breakout if the source string
  // ever contains a literal " or '.
  function escapeHtml(value) {
    const str = value == null ? '' : String(value);
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Generic fallback toast for pages that don't already have their own
  // (e.g. friends.js has a dedicated #friendToast element/handler; this is
  // for pages - chat, csdb - that were failing silently with nothing but a
  // console.error when a fetch failed. Creates its element lazily so no
  // markup changes are needed on any page that calls this.
  const TOAST_ICONS = {
    success: '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>',
    error: '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4" /><path d="M12 16h.01" /></svg>'
  };

  let toastEl = null;
  let toastTimer = null;
  function showToast(message, type) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    const kind = type === 'error' ? 'error' : 'success';
    toastEl.innerHTML = '<span class="toast-icon-wrap">' + TOAST_ICONS[kind] + '</span><span>' + escapeHtml(message) + '</span>';
    toastEl.classList.remove('toast--success', 'toast--error');
    toastEl.classList.add('is-visible', 'toast--' + kind);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 4000);
  }

  // Updates the unread-count badge on the Chat nav item (sidebar + mobile
  // bottom nav) wherever it appears. Shared so both the one-shot page-load
  // check (app.js, every page) and the chat page's own live polling
  // (chat.js, while it's open) paint the same two elements the same way,
  // instead of each re-implementing it.
  function setChatBadge(count) {
    const sidebarBadge = document.getElementById('sidebarChatBadge');
    if (sidebarBadge) {
      sidebarBadge.textContent = count > 99 ? '99+' : String(count);
      sidebarBadge.hidden = count === 0;
    }
    const bottomNavBadge = document.getElementById('bottomNavChatBadge');
    if (bottomNavBadge) bottomNavBadge.hidden = count === 0;
  }

  // The "no picture" stand-in, used everywhere a player's picture is missing
  // or will not load. Dark and quiet, so it sits in the page instead of
  // shining out of it (23 Dec 2026, it used to be a pale grey head).
  const DEFAULT_AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 184 184'%3E%3Crect width='184' height='184' fill='%231a212c'/%3E%3Ccircle cx='92' cy='74' r='30' fill='%2347546a'/%3E%3Cpath d='M32 184c0-42 27-64 60-64s60 22 60 64z' fill='%2347546a'/%3E%3C/svg%3E";

  // Builds an <img> tag as an HTML string (so it can be spliced into a
  // larger innerHTML template, matching how the rest of this codebase
  // renders lists) with the url/alt properly attribute-escaped, and no
  // inline event-handler attributes - swapping a broken picture for the
  // stand-in is wired once, below, via a single document-level capturing
  // listener instead, which is what lets the CSP in server/index.js omit
  // scriptSrcAttr's 'unsafe-inline'.
  //
  // The picture must NOT start out hidden: a browser never fetches a picture
  // that is both hidden and loading="lazy", so those stayed empty boxes for
  // ever (the Friends page, the leaderboard, 23 Dec 2026).
  function avatarImgMarkup(url, alt, extraAttrs) {
    const safeUrl = escapeHtml(url || DEFAULT_AVATAR);
    const safeAlt = escapeHtml(alt || '');
    return '<img src="' + safeUrl + '" alt="' + safeAlt + '" data-avatar-fallback' +
      (extraAttrs ? ' ' + extraAttrs : '') + '>';
  }

  // Puts a picture in an <img> that is already on the page, with the same
  // stand-in when there is none or it will not load.
  function setAvatar(img, url, alt) {
    if (!img) return;
    img.setAttribute('data-avatar-fallback', '');
    if (typeof alt === 'string') img.alt = alt;
    img.src = url || DEFAULT_AVATAR;
    img.hidden = false;
  }

  // error on <img> doesn't bubble, but it does propagate in the capture
  // phase, so one listener on document (added once, here) covers every
  // picture made by the two functions above.
  document.addEventListener('error', function (e) {
    const img = e.target;
    if (img && img.hasAttribute && img.hasAttribute('data-avatar-fallback')) {
      img.removeAttribute('data-avatar-fallback'); // once only, never in a loop
      img.src = DEFAULT_AVATAR;
    }
  }, true);

  // Tier group a rank belongs to, matching the rank chart's colored dots:
  // E (grey) < D (orange) < C (dark) < B (gold) < A (blue) < Star. Was
  // private to js/profile.js (the only page with a rank badge at the
  // time); now shared so js/leaderboard.js and js/matchHistory.js can
  // color-code the same tiers instead of showing raw ELO with no tier
  // context, per profile.js's own original comment on RANK_GROUPS.
  const RANK_GROUPS = ['e', 'd', 'c', 'b', 'a', 'star'];
  function rankGroupFor(tier) {
    if (!tier) return null;
    return tier === 'Star' ? 'star' : tier.charAt(0).toLowerCase();
  }
  function setRankGroupClass(elem, prefix, group) {
    if (!elem) return;
    RANK_GROUPS.forEach(function (g) { elem.classList.remove(prefix + '--' + g); });
    if (group) elem.classList.add(prefix + '--' + group);
  }

  // Shared with js/csdb.js and js/inventory.js, which both display item
  // rarity as a color and prices in a user-chosen currency. Kept here as the
  // single source of truth for the data; each page still owns its own
  // currentCurrency state/dropdown wiring, since that's tied to per-page UI.
  // Values match --rarity-* in the app's ui/src/styles/tokens.css exactly -
  // same concept (item rarity) on both sides, so the colors should be too.
  const RARITY_COLORS = {
    consumer: '#b0c3d9',
    industrial: '#5e98d9',
    'mil-spec': '#4b69ff',
    restricted: '#8847ff',
    classified: '#d32ce6',
    covert: '#eb4b4b',
    contraband: '#e4ae39',
    gold: '#ffd700'
  };
  // The launcher's own words for each (itm.rarity.* in its English texts).
  // "gold" is knives and gloves; "contraband" is only the M4A4 | Howl.
  const RARITY_NAMES = {
    consumer: 'Consumer Grade',
    industrial: 'Industrial Grade',
    'mil-spec': 'Mil-Spec Grade',
    restricted: 'Restricted',
    classified: 'Classified',
    covert: 'Covert',
    contraband: 'Contraband',
    gold: 'Rare Special Item'
  };
  // 23 Dec 2026: in the page's language, the launcher's own word (itm.rarity.*).
  function rarityName(rarity) {
    const english = RARITY_NAMES[rarity];
    if (!english) return '';
    return window.CSWords ? window.CSWords('common.js.rarity.' + rarity.replace('-', ''), english) : english;
  }
  function rarityColor(rarity) {
    return RARITY_COLORS[rarity] || RARITY_COLORS.restricted;
  }

  // Hand-set point-in-time rates - the last-resort fallback now, not the
  // primary source. loadLiveRates() below overwrites just the `rate` field
  // of whichever codes the live API returns (symbol/decimals never change,
  // so they stay exactly as set here regardless of live-fetch success).
  const CURRENCIES = {
    USD: { symbol: '$', rate: 1, decimals: 2 },
    // The launcher's own fixed rates (supported_currencies in the launcher's
    // inventory_pricing.cpp), so a converted price matches the launcher even
    // before /api/fx-rates answers (11 Nov 2026).
    EUR: { symbol: '€', rate: 0.93, decimals: 2 },
    GBP: { symbol: '£', rate: 0.80, decimals: 2 },
    CAD: { symbol: 'CA$', rate: 1.36, decimals: 2 },
    AUD: { symbol: 'AU$', rate: 1.50, decimals: 2 },
    JPY: { symbol: '¥', rate: 143, decimals: 0 },
    CNY: { symbol: '¥', rate: 7.25, decimals: 2 },
    BRL: { symbol: 'R$', rate: 5.4, decimals: 2 },
    RUB: { symbol: '₽', rate: 92.3, decimals: 2 }
  };

  // Freshness of CURRENCIES' rates, for the small indicator csdb.js/
  // inventory.js render next to the currency picker - starts out flagged
  // stale/static, same state a fetch failure would leave it in, so a page
  // that never calls loadLiveRates() (or calls it and the request fails)
  // renders the same honest "approximate" state either way rather than
  // silently claiming freshness it doesn't have.
  const fxMeta = { fetchedAt: null, stale: true, source: 'static' };

  let fxLoadPromise = null;
  // Fetches /api/fx-rates (server/lib/fxRates.js) and merges live rates
  // into CURRENCIES in place - callers that already hold a reference to
  // CURRENCIES (both csdb.js and inventory.js do, from page load) see the
  // update for free, no re-render plumbing needed beyond what already
  // reacts to currentCurrency changing. Safe to call from multiple pages/
  // multiple times - in-flight calls share one request.
  function loadLiveRates() {
    if (fxLoadPromise) return fxLoadPromise;
    fxLoadPromise = fetch('/api/fx-rates', { headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : Promise.reject(new Error('status ' + res.status)); })
      .then(function (body) {
        Object.keys(body.rates || {}).forEach(function (code) {
          if (CURRENCIES[code] && typeof body.rates[code] === 'number') {
            CURRENCIES[code].rate = body.rates[code];
          }
        });
        fxMeta.fetchedAt = body.fetchedAt || null;
        fxMeta.stale = Boolean(body.stale) || !body.fetchedAt;
        fxMeta.source = body.source || 'static';
        return fxMeta;
      })
      .catch(function (e) {
        console.warn('Failed to load live FX rates, using built-in approximate rates:', e.message);
        return fxMeta;
      });
    return fxLoadPromise;
  }

  // One shared sentence + freshness flag for the small currency-rates
  // indicator, so csdb.js and inventory.js render identical wording rather
  // than each inventing its own.
  function describeFxMeta(meta) {
    if (meta && meta.source === 'launcher') {
      return { text: 'The same exchange rates as the launcher (BRL and RUB, which the launcher does not offer, use live rates) - USD is always exact.', isStale: false };
    }
    if (!meta || !meta.fetchedAt) {
      return { text: 'Approximate rates (live rates unavailable) - USD is always exact.', isStale: true };
    }
    const ageMs = Date.now() - meta.fetchedAt;
    const ageHours = Math.max(0, Math.round(ageMs / 3600000));
    const age = ageHours < 1 ? 'less than an hour ago' : ageHours === 1 ? '1 hour ago' : ageHours + ' hours ago';
    if (meta.stale) {
      return { text: 'Showing the last known rates, updated ' + age + ' - live rates are temporarily unavailable.', isStale: true };
    }
    return { text: 'Live rates, updated ' + age + ' - USD is always exact.', isStale: false };
  }

  // Replaces a native <select> with a styled listbox (.cs-select), because
  // the browser's own dropdown popup can't be themed at all - no per-option
  // colour (the rarity swatches), no dark surface, no check mark. The real
  // <select> stays in the DOM, visually hidden, and remains the single
  // source of truth: this only mirrors it and dispatches a normal 'change'
  // on it, so every existing `select.value` read / 'change' listener keeps
  // working untouched. Options added later (filter lists fetched from the
  // API) are picked up by the MutationObserver at the bottom.
  //
  // Written for the Skins Database (js/csdb.js) and now shared with the
  // CSGO Exchange (js/exchange.js) so the two pages' filter dropdowns look
  // and behave identically. Styling lives in css/components.css.
  //
  // options.colorClass(value) -> extra class for that option's <li>, or a
  // falsy value for none (used for the rarity colours).
  //
  // Callers that change select.value programmatically without dispatching
  // 'change' (a "reset all filters" button, say) should dispatch
  // 'cs-select-sync' on the select to re-sync the visible trigger.
  function enhanceSelect(select, options) {
    if (!select || select.dataset.enhanced) return;
    options = options || {};
    select.dataset.enhanced = 'true';
    select.classList.add('cs-select--visually-hidden');
    select.setAttribute('tabindex', '-1');
    select.setAttribute('aria-hidden', 'true');

    const wrap = document.createElement('div');
    wrap.className = 'cs-select';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'cs-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const label = select.getAttribute('aria-label');
    if (label) trigger.setAttribute('aria-label', label);

    const valueSpan = document.createElement('span');
    valueSpan.className = 'cs-select-value';
    const chevron = document.createElement('span');
    chevron.className = 'cs-select-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▾';
    trigger.append(valueSpan, chevron);

    const list = document.createElement('ul');
    list.className = 'cs-select-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;

    function buildOptions() {
      list.innerHTML = '';
      Array.from(select.options).forEach((opt) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.tabIndex = -1;
        li.dataset.value = opt.value;
        li.className = 'cs-select-option';
        const cls = options.colorClass && options.colorClass(opt.value);
        if (cls) li.classList.add(cls);
        const text = document.createElement('span');
        text.textContent = opt.textContent;
        const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        check.setAttribute('viewBox', '0 0 24 24');
        check.setAttribute('aria-hidden', 'true');
        check.classList.add('cs-select-check');
        check.innerHTML = '<path d="M5 13l4 4L19 7"/>';
        li.append(text, check);
        list.appendChild(li);
      });
    }

    function syncFromSelect() {
      const opt = select.options[select.selectedIndex];
      valueSpan.textContent = opt ? opt.textContent : '';
      list.querySelectorAll('.cs-select-option').forEach((li) => {
        const selected = li.dataset.value === select.value;
        li.setAttribute('aria-selected', selected ? 'true' : 'false');
        li.classList.toggle('is-selected', selected);
      });
    }

    function optionEls() {
      return Array.from(list.querySelectorAll('.cs-select-option'));
    }
    function focusOption(li, focusOpts) {
      if (!li) return;
      optionEls().forEach((o) => { o.tabIndex = o === li ? 0 : -1; });
      li.focus(focusOpts);
    }
    function selectOption(li) {
      if (!li) return;
      select.value = li.dataset.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      syncFromSelect();
    }

    function closeList() {
      list.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick);
    }
    function openList() {
      list.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('click', onDocClick);
      const opts = optionEls();
      // The focused option is already on-screen the instant the list opens
      // (it's right below a trigger the user just clicked/tapped) - but
      // focus() still walks every scrollable ancestor and "scrolls it into
      // view" by default, including ones the option only overflows into
      // because it's position:absolute (not because it's actually
      // off-screen there). On a long page that ancestor scroll can be huge,
      // reading as the whole page suddenly jumping and the list detaching
      // from its trigger mid-scroll. preventScroll skips that walk; the
      // option is already visible, so nothing is lost.
      focusOption(opts.find((o) => o.classList.contains('is-selected')) || opts[0], { preventScroll: true });
    }
    function onDocClick(e) {
      if (!wrap.contains(e.target)) closeList();
    }

    trigger.addEventListener('click', () => {
      if (list.hidden) openList(); else closeList();
    });
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeList(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (list.hidden) openList();
      }
    });

    list.addEventListener('keydown', (e) => {
      const opts = optionEls();
      const current = opts.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusOption(opts[Math.min(current + 1, opts.length - 1)]);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusOption(opts[Math.max(current - 1, 0)]);
      } else if (e.key === 'Home') {
        e.preventDefault();
        focusOption(opts[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        focusOption(opts[opts.length - 1]);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectOption(opts[current] || opts[0]);
        closeList();
        trigger.focus();
      } else if (e.key === 'Escape') {
        closeList();
        trigger.focus();
      } else if (e.key === 'Tab') {
        closeList();
      }
    });
    list.addEventListener('click', (e) => {
      const li = e.target.closest('.cs-select-option');
      if (!li) return;
      selectOption(li);
      closeList();
      trigger.focus();
    });

    buildOptions();
    wrap.append(trigger, list);
    select.insertAdjacentElement('afterend', wrap);
    syncFromSelect();

    select.addEventListener('change', syncFromSelect);
    select.addEventListener('cs-select-sync', syncFromSelect);

    new MutationObserver(() => { buildOptions(); syncFromSelect(); })
      .observe(select, { childList: true });
  }

  // Keeps Tab/Shift+Tab cycling within panelEl while isOpen() returns true,
  // instead of letting keyboard focus escape into the page behind an open
  // modal. Bind once per modal (not per open) - it's a no-op whenever
  // isOpen() is false. Matches the pattern originally written by hand in
  // js/csdb.js's detail modal; callers still own their own Escape-to-close
  // handling and initial-focus/focus-restoration on open/close.
  function trapFocus(panelEl, isOpen) {
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab' || !isOpen() || !panelEl) return;
      const focusable = Array.from(
        panelEl.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ).filter(function (node) { return !node.disabled && node.offsetParent !== null; });
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  return {
    escapeHtml: escapeHtml,
    showToast: showToast,
    setChatBadge: setChatBadge,
    DEFAULT_AVATAR: DEFAULT_AVATAR,
    avatarImgMarkup: avatarImgMarkup,
    setAvatar: setAvatar,
    RARITY_COLORS: RARITY_COLORS,
    rarityColor: rarityColor,
    rarityName: rarityName,
    CURRENCIES: CURRENCIES,
    fxMeta: fxMeta,
    loadLiveRates: loadLiveRates,
    describeFxMeta: describeFxMeta,
    trapFocus: trapFocus,
    enhanceSelect: enhanceSelect,
    RANK_GROUPS: RANK_GROUPS,
    rankGroupFor: rankGroupFor,
    setRankGroupClass: setRankGroupClass
  };
})();
