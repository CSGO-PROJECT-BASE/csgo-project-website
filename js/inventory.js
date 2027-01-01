// The inventory page: searches and sorts the whole list in the browser.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) { return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english; };

  // 23 Dec 2026: wear names in the page's language (common keys); the English
  // name from the data is still what any matching uses.
  const WEAR_KEYS = { 'Factory New': 'fn', 'Minimal Wear': 'mw', 'Field-Tested': 'ft', 'Well-Worn': 'ww', 'Battle-Scarred': 'bs' };
  function wearName(name) {
    return WEAR_KEYS[name] ? W('common.js.wear.' + WEAR_KEYS[name], name) : name;
  }

  // Item type words shown on a tile with no wear (the English type from the
  // data is still what the category filter matches against).
  const TYPE_KEYS = { 'Skin': 'skin', 'Sticker': 'sticker', 'Agent': 'agent', 'Graffiti': 'graffiti', 'Case': 'case', 'Key': 'key', 'Music Kit': 'musicKit', 'Capsule': 'capsule', 'Collectible': 'collectible' };
  const TYPE_WORDS = {
    skin: function () { return W('inventory.js.type.skin', 'Skin'); },
    sticker: function () { return W('inventory.js.type.sticker', 'Sticker'); },
    agent: function () { return W('inventory.js.type.agent', 'Agent'); },
    graffiti: function () { return W('inventory.js.type.graffiti', 'Graffiti'); },
    case: function () { return W('inventory.js.type.case', 'Case'); },
    key: function () { return W('inventory.js.type.key', 'Key'); },
    musicKit: function () { return W('inventory.js.type.musicKit', 'Music Kit'); },
    capsule: function () { return W('inventory.js.type.capsule', 'Capsule'); },
    collectible: function () { return W('inventory.js.type.collectible', 'Collectible'); }
  };
  function typeName(type) {
    return TYPE_KEYS[type] ? TYPE_WORDS[TYPE_KEYS[type]]() : type;
  }

  const rarityColor = CSUtil.rarityColor;

  // Same custom-dropdown pattern the Skins page uses (js/csdb.js) - a native
  // <select>'s open popup is rendered by the OS/browser, not the page, so it
  // can't be reliably themed. This builds a fully CSS-controlled dropdown
  // and keeps the real <select> around (visually hidden) as the source of
  // truth other code reads/writes.
  function enhanceSelect(select) {
    if (!select || select.dataset.enhanced) return;
    select.dataset.enhanced = 'true';
    select.classList.add('db-select--visually-hidden');
    select.setAttribute('tabindex', '-1');
    select.setAttribute('aria-hidden', 'true');

    const wrap = document.createElement('div');
    wrap.className = 'db-custom-select';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'db-custom-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const label = select.getAttribute('aria-label');
    if (label) trigger.setAttribute('aria-label', label);

    const valueSpan = document.createElement('span');
    valueSpan.className = 'db-custom-select-value';
    const chevron = document.createElement('span');
    chevron.className = 'db-custom-select-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▾';
    trigger.append(valueSpan, chevron);

    const list = document.createElement('ul');
    list.className = 'db-custom-select-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;

    function buildOptions() {
      list.innerHTML = '';
      Array.from(select.options).forEach(function (opt) {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.tabIndex = -1;
        li.dataset.value = opt.value;
        li.className = 'db-custom-select-option';
        const text = document.createElement('span');
        text.textContent = opt.textContent;
        const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        check.setAttribute('viewBox', '0 0 24 24');
        check.setAttribute('aria-hidden', 'true');
        check.classList.add('db-custom-select-check');
        check.innerHTML = '<path d="M5 13l4 4L19 7"/>';
        li.append(text, check);
        list.appendChild(li);
      });
    }

    function syncFromSelect() {
      const opt = select.options[select.selectedIndex];
      valueSpan.textContent = opt ? opt.textContent : '';
      list.querySelectorAll('.db-custom-select-option').forEach(function (li) {
        const selected = li.dataset.value === select.value;
        li.setAttribute('aria-selected', selected ? 'true' : 'false');
        li.classList.toggle('is-selected', selected);
      });
    }

    function options_() {
      return Array.from(list.querySelectorAll('.db-custom-select-option'));
    }
    function focusOption(li) {
      if (!li) return;
      options_().forEach(function (o) { o.tabIndex = o === li ? 0 : -1; });
      li.focus();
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
      const opts = options_();
      focusOption(opts.find(function (o) { return o.classList.contains('is-selected'); }) || opts[0]);
    }
    function onDocClick(e) {
      if (!wrap.contains(e.target)) closeList();
    }

    trigger.addEventListener('click', function () {
      if (list.hidden) openList(); else closeList();
    });
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeList(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (list.hidden) openList();
      }
    });
    list.addEventListener('keydown', function (e) {
      const opts = options_();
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
    list.addEventListener('click', function (e) {
      const li = e.target.closest('.db-custom-select-option');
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
  }

  // Same currency table/localStorage key as the Skins page (js/csdb.js) -
  // picking a currency here also shows it there, and vice versa.
  const CURRENCIES = CSUtil.CURRENCIES;
  let currentCurrency = 'USD';
  try {
    const saved = localStorage.getItem('cs-currency');
    if (saved && CURRENCIES[saved]) currentCurrency = saved;
  } catch (e) {}

  function formatPrice(usdAmount) {
    if (usdAmount == null) return null;
    const c = CURRENCIES[currentCurrency] || CURRENCIES.USD;
    const converted = usdAmount * c.rate;
    return c.symbol + converted.toLocaleString(undefined, { minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals });
  }

  // Category filter classification. Guns are matched against an explicit
  // name list rather than "everything item_type=Skin that isn't a knife" -
  // the DB has some tournament medals/pins/trophies incorrectly stored as
  // item_type=Skin too, and an explicit list keeps those out of "Weapons"
  // without needing a DB fix for this filter to work correctly.
  const GUN_NAMES = new Set([
    'AK-47', 'AUG', 'AWP', 'CZ75-Auto', 'Desert Eagle', 'Dual Berettas', 'FAMAS',
    'Five-SeveN', 'G3SG1', 'Galil AR', 'Glock-18', 'M249', 'M4A1-S', 'M4A4',
    'MAC-10', 'MAG-7', 'MP5-SD', 'MP7', 'MP9', 'Negev', 'Nova', 'P2000', 'P250',
    'P90', 'PP-Bizon', 'R8 Revolver', 'SCAR-20', 'SG 553', 'SSG 08', 'Sawed-Off',
    'Tec-9', 'UMP-45', 'USP-S', 'Vector SMG', 'XM1014', 'Zeus x27'
  ]);
  // Renamed 2026-09-09 to match the app's 2026-09-02 "GC 3.1" schema migration
  // (csgo_project/src/inventory_repository.cpp), which renames four
  // knives' display_name in place: def 514 (weapon_knife_survival_bowie) is
  // "Bowie Knife" (was mislabeled "Survival Knife"), def 518 (weapon_knife_
  // canis) is really "Survival Knife" (was mislabeled "Canis Knife"), def 521
  // (weapon_knife_outdoor) is "Nomad Knife" (was mislabeled "Paracord
  // Knife"), and def 517 (weapon_knife_cord) is really "Paracord Knife" (was
  // mislabeled "Cord Knife") - see csgo_project/tools/generate_item_catalog.js's
  // WEAPON_NAMES for the authoritative internal-name -> display-name mapping.
  // Before this fix, an owned Bowie Knife or Nomad Knife (the two real names
  // this list was missing) matched neither the Weapon nor the Knife category
  // tab and fell through matchesCategory()'s implicit "true" default,
  // showing up under every filter tab at once instead of just Knives.
  // "Falcon Knife" was never a real item on this server (not in the app's own
  // WEAPON_NAMES table, and no owned item ever named it) - dropped as dead
  // weight, not a fifth mislabel.
  const KNIFE_NAMES = new Set([
    'Bayonet', 'Bowie Knife', 'Butterfly Knife', 'Classic Knife',
    'Falchion Knife', 'Flip Knife', 'Gut Knife', 'Huntsman Knife',
    'Karambit', 'M9 Bayonet', 'Navaja Knife', 'Nomad Knife', 'Paracord Knife',
    'Shadow Daggers', 'Skeleton Knife', 'Stiletto Knife', 'Survival Knife',
    'Talon Knife', 'Ursus Knife'
  ]);

  function matchesCategory(item, category) {
    if (category === 'all') return true;
    if (category === 'sticker') return item.itemType === 'Sticker';
    if (category === 'container') return item.itemType === 'Case';
    if (category === 'weapon') return item.itemType === 'Skin' && GUN_NAMES.has(item.weapon);
    if (category === 'knife') return item.itemType === 'Skin' && KNIFE_NAMES.has(item.weapon);
    return true;
  }

  let allItems = [];
  let ownerSteamId = null;

  function el(id) { return document.getElementById(id); }
  function setText(id, text) { const e = el(id); if (e) e.textContent = text; }

  async function api(path) {
    const res = await fetch(path, { credentials: 'same-origin' });
    const body = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      const err = new Error('GET ' + path + ' failed with status ' + res.status + (body.error ? ' (' + body.error + ')' : ''));
      err.status = res.status;
      throw err;
    }
    return body;
  }

  async function resolveTargetSteamId() {
    const fromUrl = new URLSearchParams(location.search).get('steamId');
    if (fromUrl && /^\d{17}$/.test(fromUrl)) return fromUrl;
    if (window.CSAuth && window.CSAuth.getCurrentUser) {
      const me = await window.CSAuth.getCurrentUser();
      if (me) return me.steamId;
    }
    return null;
  }

  async function loadOwnerIdentity(steamId, isSelf) {
    try {
      const data = await api(isSelf ? '/api/stats/me' : '/api/stats/player/' + steamId);
      setText('inventoryOwnerName', data.personaName || steamId);
      setText('inventoryLabel', isSelf ? W('inventory.js.yourInventory', 'Your Inventory') : W('inventory.js.inventory', 'Inventory'));
      CSUtil.setAvatar(document.querySelector('.inventory-owner-avatar img'), data.avatarUrl);
    } catch (e) {
      console.error('Error loading inventory owner identity:', e);
      setText('inventoryOwnerName', steamId);
    }
  }

  // The launcher's bands: a float of exactly 0.07 is Minimal Wear, not
  // Factory New (wear_name_for_float in the launcher's inventory_pricing.cpp).
  function wearAbbr(float) {
    if (float < 0.07) return 'FN';
    if (float < 0.15) return 'MW';
    if (float < 0.38) return 'FT';
    if (float < 0.45) return 'WW';
    return 'BS';
  }

  // Rendering every owned item into the DOM at once on first load - which
  // for "All" can mean hundreds of tiles - is exactly the kind of work a
  // first paint doesn't need to do. Only BATCH_SIZE tiles (a few rows on a
  // typical screen) render up front; scrolling the sentinel below the grid
  // into view appends the next batch, same idea as the search results page.
  const BATCH_SIZE = 30;
  let currentSorted = [];
  let renderedCount = 0;
  let loadMoreObserver = null;

  // StatTrak/Souvenir used to also float as a tag over the item image
  // (.inventory-tile-stattrak, removed below) - the colored inline prefix
  // on .inventory-tile-name is the only place they show now, same as
  // CS:GO's own "StatTrak™ AK-47 | Redline" naming (matches the Exchange
  // page's equivalent tile - see js/exchange.js's tileHtml). Mutually
  // exclusive in-game (a Souvenir is never StatTrak), same as every other
  // page's identical ternary.
  function qualityTagHtml(item) {
    if (item.statTrak) return '<span class="inventory-quality-tag inventory-quality-tag--stattrak">StatTrak™</span> ';
    if (item.souvenir) return '<span class="inventory-quality-tag inventory-quality-tag--souvenir">' + W('inventory.js.souvenir', 'Souvenir') + '</span> ';
    return '';
  }

  // "Rank #1/#2/#3" - server/lib/inventoryDb.js's getFloatRanks() already did
  // the real comparison (lowest float for this exact skin+phase, across
  // every copy anyone on the server owns); this just renders it. Third
  // design after two overlay attempts on the image itself (an icon pill,
  // then a corner ribbon at two sizes) that all either read as noise or
  // covered the artwork - moved off the image entirely into the metadata
  // line instead, next to wear, the same place StatTrak/Souvenir already
  // reads from. No shape at all; the tier color on the number is the whole
  // signal, same as .inventory-quality-tag's colored-text (not badge)
  // treatment right above it.
  function rankBadgeHtml(item) {
    if (!item.floatRank) return '';
    const tier = item.floatRank === 1 ? 'gold' : item.floatRank === 2 ? 'silver' : 'bronze';
    const title = W('inventory.js.rankTitle', 'Lowest float #{rank} of {total} on the server', { rank: item.floatRank, total: item.floatRankTotal });
    return '<span class="inventory-tile-rank inventory-tile-rank--' + tier + '" title="' + CSUtil.escapeHtml(title) + '">#' + item.floatRank + '</span>';
  }

  // Makes one tile.
  function tileHtml(item) {
    const price = formatPrice(item.price);
    const appliedStickers = (item.stickers || []).filter(function (s) { return s.name; });
    const hasFloat = typeof item.float === 'number';
    const wearLabel = item.wear ? wearName(item.wear) : (hasFloat ? wearAbbr(item.float) : typeName(item.itemType));
    // No .reveal class here on purpose - that class starts a tile at
    // opacity: 0 until it scrolls into view, which is redundant with (and
    // actively fights) the batch-loading itself: a 30-item batch spans
    // several rows, more than one screen, so everything past row 1 sat
    // there invisible-but-still-taking-up-grid-space - a confusing blank
    // gap below row 1 that looked like loading had stalled. Batch-loading
    // is already the "appears as you scroll" mechanism; the tiles
    // themselves should just show up the moment they're in the DOM.
    return `
      <button class="inventory-tile" type="button" data-item-id="${CSUtil.escapeHtml(item.itemId)}" data-rarity-color="${rarityColor(item.rarity)}">
        <span class="inventory-tile-image">
          ${item.image
            ? `<img src="${CSUtil.escapeHtml(item.image)}" alt="${CSUtil.escapeHtml(item.displayName)}" loading="lazy">`
            : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>'}
          ${appliedStickers.length ? `<span class="inventory-tile-stickers">${appliedStickers.map(function (s) {
            return s.image
              ? `<img src="${CSUtil.escapeHtml(s.image)}" alt="" title="${CSUtil.escapeHtml(s.name)}">`
              : `<span class="inventory-tile-stickers-fallback" title="${CSUtil.escapeHtml(s.name)}"></span>`;
          }).join('')}</span>` : ''}
        </span>
        <span class="inventory-tile-divider"></span>
        <span class="inventory-tile-info">
          ${item.skin ? `<span class="inventory-tile-weapon">${CSUtil.escapeHtml(item.weapon)}</span>` : ''}
          <span class="inventory-tile-name">${qualityTagHtml(item)}${CSUtil.escapeHtml(item.displayName)}</span>
          ${hasFloat ? `
            <span class="inventory-tile-float-row">
              <span class="inventory-tile-float-bar"><span class="inventory-tile-float-marker" data-float-pct="${(item.float * 100).toFixed(2)}"></span></span>
              <span class="inventory-tile-float-value num">${item.float.toFixed(4)}</span>
            </span>
          ` : ''}
          <span class="inventory-tile-price-row">
            <span class="inventory-tile-wear">${CSUtil.escapeHtml(wearLabel)}${rankBadgeHtml(item)}</span>
            <span class="inventory-tile-price num">${price || '—'}</span>
          </span>
        </span>
      </button>
    `;
  }

  // Adds the next tiles.
  function appendNextBatch() {
    const grid = el('inventoryGrid');
    if (!grid) return;
    const startIndex = renderedCount;
    const nextItems = currentSorted.slice(startIndex, startIndex + BATCH_SIZE);
    if (!nextItems.length) return;

    grid.insertAdjacentHTML('beforeend', nextItems.map(tileHtml).join(''));
    renderedCount += nextItems.length;

    // Only the tiles just added - re-attaching to the whole grid every batch
    // would stack a fresh click listener on every already-rendered tile too.
    const newTiles = Array.prototype.slice.call(grid.querySelectorAll('.inventory-tile'), startIndex);
    newTiles.forEach(function (tile, i) {
      // Applied via the CSSOM rather than a template-string style="" -
      // see server/index.js's CSP comment.
      tile.style.setProperty('--tile-rarity', tile.dataset.rarityColor);
      // Staggers the entrance animation (css/inventory.css) so a batch
      // cascades in rather than every tile animating on the same frame -
      // capped so a big batch doesn't take forever to finish appearing.
      tile.style.setProperty('--tile-delay', Math.min(i * 35, 280) + 'ms');
      const marker = tile.querySelector('[data-float-pct]');
      if (marker) marker.style.left = marker.dataset.floatPct + '%';
      tile.addEventListener('click', function () {
        const item = currentSorted.find(function (i) { return String(i.itemId) === tile.dataset.itemId; });
        if (item) openDetail(item);
      });
    });

    updateLoadMoreSentinel();
  }

  // Adds more when you scroll down.
  function updateLoadMoreSentinel() {
    const sentinel = el('inventoryLoadMoreSentinel');
    if (!sentinel) return;
    const exhausted = renderedCount >= currentSorted.length;
    sentinel.hidden = exhausted;
    if (exhausted) return;
    if (!loadMoreObserver) {
      if (!('IntersectionObserver' in window)) {
        // No observer support - just render everything up front instead of
        // silently stopping at BATCH_SIZE with no way to load the rest.
        while (renderedCount < currentSorted.length) appendNextBatch();
        return;
      }
      loadMoreObserver = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) appendNextBatch();
      }, { rootMargin: '600px 0px' });
    }
    loadMoreObserver.unobserve(sentinel);
    loadMoreObserver.observe(sentinel);
  }

  // Shown in #inventoryGrid while the /api/inventory fetch is in flight -
  // previously the grid area was just blank with nothing but the static
  // "Loading…" owner-name label to suggest anything was happening.
  function renderSkeletonTiles(count) {
    const grid = el('inventoryGrid');
    if (!grid) return;
    grid.innerHTML = '<div class="inventory-tile-skeleton skeleton" aria-hidden="true"></div>'.repeat(count);
  }

  // Swaps in title/body copy on the shared #inventoryEmptyState element and
  // shows it - used both for a genuine "no items" result and (with
  // different copy) for a fetch failure, so the two don't look identical.
  function showEmptyState(title, body) {
    const grid = el('inventoryGrid');
    const empty = el('inventoryEmptyState');
    const sentinel = el('inventoryLoadMoreSentinel');
    if (grid) grid.innerHTML = '';
    if (sentinel) sentinel.hidden = true;
    if (!empty) return;
    const titleEl = empty.querySelector('.empty-state-title');
    const bodyEl = empty.querySelector('.empty-state-body');
    if (titleEl) titleEl.textContent = title;
    if (bodyEl) bodyEl.textContent = body;
    empty.hidden = false;
  }

  function renderGrid(items) {
    const grid = el('inventoryGrid');
    const empty = el('inventoryEmptyState');
    if (!grid) return;

    currentSorted = items;
    renderedCount = 0;
    grid.innerHTML = '';

    if (!items.length) {
      showEmptyState(W('inventory.js.empty.noItemsTitle', 'No items found'), W('inventory.js.empty.noItemsBody', 'Nothing here yet, or nothing matches your search.'));
      return;
    }
    if (empty) empty.hidden = true;

    appendNextBatch();
  }

  // Opens the window of one item.
  function openDetail(item) {
    const modal = el('inventoryDetail');
    const content = el('inventoryDetailContent');
    if (!modal || !content) return;
    const price = formatPrice(item.price);
    const stickers = (item.stickers || []).filter(function (s) { return s.name; });
    const hasFloat = typeof item.float === 'number';
    // item.weapon is set even for a default/vanilla weapon (no finish
    // applied - e.g. a bare "Desert Eagle") - item.skin is what actually
    // tells the two apart (empty for vanilla), so that's what this needs to
    // check, or a vanilla item's title read "Desert Eagle | " with nothing
    // after the separator.
    const title = item.skin
      ? `${CSUtil.escapeHtml(item.weapon)} <span class="inventory-detail-sep">|</span> ${CSUtil.escapeHtml(item.skin)}`
      : CSUtil.escapeHtml(item.displayName);
    content.innerHTML = `
      <div class="inventory-detail-image" data-rarity-color="${rarityColor(item.rarity)}">
        ${item.image ? `<img src="${CSUtil.escapeHtml(item.image)}" alt="${CSUtil.escapeHtml(item.displayName)}">` : ''}
      </div>
      <h2 id="inventoryDetailTitle">${qualityTagHtml(item)}${title}</h2>
      <div class="inventory-detail-stats">
        ${hasFloat ? `<div><span class="inventory-detail-label">${W('inventory.js.detail.wear', 'Wear')}</span><span class="num">${CSUtil.escapeHtml(item.wearAbbr || wearAbbr(item.float))} (${item.float.toFixed(13)})</span></div>` : ''}
        ${item.seed != null ? `<div><span class="inventory-detail-label">${W('inventory.js.detail.pattern', 'Pattern')}</span><span class="num">#${CSUtil.escapeHtml(item.seed)}</span></div>` : ''}
        ${item.floatRank ? `<div><span class="inventory-detail-label">${W('inventory.js.detail.serverRank', 'Server Rank')}</span><span class="num inventory-tile-rank inventory-tile-rank--${item.floatRank === 1 ? 'gold' : item.floatRank === 2 ? 'silver' : 'bronze'}">${W('inventory.js.detail.rankOf', '#{rank} of {total}', { rank: item.floatRank, total: item.floatRankTotal })}</span></div>` : ''}
        <div><span class="inventory-detail-label">${W('inventory.js.detail.price', 'Price')}</span><span class="num">${price || '—'}</span></div>
      </div>
      ${item.nametag ? `<p class="inventory-detail-nametag">"${CSUtil.escapeHtml(item.nametag)}"</p>` : ''}
      ${stickers.length ? `<div class="inventory-detail-stickers">${stickers.map(function (s) {
        const safeName = CSUtil.escapeHtml(s.name);
        // A sticker with a name but no artwork (a def the catalog has no
        // image mapped for yet) would otherwise render <img src=""> -
        // the browser re-requests the current page as an "image" and
        // shows a broken-image icon instead of just not doing that.
        const media = s.image
          ? `<img src="${CSUtil.escapeHtml(s.image)}" alt="${safeName}">`
          : '<svg class="inventory-detail-sticker-fallback" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';
        return `<span class="inventory-detail-sticker">${media}</span>`;
      }).join('')}</div>` : ''}
    `;
    const rarityImg = content.querySelector('[data-rarity-color]');
    if (rarityImg) rarityImg.style.setProperty('--tile-rarity', rarityImg.dataset.rarityColor);
    modal.hidden = false;
    modal.removeAttribute('aria-hidden');
    lastFocusedBeforeDetail = document.activeElement;
    const closeBtn = el('inventoryDetailClose');
    if (closeBtn) closeBtn.focus();
  }

  let lastFocusedBeforeDetail = null;
  function closeDetail() {
    const modal = el('inventoryDetail');
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    if (lastFocusedBeforeDetail && typeof lastFocusedBeforeDetail.focus === 'function') {
      lastFocusedBeforeDetail.focus();
    }
    lastFocusedBeforeDetail = null;
  }

  // Applies the filters and the order.
  function applyView() {
    const query = (el('inventorySearch') && el('inventorySearch').value.trim().toLowerCase()) || '';
    const sort = (el('inventorySort') && el('inventorySort').value) || 'newid';
    const category = (el('inventoryCategory') && el('inventoryCategory').value) || 'all';

    let filtered = allItems.filter(function (i) { return matchesCategory(i, category); });
    if (query) {
      filtered = filtered.filter(function (i) { return i.displayName.toLowerCase().includes(query); });
    }

    const sorted = filtered.slice();
    // Items without a float (stickers, cases, etc.) sort to the end of a
    // float-based sort instead of colliding with 0 at the front.
    if (sort === 'lowfloat') sorted.sort(function (a, b) { return (a.float ?? Infinity) - (b.float ?? Infinity); });
    else if (sort === 'highfloat') sorted.sort(function (a, b) { return (b.float ?? -Infinity) - (a.float ?? -Infinity); });
    else if (sort === 'newid') sorted.sort(function (a, b) { return b.itemId - a.itemId; });
    else if (sort === 'oldid') sorted.sort(function (a, b) { return a.itemId - b.itemId; });
    else if (sort === 'priceHigh') sorted.sort(function (a, b) { return (b.price || 0) - (a.price || 0); });
    else if (sort === 'priceLow') sorted.sort(function (a, b) { return (a.price || 0) - (b.price || 0); });

    renderGrid(sorted);
  }

  // The total comes from the host, worked out exactly as the launcher works
  // out its own (storage unit contents included). Only an answer without one
  // falls back to adding up the tiles, and with no prices at all the header
  // says so rather than showing $0.00.
  let serverTotalValue = null;
  let pricesUnavailable = false;
  function updateHeaderValue() {
    if (serverTotalValue == null && pricesUnavailable) {
      setText('inventoryValue', W('inventory.js.priceUnavailable', 'Price unavailable'));
      return;
    }
    const totalValue = serverTotalValue != null
      ? serverTotalValue
      : allItems.reduce(function (sum, i) { return sum + (i.price || 0) + (i.storedValue || 0); }, 0);
    setText('inventoryValue', formatPrice(totalValue) || formatPrice(0));
  }

  // Custom trigger + dropdown for the Total Value stat, in the same visual
  // style as the search/sort dropdowns (enhanceSelect above) but built by
  // hand since the trigger here is the big styled value/label text itself,
  // not a generated button - there's no real <select> backing this one.
  function setupCurrencyPicker() {
    const trigger = el('inventoryCurrencyTrigger');
    const list = el('inventoryCurrencyList');
    const codeLabel = el('inventoryCurrencyCode');
    if (!trigger || !list) return;

    list.innerHTML = Object.keys(CURRENCIES).map(function (code) {
      return `
        <li role="option" tabindex="-1" data-code="${code}" class="db-custom-select-option${code === currentCurrency ? ' is-selected' : ''}" aria-selected="${code === currentCurrency}">
          <span>${code}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true" class="db-custom-select-check"><path d="M5 13l4 4L19 7"/></svg>
        </li>
      `;
    }).join('');

    function options_() {
      return Array.from(list.querySelectorAll('.db-custom-select-option'));
    }
    function focusOption(li) {
      if (!li) return;
      options_().forEach(function (o) { o.tabIndex = o === li ? 0 : -1; });
      li.focus();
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
      const opts = options_();
      focusOption(opts.find(function (o) { return o.classList.contains('is-selected'); }) || opts[0]);
    }
    function onDocClick(e) {
      if (!trigger.contains(e.target) && !list.contains(e.target)) closeList();
    }

    function selectCurrency(code) {
      if (!CURRENCIES[code]) return;
      currentCurrency = code;
      try { localStorage.setItem('cs-currency', currentCurrency); } catch (e) {}
      if (codeLabel) codeLabel.textContent = code;
      list.querySelectorAll('.db-custom-select-option').forEach(function (li) {
        const selected = li.dataset.code === code;
        li.classList.toggle('is-selected', selected);
        li.setAttribute('aria-selected', String(selected));
      });
      updateHeaderValue();
      applyView();
    }

    trigger.addEventListener('click', function () {
      if (list.hidden) openList(); else closeList();
    });
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (list.hidden) openList();
      }
    });
    list.addEventListener('click', function (e) {
      const li = e.target.closest('.db-custom-select-option');
      if (!li) return;
      selectCurrency(li.dataset.code);
      closeList();
      trigger.focus();
    });
    list.addEventListener('keydown', function (e) {
      const opts = options_();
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
        selectCurrency((opts[current] || opts[0]).dataset.code);
        closeList();
        trigger.focus();
      } else if (e.key === 'Tab') {
        closeList();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (!list.hidden && e.key === 'Escape') { closeList(); trigger.focus(); }
    });

    if (codeLabel) codeLabel.textContent = currentCurrency;
  }

  document.addEventListener('DOMContentLoaded', async function () {
    renderSkeletonTiles(BATCH_SIZE);
    try {
      ownerSteamId = await resolveTargetSteamId();
      if (!ownerSteamId) {
        setText('inventoryOwnerName', W('inventory.js.unknownPlayer', 'Unknown player'));
        showEmptyState(W('inventory.js.empty.noOwnerTitle', 'No inventory to show'), W('inventory.js.empty.noOwnerBody', 'We couldn\'t tell whose inventory to display.'));
        return;
      }

      let isSelf = false;
      if (window.CSAuth && window.CSAuth.getCurrentUser) {
        const me = await window.CSAuth.getCurrentUser();
        isSelf = Boolean(me && me.steamId === ownerSteamId);
      }

      const avatarLink = el('inventoryOwnerAvatarLink');
      if (avatarLink) {
        avatarLink.href = isSelf ? '/pages/profile.html' : '/pages/player.html?steamId=' + encodeURIComponent(ownerSteamId);
      }

      await loadOwnerIdentity(ownerSteamId, isSelf);

      const body = await api('/api/inventory?steamId=' + encodeURIComponent(ownerSteamId));
      allItems = body.items || [];
      serverTotalValue = typeof body.totalValue === 'number' ? body.totalValue : null;
      pricesUnavailable = Boolean(body.pricesUnavailable);

      setText('inventoryCount', String(allItems.length));
      updateHeaderValue();
      setupCurrencyPicker();
      // See js/csdb.js's identical call - CURRENCIES is mutated in place,
      // so re-computing the header total/list prices after this resolves
      // picks up real rates without a second /api/inventory fetch.
      CSUtil.loadLiveRates().then(function () {
        if (currentCurrency !== 'USD') { updateHeaderValue(); applyView(); }
      });

      applyView();

      const searchInput = el('inventorySearch');
      if (searchInput) searchInput.addEventListener('input', applyView);
      const categorySelect = el('inventoryCategory');
      if (categorySelect) {
        categorySelect.addEventListener('change', applyView);
        enhanceSelect(categorySelect);
      }
      const sortSelect = el('inventorySort');
      if (sortSelect) {
        sortSelect.addEventListener('change', applyView);
        enhanceSelect(sortSelect);
      }

      const closeBtn = el('inventoryDetailClose');
      const modal = el('inventoryDetail');
      if (closeBtn) closeBtn.addEventListener('click', closeDetail);
      if (modal) {
        modal.addEventListener('click', function (e) {
          if (e.target === modal) closeDetail();
        });
        if (window.CSUtil && CSUtil.trapFocus) {
          CSUtil.trapFocus(modal.querySelector('.modal-panel'), function () { return !modal.hidden; });
        }
      }
      document.addEventListener('keydown', function (e) {
        if (modal && !modal.hidden && e.key === 'Escape') closeDetail();
      });
    } catch (e) {
      console.error('Error loading inventory:', e);
      const message = e.status === 401
        ? W('inventory.js.error.sessionExpired', 'Your session expired - please log in again.')
        : e.status === 403
          ? W('inventory.js.error.noAccess', 'You don\'t have access to view this inventory.')
          : W('inventory.js.error.loadFailed', 'Could not load this inventory - please refresh.');
      if (window.CSUtil) CSUtil.showToast(message, 'error');
      setText('inventoryOwnerName', W('inventory.js.couldNotLoad', 'Could not load inventory'));
      // The toast above fades after a few seconds - without this, the grid
      // was just left blank underneath it with no lasting explanation (e.g.
      // for a private Steam inventory), which reads as the page being
      // permanently broken rather than a specific, recoverable error.
      const emptyTitle = e.status === 401
        ? W('inventory.js.empty.sessionExpiredTitle', 'Session expired')
        : e.status === 403
          ? W('inventory.js.empty.privateTitle', 'Inventory is private')
          : W('inventory.js.couldNotLoad', 'Could not load inventory');
      const emptyBody = e.status === 401
        ? W('inventory.js.empty.sessionExpiredBody', 'Please log in again to view this inventory.')
        : e.status === 403
          ? W('inventory.js.error.noAccess', 'You don\'t have access to view this inventory.')
          : W('inventory.js.empty.loadFailedBody', 'Something went wrong loading this inventory - please refresh the page to try again.');
      showEmptyState(emptyTitle, emptyBody);
    }
  });
})();
