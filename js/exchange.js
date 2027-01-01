// The Item Exchange page: the filters, the list, and who owns each item.

(function () {
  'use strict';
  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) { return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english; };
  // Numbers in the page's language, always with ordinary digits.
  const NUM_LOCALE = document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined;
  function fmtNum(n) { return Number(n || 0).toLocaleString(NUM_LOCALE); }

  // CSGO Exchange - a separate browsing page from the Skins Database
  // (js/csdb.js). Talks to its own endpoint (/api/exchange, server/routes/
  // exchange.js) which spans every item type and never returns a price or
  // rank - this file has no equivalent logic to strip out for those, by
  // design (see exchangeDb.js's header). Rendering is a square-tile grid
  // (css/exchange.css's .exch-tile, modeled on the Inventory page's
  // existing tile grid) rather than a table.
  //
  // Ownership: the grid lists each unique item ONCE (one tile per catalog
  // definition - e.g. a single "AWP | Asiimov" tile no matter how many
  // copies exist, server-grouped in exchangeDb.listItems). Clicking a tile
  // opens the detail modal, which immediately loads every CURRENT owner of
  // that item's copies; for anything with a real float, exterior tabs
  // (Factory New..Battle-Scarred) act as the wear selector - pick one and
  // see only the owners whose copy falls in that wear range. Cases and
  // other float-less items skip the selector entirely. Per-copy detail
  // (float, pattern, StatTrak, applied stickers) lives on each owner row.

  // Item provenance labels are no longer kept here. This file used to hold
  // its own copy of the game's origin vocabulary, duplicated from
  // js/csdb.js and again twice server-side; all four copies are now one
  // list (server/lib/itemOrigins.js). The Source dropdown's options come
  // from /api/exchange/sources and each item's label arrives on the
  // response as `originLabel`.

  let currentItems = [];
  let totalItems = 0;
  let currentPage = 1;
  let perPage = 36;
  let loading = false;

  let requestSeq = 0;
  let inFlightController = null;
  let filterDebounceTimer = null;
  let skeletonTimer = null;
  const SKELETON_DELAY_MS = 120;

  let lastFocusedBeforeModal = null;

  function rarityColor(rarity) {
    return (window.CSUtil && CSUtil.rarityColor) ? CSUtil.rarityColor(rarity) : '#4e82ff';
  }
  function escapeHtml(s) {
    return (window.CSUtil && CSUtil.escapeHtml) ? CSUtil.escapeHtml(s) : String(s == null ? '' : s);
  }
  // The item type arrives from the API in English (server/routes/exchange.js);
  // only the shown name is translated, the data value stays as it is.
  function itemTypeName(type) {
    switch (type) {
      case 'Skin': return W('exchange.js.itemType.skin', 'Skin');
      case 'Sticker': return W('exchange.js.itemType.sticker', 'Sticker');
      case 'Agent': return W('exchange.js.itemType.agent', 'Agent');
      case 'Graffiti': return W('exchange.js.itemType.graffiti', 'Graffiti');
      case 'Case': return W('exchange.js.itemType.case', 'Case');
      case 'Capsule': return W('exchange.js.itemType.capsule', 'Capsule');
      case 'Key': return W('exchange.js.itemType.key', 'Key');
      case 'MusicKit': return W('exchange.js.itemType.musicKit', 'Music Kit');
      default: return type == null ? '' : String(type);
    }
  }

  // Turns the filters into the words of the web address.
  function buildQueryParams() {
    const params = new URLSearchParams();
    const q = (document.getElementById('exchSearchInput')?.value || '').trim();
    if (q) params.set('search', q);

    const itemType = document.getElementById('exchItemTypeSelect')?.value;
    if (itemType) params.set('itemType', itemType);

    const weapon = document.getElementById('exchWeaponSelect')?.value;
    if (weapon) params.set('weapon', weapon);

    const skin = (document.getElementById('exchSkinInput')?.value || '').trim();
    if (skin) params.set('skin', skin);

    const minFloat = document.getElementById('exchMinFloat')?.value;
    if (minFloat !== '' && minFloat != null) params.set('minFloat', minFloat);
    const maxFloat = document.getElementById('exchMaxFloat')?.value;
    if (maxFloat !== '' && maxFloat != null) params.set('maxFloat', maxFloat);

    const activeConditions = Array.from(document.querySelectorAll('.exch-wear-btn.active')).map((b) => b.dataset.abbr);
    if (activeConditions.length) params.set('conditions', activeConditions.join(','));

    const patternSeed = document.getElementById('exchPatternSeed')?.value;
    if (patternSeed) params.set('patternSeed', patternSeed);

    // StatTrak/Souvenir/Normal render as three independent checkboxes
    // (styled like the Skins Database's "Special" filter) and can all be
    // checked at once - sent as a comma-separated list, same shape as
    // `conditions` just above, so the API can OR every checked value
    // together (server/lib/exchangeDb.js's listItems()).
    const checkedQualities = Array.from(document.querySelectorAll('.exch-filter-section[data-filter="quality"] input[type="checkbox"]:checked')).map((b) => b.value);
    if (checkedQualities.length) params.set('quality', checkedQualities.join(','));

    const rarity = document.getElementById('exchRaritySelect')?.value;
    if (rarity) params.set('rarity', rarity);

    const collection = document.getElementById('exchCollectionSelect')?.value;
    if (collection) params.set('collection', collection);

    const tournamentEventId = document.getElementById('exchTournamentSelect')?.value;
    if (tournamentEventId) params.set('tournamentEventId', tournamentEventId);

    const source = document.getElementById('exchSourceSelect')?.value;
    if (source) params.set('origin', source);
    const ownerId = (document.getElementById('exchOwnerSteamId')?.value || '').trim();
    if (ownerId) params.set('ownerSteamId', ownerId);

    const minAge = document.getElementById('exchMinAge')?.value;
    if (minAge) params.set('minAge', minAge);
    const maxAge = document.getElementById('exchMaxAge')?.value;
    if (maxAge) params.set('maxAge', maxAge);

    Array.from(document.querySelectorAll('.exch-sticker-slot-select')).forEach((sel) => {
      if (sel.value) params.set(`sticker${sel.dataset.slot}`, sel.value);
    });

    const sort = document.getElementById('exchSortSelect')?.value || 'newid';
    if (sort !== 'newid') params.set('sort', sort);

    params.set('page', String(currentPage));
    params.set('perPage', String(perPage));
    return params;
  }

  function setLoadingState(isLoading) {
    loading = isLoading;
    updatePaginationUi();
  }

  function updatePaginationUi() {
    const label = document.getElementById('exchResultsLabel');
    if (label) {
      if (loading && !currentItems.length) label.textContent = W('exchange.js.loading', 'Loading…');
      else {
        const start = totalItems ? (currentPage - 1) * perPage + 1 : 0;
        const end = Math.min(currentPage * perPage, totalItems);
        if (!totalItems) label.textContent = W('exchange.js.noResults', 'No results');
        else if (totalItems === 1) label.textContent = W('exchange.js.showingOneResult', 'Showing 1-1 of 1 result');
        else label.textContent = W('exchange.js.showingResults', 'Showing {start}-{end} of {total} results', { start: fmtNum(start), end: fmtNum(end), total: fmtNum(totalItems) });
      }
    }
    const totalPages = Math.max(Math.ceil(totalItems / perPage), 1);
    const prevBtn = document.getElementById('exchPrevPage');
    const nextBtn = document.getElementById('exchNextPage');
    if (prevBtn) prevBtn.disabled = loading || currentPage <= 1;
    if (nextBtn) nextBtn.disabled = loading || currentPage >= totalPages;
  }

  function renderSkeletonTiles(count) {
    const grid = document.getElementById('exchGrid');
    if (!grid) return;
    grid.innerHTML = Array.from({ length: count }, () => '<div class="exch-tile-skeleton skeleton"></div>').join('');
    const empty = document.getElementById('exchEmptyState');
    if (empty) empty.hidden = true;
  }

  // Loads a page of the list.
  async function loadPage(opts) {
    opts = opts || {};
    if (opts.resetToFirstPage) currentPage = 1;

    const params = buildQueryParams();
    const mySeq = ++requestSeq;

    if (inFlightController) inFlightController.abort();
    inFlightController = new AbortController();

    clearTimeout(skeletonTimer);
    skeletonTimer = setTimeout(() => {
      if (mySeq === requestSeq) renderSkeletonTiles(Math.min(perPage, 18));
    }, SKELETON_DELAY_MS);
    setLoadingState(true);

    try {
      const res = await fetch('/api/exchange?' + params.toString(), {
        credentials: 'same-origin',
        signal: inFlightController.signal
      });
      if (mySeq !== requestSeq) return;
      if (!res.ok) throw new Error('GET /api/exchange failed with status ' + res.status);
      const body = await res.json();
      if (mySeq !== requestSeq) return;

      clearTimeout(skeletonTimer);
      currentItems = body.items || [];
      totalItems = body.total || 0;
      currentPage = body.page || currentPage;
      perPage = body.perPage || perPage;

      renderGrid(currentItems);
      updatePaginationUi();
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (mySeq !== requestSeq) return;
      clearTimeout(skeletonTimer);
      console.error('Error loading CSGO Exchange items:', e);
      currentItems = [];
      totalItems = 0;
      renderGrid([], { failed: true });
      updatePaginationUi();
      if (window.CSUtil) CSUtil.showToast(W('exchange.js.loadFailedToast', 'Could not load items right now - please try again.'), 'error');
    } finally {
      if (mySeq === requestSeq) setLoadingState(false);
    }
  }

  function debounceApplyFilters() {
    clearTimeout(filterDebounceTimer);
    filterDebounceTimer = setTimeout(() => loadPage({ resetToFirstPage: true }), 350);
  }

  // -- Draggable float range slider ---------------------------------------
  // A real two-handle range slider over the Exterior filter's min/max float
  // - the plain number inputs (#exchMinFloat/#exchMaxFloat) stay the source
  // of truth for buildQueryParams() and stay independently usable for a
  // precise value; this is just a faster/visual way to set the same two
  // inputs. Returns { reset() } so the Reset All Filters button (see init())
  // can snap the handles back to 0/1 alongside clearing the inputs.
  function initFloatSlider() {
    const slider = document.getElementById('exchFloatSlider');
    const minHandle = document.getElementById('exchFloatHandleMin');
    const maxHandle = document.getElementById('exchFloatHandleMax');
    const minInput = document.getElementById('exchMinFloat');
    const maxInput = document.getElementById('exchMaxFloat');
    if (!slider || !minHandle || !maxHandle || !minInput || !maxInput) return null;

    let minVal = 0;
    let maxVal = 1;
    let dragging = null; // 'min' | 'max' | null

    function positionHandles() {
      minHandle.style.left = (minVal * 100) + '%';
      maxHandle.style.left = (maxVal * 100) + '%';
      minHandle.setAttribute('aria-valuenow', minVal.toFixed(6));
      maxHandle.setAttribute('aria-valuenow', maxVal.toFixed(6));
    }
    // Inputs only ever show a value once it's actually narrowed from the
    // full 0-1 range - an untouched slider leaves both inputs blank (no
    // filter applied), matching how they behaved before this slider existed.
    function syncInputsFromValues() {
      minInput.value = minVal > 0 ? minVal.toFixed(6) : '';
      maxInput.value = maxVal < 1 ? maxVal.toFixed(6) : '';
    }
    function syncValuesFromInputs() {
      const mi = parseFloat(minInput.value);
      const ma = parseFloat(maxInput.value);
      minVal = Number.isFinite(mi) ? Math.min(Math.max(mi, 0), 1) : 0;
      maxVal = Number.isFinite(ma) ? Math.min(Math.max(ma, 0), 1) : 1;
      if (minVal > maxVal) { const t = minVal; minVal = maxVal; maxVal = t; }
      positionHandles();
    }
    function valueFromClientX(clientX) {
      const rect = slider.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    }

    function onPointerMove(e) {
      if (!dragging) return;
      const val = valueFromClientX(e.clientX);
      if (dragging === 'min') minVal = Math.min(val, maxVal);
      else maxVal = Math.max(val, minVal);
      positionHandles();
      syncInputsFromValues();
    }
    function onPointerUp() {
      if (!dragging) return;
      dragging = null;
      minHandle.classList.remove('is-dragging');
      maxHandle.classList.remove('is-dragging');
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      updateActiveFilterSections();
      loadPage({ resetToFirstPage: true });
    }
    function startDrag(which) {
      return (e) => {
        e.preventDefault();
        dragging = which;
        (which === 'min' ? minHandle : maxHandle).classList.add('is-dragging');
        document.addEventListener('pointermove', onPointerMove);
        document.addEventListener('pointerup', onPointerUp);
      };
    }
    minHandle.addEventListener('pointerdown', startDrag('min'));
    maxHandle.addEventListener('pointerdown', startDrag('max'));

    // Clicking the track itself (not a handle) jumps the nearer handle to
    // that position - a common range-slider convenience.
    slider.addEventListener('pointerdown', (e) => {
      if (e.target === minHandle || e.target === maxHandle) return;
      const val = valueFromClientX(e.clientX);
      if (Math.abs(val - minVal) <= Math.abs(val - maxVal)) minVal = Math.min(val, maxVal);
      else maxVal = Math.max(val, minVal);
      positionHandles();
      syncInputsFromValues();
      updateActiveFilterSections();
      loadPage({ resetToFirstPage: true });
    });

    function onKeydown(which) {
      return (e) => {
        const step = e.shiftKey ? 0.05 : 0.01;
        let handled = true;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          if (which === 'min') minVal = Math.max(0, minVal - step);
          else maxVal = Math.max(minVal, maxVal - step);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          if (which === 'min') minVal = Math.min(maxVal, minVal + step);
          else maxVal = Math.min(1, maxVal + step);
        } else if (e.key === 'Home') {
          if (which === 'min') minVal = 0; else maxVal = minVal;
        } else if (e.key === 'End') {
          if (which === 'max') maxVal = 1; else minVal = maxVal;
        } else {
          handled = false;
        }
        if (!handled) return;
        e.preventDefault();
        positionHandles();
        syncInputsFromValues();
        updateActiveFilterSections();
        debounceApplyFilters();
      };
    }
    minHandle.addEventListener('keydown', onKeydown('min'));
    maxHandle.addEventListener('keydown', onKeydown('max'));

    // Typing directly into the number inputs (or Reset All Filters clearing
    // them) keeps the handles in sync - separate from the existing
    // debounceApplyFilters listener already on these same inputs (see
    // init()), which still owns actually re-querying the server.
    minInput.addEventListener('input', syncValuesFromInputs);
    maxInput.addEventListener('input', syncValuesFromInputs);

    positionHandles();

    return {
      reset() {
        minVal = 0;
        maxVal = 1;
        positionHandles();
      }
    };
  }

  // Applied stickers - which stickers, their own name/image/wear, nothing
  // about value. Rendered per copy on the Owners panel's rows (the grid is
  // one tile per unique item now, so a tile can't carry any one copy's
  // stickers).
  function stickerFallbackIcon() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';
  }
  function stickerTitle(s) {
    if (s.wear != null && s.wear !== '') return W('exchange.js.stickerWithWear', '{name} (Wear: {wear}%)', { name: s.name, wear: s.wear });
    return s.name;
  }
  function ownerStickersHtml(stickers) {
    const applied = (stickers || []).filter((s) => s && s.name);
    if (!applied.length) return '';
    const badges = applied.map((s) => {
      const label = escapeHtml(s.name);
      const title = escapeHtml(stickerTitle(s));
      const media = s.image ? `<img src="${escapeHtml(s.image)}" alt="" loading="lazy">` : stickerFallbackIcon();
      return `<span class="exch-owner-sticker" title="${title}" aria-label="${label}">${media}</span>`;
    }).join('');
    return `<span class="exch-owner-stickers">${badges}</span>`;
  }

  // One tile per unique item (server-grouped) - no per-instance float bar
  // or sticker strip here anymore; the copies line says how many exist and
  // the modal's Owners panel carries the per-copy detail.
  function tileHtml(item) {
    const name = escapeHtml(item.displayName);
    const media = item.image
      ? `<img src="${escapeHtml(item.image)}" alt="${name}" loading="lazy">`
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';

    const copiesRow = item.copyCount
      ? `<div class="exch-tile-copies">${item.copyCount === 1 ? W('exchange.js.oneCopy', '1 copy') : W('exchange.js.copiesCount', '{n} copies', { n: fmtNum(item.copyCount) })}</div>`
      : '';

    // Only tag the tile when EVERY copy shares the quality - a mixed set
    // (some StatTrak, some not) shows nothing here; each copy's own flag is
    // on its row in the modal's Owners panel.
    const allStatTrak = item.statTrakCopies > 0 && item.statTrakCopies === item.copyCount;
    const allSouvenir = item.souvenirCopies > 0 && item.souvenirCopies === item.copyCount;
    const qualityTag = allStatTrak
      ? '<span class="exch-tile-quality-tag exch-tile-quality-tag--stattrak">StatTrak™</span> '
      : allSouvenir
        ? `<span class="exch-tile-quality-tag exch-tile-quality-tag--souvenir">${W('exchange.js.souvenir', 'Souvenir')}</span> `
        : '';
    const topLabel = item.weapon
      ? `<div class="exch-tile-weapon">${qualityTag}${escapeHtml(item.weapon)}</div>`
      : `<div class="exch-tile-weapon">${escapeHtml(itemTypeName(item.itemType))}</div>`;
    const nameLabel = item.weapon ? (item.skin || '—') : item.displayName;

    return `<button type="button" class="exch-tile" data-definition-id="${escapeHtml(item.definitionId)}" role="listitem" aria-label="${name}">
      <div class="exch-tile-image">${media}</div>
      <div class="exch-tile-divider"></div>
      <div class="exch-tile-info">
        ${topLabel}
        <div class="exch-tile-name" title="${name}">${escapeHtml(nameLabel)}</div>
        ${copiesRow}
      </div>
    </button>`;
  }

  // Distinguishes "your filters genuinely matched nothing" from "the
  // request failed" - both leave the grid empty, but only one of them is
  // something Retry can fix. Mirrors js/csdb.js's identical distinction for
  // the Skins Database's own table (see its renderTable's catalogLoadFailed
  // branch) - a load failure that silently looks the same as zero results
  // reads as "this page is just broken" once the failure toast fades.
  function setEmptyState(variant) {
    const title = document.getElementById('exchEmptyTitle');
    const body = document.getElementById('exchEmptyBody');
    const retryBtn = document.getElementById('exchRetryBtn');
    if (!title || !body) return;
    if (variant === 'error') {
      title.textContent = W('exchange.js.errorTitle', 'Could not load items');
      body.textContent = W('exchange.js.errorBody', 'Something went wrong reaching the server - please try again.');
      if (retryBtn) retryBtn.hidden = false;
    } else {
      title.textContent = W('exchange.js.emptyTitle', 'No items found');
      body.textContent = W('exchange.js.emptyBody', 'Try a different search or adjust your filters.');
      if (retryBtn) retryBtn.hidden = true;
    }
  }

  // Draws the tiles.
  function renderGrid(items, opts) {
    const grid = document.getElementById('exchGrid');
    const empty = document.getElementById('exchEmptyState');
    if (!grid) return;
    if (!items.length) {
      grid.innerHTML = '';
      setEmptyState((opts && opts.failed) ? 'error' : 'default');
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    grid.innerHTML = items.map(tileHtml).join('');
    // Post-render pass: per-item rarity color, set via the CSSOM rather
    // than baked into the markup (the site's CSP blocks inline style
    // attributes rendered through innerHTML). grid.children is in the same
    // order tileHtml() was mapped in, so this is a single O(n) pass.
    Array.from(grid.children).forEach((tile, i) => {
      const item = items[i];
      if (!item) return;
      tile.style.setProperty('--tile-rarity', rarityColor(item.rarity));
    });
  }

  // -- Detail modal ----------------------------------------------------

  // Current owners - real data (server/routes/exchange.js's
  // /definitions/:definitionId/owners, backed directly by item_instances'
  // live owner_steam_id, not a historical log) for every instance sharing
  // this item's exact catalog definition. Deliberately CURRENT owners
  // only, and deliberately no price anywhere in here (see this file's
  // header) - just who has it, how many exist, and (for a weapon skin/
  // knife/glove) which exterior each copy is in. Loaded as soon as the
  // modal opens - the exterior tabs ARE the wear selector the page's
  // click-an-item flow is built around (see this file's header).
  // Third value is the shared word key (common.js.wear.*) for the shown name.
  const WEAR_TABS = [
    ['FN', 'Factory New', 'fn'],
    ['MW', 'Minimal Wear', 'mw'],
    ['FT', 'Field-Tested', 'ft'],
    ['WW', 'Well-Worn', 'ww'],
    ['BS', 'Battle-Scarred', 'bs']
  ];
  let ownersRequestSeq = 0;
  let ownersState = null; // { definitionId, hasFloat, byWear, total, truncated, owners, activeTab }

  function copiesBadgeHtml(item) {
    if (!item.copyCount) return '';
    const label = item.copyCount === 1 ? W('exchange.js.oneCopyBadge', '1 Copy') : W('exchange.js.copiesBadge', '{n} Copies', { n: fmtNum(item.copyCount) });
    return `<span class="exch-modal-copies-badge">${escapeHtml(label)}</span>`;
  }

  function ownerEntryHtml(entry, hasFloat) {
    const nameHtml = escapeHtml(entry.owner.personaName || W('exchange.js.unknownOwner', 'Unknown'));
    const link = `<a class="exch-owner-link" href="/pages/player.html?steamId=${encodeURIComponent(entry.owner.steamId)}">${nameHtml}</a>`;
    const avatar = CSUtil.avatarImgMarkup(entry.owner.avatarUrl, '', 'class="exch-owner-avatar" loading="lazy"');
    let meta = '';
    if (hasFloat) {
      const bits = [];
      if (entry.wearAbbr) bits.push(escapeHtml(entry.wearAbbr));
      if (entry.float != null) bits.push(entry.float.toFixed(6));
      if (entry.seed != null) bits.push(`#${escapeHtml(entry.seed)}`);
      if (entry.statTrak) bits.push('StatTrak™');
      else if (entry.souvenir) bits.push(W('exchange.js.souvenir', 'Souvenir'));
      if (bits.length) meta = `<span class="exch-owner-meta">${bits.join(' · ')}</span>`;
    }
    return `<li class="exch-owner-entry">${avatar}<span class="exch-owner-info">${link}${meta}</span>${ownerStickersHtml(entry.stickers)}</li>`;
  }

  // Abbreviations (FN/MW/...) rather than full names in the tab itself -
  // short enough that all six tabs fit on one line at the modal's usual
  // width instead of wrapping with one orphaned tab on its own line. The
  // full name is still there for anyone who needs it, as a native tooltip.
  function ownersTabsHtml(state) {
    if (!state.hasFloat || !state.byWear) return '';
    const allBtn = `<button type="button" class="exch-owners-tab${state.activeTab === 'all' ? ' active' : ''}" data-tab="all" title="${W('exchange.js.allConditions', 'All conditions')}">${W('exchange.js.allTab', 'All')}<span class="exch-owners-tab-count">${fmtNum(state.total)}</span></button>`;
    const wearBtns = WEAR_TABS.map(([abbr, label, key]) =>
      `<button type="button" class="exch-owners-tab${state.activeTab === abbr ? ' active' : ''}" data-tab="${abbr}" title="${escapeHtml(W('common.js.wear.' + key, label))}">${abbr}<span class="exch-owners-tab-count">${fmtNum(state.byWear[abbr] || 0)}</span></button>`
    ).join('');
    return `<div class="exch-owners-tabs" role="tablist" aria-label="${W('exchange.js.ownersTabsLabel', 'Filter current owners by exterior')}">${allBtn}${wearBtns}</div>`;
  }

  function ownersBodyHtml(state) {
    const filtered = (state.activeTab === 'all' || !state.hasFloat)
      ? state.owners
      : state.owners.filter((o) => o.wearAbbr === state.activeTab);
    if (!filtered.length) return `<p class="exch-owners-empty">${W('exchange.js.noOwnersInCondition', 'No current owners in this condition.')}</p>`;
    const list = filtered.map((o) => ownerEntryHtml(o, state.hasFloat)).join('');
    const truncNote = state.truncated
      ? `<p class="exch-owners-truncated">${W('exchange.js.ownersTruncated', 'Showing the {shown} most recent of {total} total.', { shown: fmtNum(state.owners.length), total: fmtNum(state.total) })}</p>`
      : '';
    return `<ul class="exch-owners-list">${list}</ul>${truncNote}`;
  }

  function renderOwnersPanel() {
    const tabsEl = document.getElementById('exchModalOwnersTabs');
    const bodyEl = document.getElementById('exchModalOwnersBody');
    if (!tabsEl || !bodyEl || !ownersState) return;
    tabsEl.innerHTML = ownersTabsHtml(ownersState);
    bodyEl.innerHTML = ownersBodyHtml(ownersState);
  }

  // Loads who owns this now.
  async function loadOwnersInto(definitionId) {
    const tabsEl = document.getElementById('exchModalOwnersTabs');
    const bodyEl = document.getElementById('exchModalOwnersBody');
    if (!bodyEl) return;
    const mySeq = ++ownersRequestSeq;
    if (tabsEl) tabsEl.innerHTML = '';
    bodyEl.innerHTML = `<p class="exch-owners-loading">${W('exchange.js.loadingOwners', 'Loading current owners…')}</p>`;
    try {
      const res = await fetch(`/api/exchange/definitions/${encodeURIComponent(definitionId)}/owners`, { credentials: 'same-origin' });
      if (mySeq !== ownersRequestSeq) return;
      if (!res.ok) throw new Error('GET owners failed with status ' + res.status);
      const body = await res.json();
      if (mySeq !== ownersRequestSeq) return;
      ownersState = {
        definitionId,
        hasFloat: Boolean(body.hasFloat),
        byWear: body.byWear || null,
        total: body.total || 0,
        truncated: Boolean(body.truncated),
        owners: body.owners || [],
        activeTab: 'all'
      };
      renderOwnersPanel();
    } catch (e) {
      if (mySeq !== ownersRequestSeq) return;
      console.error('Error loading Exchange current owners:', e);
      ownersState = null;
      bodyEl.innerHTML = `<p class="exch-owners-empty">${W('exchange.js.ownersLoadFailed', 'Could not load current owners right now.')}</p>`;
    }
  }

  // Opens the window of one item.
  function openModal(item) {
    try {
      const modal = document.getElementById('exchDetailModal');
      const content = document.getElementById('exchModalContent');
      if (!modal || !content) return;
      const color = rarityColor(item.rarity);
      const name = escapeHtml(item.displayName);

      const media = item.image
        ? `<img src="${escapeHtml(item.image)}" alt="${name}">`
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';

      // Quality badge only when EVERY copy shares it (same rule as the
      // tile's inline tag) - a mixed set is described per copy in the
      // Owners panel instead.
      let conditionBadge = '';
      if (item.statTrakCopies > 0 && item.statTrakCopies === item.copyCount) conditionBadge = '<span class="exch-stattrak-badge">StatTrak™</span>';
      else if (item.souvenirCopies > 0 && item.souvenirCopies === item.copyCount) conditionBadge = `<span class="exch-souvenir-badge">${W('exchange.js.souvenir', 'Souvenir')}</span>`;
      const badgeRow = conditionBadge + copiesBadgeHtml(item);

      // Weapon skins arrive already split into weapon+skin - render them
       // with the styled pipe separator between the two halves. Capsules and
       // other multi-segment container names (e.g. "Autograph Capsule |
       // Astralis | Berlin 2019") come through as one displayName; split on
       // " | " and reuse the same styled separator so raw pipes never leak
       // into the modal title.
      let title;
      if (item.weapon) {
        title = `${escapeHtml(item.weapon)}${item.skin ? ` <span class="exch-modal-title-sep">|</span> ${escapeHtml(item.skin)}` : ''}`;
      } else if (item.displayName && item.displayName.includes(' | ')) {
        title = item.displayName.split(' | ').map(escapeHtml).join(' <span class="exch-modal-title-sep">|</span> ');
      } else {
        title = name;
      }

      // The modal describes the unique item, not any one copy - so only
      // definition-level stats here. Everything per-copy (exterior, float,
      // pattern, stickers, owner) is in the Owners panel below, where the
      // exterior tabs act as the wear selector.
      const stats = [];
      stats.push([W('exchange.js.statItemType', 'Item Type'), escapeHtml(itemTypeName(item.itemType))]);
      if (item.collection) stats.push([W('exchange.js.statCollection', 'Collection'), escapeHtml(item.collection), false, true]);

      const statsHtml = stats.map(([label, value, mono, wide]) =>
        `<div class="exch-modal-stat${wide ? ' exch-modal-stat--wide' : ''}"><span class="exch-modal-stat-label">${label}</span><span class="exch-modal-stat-value${mono ? ' exch-modal-stat-value--mono' : ''}" title="${value}">${value}</span></div>`
      ).join('');

      const ownersHint = item.hasFloat
        ? `<p class="exch-owners-hint">${W('exchange.js.ownersHint', 'Pick an exterior to see who owns copies in that wear range.')}</p>`
        : '';

      content.innerHTML = `<div class="exch-modal-body">
        <div class="exch-modal-image">${media}</div>
        <div class="exch-modal-info">
          <p class="exch-modal-meta"><span class="exch-modal-rarity-chip"></span>${item.collection ? escapeHtml(item.collection) + ' • ' : ''}${escapeHtml(CSUtil.rarityName(item.rarity))}</p>
          ${badgeRow ? `<div class="exch-modal-badge-row">${badgeRow}</div>` : ''}
          <h2 id="exchModalTitle" class="exch-modal-title">${title}</h2>
          <div class="exch-modal-stat-grid">${statsHtml}</div>
        </div>
      </div>
      <div class="exch-modal-owners" id="exchModalOwnersPanel">
        <h3 class="exch-modal-owners-title">${W('exchange.js.currentOwners', 'Current Owners')}</h3>
        ${ownersHint}
        <div id="exchModalOwnersTabs"></div>
        <div id="exchModalOwnersBody" class="exch-owners-body"></div>
      </div>`;

      const chip = content.querySelector('.exch-modal-rarity-chip');
      if (chip) chip.style.background = color;
      const panel = modal.querySelector('.exch-modal-panel');
      if (panel) panel.style.setProperty('--rarity-color', color);

      // Owners load immediately - the exterior tabs are the whole point of
      // opening an item (see this file's header), not an optional extra
      // hidden behind a click.
      ownersState = null;
      if (item.definitionId) loadOwnersInto(item.definitionId);

      lastFocusedBeforeModal = document.activeElement;
      modal.hidden = false;
      modal.setAttribute('aria-hidden', 'false');
      document.getElementById('exchCloseModal')?.focus();
    } catch (e) {
      console.error('Error opening Exchange item modal:', e);
    }
  }

  function closeModal() {
    const modal = document.getElementById('exchDetailModal');
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') lastFocusedBeforeModal.focus();
    lastFocusedBeforeModal = null;
  }

  // -- Dropdown population ----------------------------------------------

  // Fills a drop-down list.
  async function populateSelect(url, key, selectEl, mapper) {
    if (!selectEl) return;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) return;
      const body = await res.json();
      const values = body[key] || [];
      const frag = document.createDocumentFragment();
      for (const v of values) {
        const opt = document.createElement('option');
        const mapped = mapper ? mapper(v) : { value: v, label: v };
        opt.value = mapped.value;
        opt.textContent = mapped.label;
        frag.appendChild(opt);
      }
      selectEl.appendChild(frag);
    } catch (e) {
      console.error(`Failed to load ${key} for CSGO Exchange filters:`, e);
    }
  }

  // Every "Sticker N" slot select shares the same option list - populated
  // once from the Skins Database's own applied-sticker-name endpoint
  // (server/routes/exchange.js's /stickers, which just re-runs
  // skinsDb.listAppliedStickerDefs()) and cloned into each of the 5 selects
  // rather than issuing 5 separate requests.
  async function populateStickerSlotSelects() {
    const selects = Array.from(document.querySelectorAll('.exch-sticker-slot-select'));
    if (!selects.length) return;
    try {
      const res = await fetch('/api/exchange/stickers', { credentials: 'same-origin' });
      if (!res.ok) return;
      const body = await res.json();
      const names = body.stickers || [];
      const frag = document.createDocumentFragment();
      for (const name of names) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        frag.appendChild(opt);
      }
      selects.forEach((sel) => sel.appendChild(frag.cloneNode(true)));
    } catch (e) {
      console.error('Failed to load sticker names for CSGO Exchange filters:', e);
    }
  }

  // -- Filter section active-state (dot indicator) -----------------------

  // Marks which filters are in use.
  function updateActiveFilterSections() {
    document.querySelectorAll('.exch-filter-section').forEach((section) => {
      const inputs = section.querySelectorAll('input, select');
      let active = false;
      inputs.forEach((el) => {
        if (el.type === 'checkbox') { if (el.checked) active = true; }
        // Sort By is a required-value select, not an optional filter - its
        // first option ('newid') is truthy, so the generic "any truthy select
        // value = active" rule would light the section's active-dot on first
        // load and after Reset, both times with nothing user-changed. Only
        // count Sort as active when it's set to something other than the
        // default. Every other select in the sidebar defaults to '' so the
        // generic rule stays correct for them.
        else if (el.id === 'exchSortSelect') { if (el.value && el.value !== 'newid') active = true; }
        else if (el.value) active = true;
      });
      if (section.querySelector('.exch-wear-btn.active')) active = true;
      section.classList.toggle('is-active', active);
    });
  }

  function init() {
    try {
      // Populate the async filter dropdowns first, then enhanceSelect them -
      // matches js/csdb.js's proven init order. The MutationObserver-based
      // catch-up in enhanceSelect looked equivalent on paper but produced a
      // shorter Tournament list on this page than the Skins Database's,
      // despite both routes returning the same tournamentEvents.
      // listAllTournaments payload; enhancing after the options are already
      // in the DOM avoids relying on the observer path entirely.
      const populatePromises = [
        populateSelect('/api/exchange/weapons', 'weapons', document.getElementById('exchWeaponSelect')),
        populateSelect('/api/exchange/collections', 'collections', document.getElementById('exchCollectionSelect')),
        populateSelect('/api/exchange/tournaments', 'tournaments', document.getElementById('exchTournamentSelect'), (t) => ({ value: t.id, label: t.name })),
        // Source options come from the server's own list
        // (server/lib/itemOrigins.js) rather than being hardcoded in
        // views/pages/exchange.ejs, so the dropdown can only ever offer
        // sources the API will accept - same reasoning as the Skins
        // Database's identical filter (js/csdb.js).
        populateSelect('/api/exchange/sources', 'sources', document.getElementById('exchSourceSelect'), (s) => ({ value: s.value, label: s.label })),
        populateStickerSlotSelects()
      ];

      Promise.all(populatePromises).finally(() => {
        // Same styled dropdowns as the Skins Database's filters
        // (CSUtil.enhanceSelect, js/util.js): the native <select> popup can't
        // carry the per-rarity colours or the dark surface. Runs after the
        // populate fetches have resolved so every dropdown is enhanced with
        // its full option list already in place, not just the placeholder.
        document.querySelectorAll('.exch-select').forEach((sel) => {
          window.CSUtil.enhanceSelect(sel, sel.id === 'exchRaritySelect'
            ? { colorClass: (v) => (v ? `cs-rarity-opt--${v}` : null) }
            : undefined);
        });
      });

      const floatSlider = initFloatSlider();

      const perPageSelect = document.getElementById('exchPerPageSelect');
      if (perPageSelect) {
        perPageSelect.value = String(perPage);
        perPageSelect.addEventListener('change', () => {
          perPage = parseInt(perPageSelect.value, 10) || 36;
          loadPage({ resetToFirstPage: true });
        });
        // Doesn't carry the .exch-select class the loop above enhances, so
        // it was the one dropdown on this page still rendering as the
        // browser's own unstyled native popup.
        window.CSUtil.enhanceSelect(perPageSelect);
      }

      loadPage();

      document.querySelectorAll('.exch-filter-header').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sectionId = btn.dataset.section;
          const content = document.getElementById(sectionId);
          if (!content) return;
          const isNowShown = !content.classList.contains('show');
          content.classList.toggle('show');
          btn.setAttribute('aria-expanded', String(isNowShown));
        });
      });

      // Condition is a multi-select (any of FN/MW/FT/WW/BS, OR'd together) -
      // matches the real CSGO Exchange's exterior checkboxes, and coexists
      // with the separate free-form min/max float inputs below (which
      // further AND-narrow within whichever conditions are picked).
      document.querySelectorAll('.exch-wear-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nowActive = !btn.classList.contains('active');
          btn.classList.toggle('active', nowActive);
          btn.setAttribute('aria-pressed', String(nowActive));
          updateActiveFilterSections();
          loadPage({ resetToFirstPage: true });
        });
      });

      ['exchMinFloat', 'exchMaxFloat', 'exchPatternSeed', 'exchSkinInput', 'exchOwnerSteamId', 'exchMinAge', 'exchMaxAge'].forEach((id) => {
        document.getElementById(id)?.addEventListener('input', () => {
          updateActiveFilterSections();
          debounceApplyFilters();
        });
      });

      document.getElementById('exchSearchInput')?.addEventListener('input', debounceApplyFilters);

      [
        'exchItemTypeSelect', 'exchWeaponSelect', 'exchRaritySelect',
        'exchCollectionSelect', 'exchTournamentSelect', 'exchSourceSelect', 'exchSortSelect'
      ].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', () => {
          updateActiveFilterSections();
          loadPage({ resetToFirstPage: true });
        });
      });

      // Quality checkboxes: independent, any combination can be checked at
      // once (buildQueryParams OR's every checked value together).
      document.querySelectorAll('.exch-filter-section[data-filter="quality"] input[type="checkbox"]').forEach((box) => {
        box.addEventListener('change', () => {
          updateActiveFilterSections();
          loadPage({ resetToFirstPage: true });
        });
      });

      document.querySelectorAll('.exch-sticker-slot-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          updateActiveFilterSections();
          loadPage({ resetToFirstPage: true });
        });
      });

      document.querySelector('.exch-reset-btn')?.addEventListener('click', () => {
        document.getElementById('exchSearchInput').value = '';
        document.getElementById('exchItemTypeSelect').value = '';
        document.getElementById('exchWeaponSelect').value = '';
        document.getElementById('exchSkinInput').value = '';
        document.getElementById('exchMinFloat').value = '';
        document.getElementById('exchMaxFloat').value = '';
        document.getElementById('exchPatternSeed').value = '';
        document.querySelectorAll('.exch-filter-section[data-filter="quality"] input[type="checkbox"]').forEach((b) => { b.checked = false; });
        document.getElementById('exchRaritySelect').value = '';
        document.getElementById('exchCollectionSelect').value = '';
        document.getElementById('exchTournamentSelect').value = '';
        document.getElementById('exchSourceSelect').value = '';
        document.getElementById('exchOwnerSteamId').value = '';
        document.getElementById('exchMinAge').value = '';
        document.getElementById('exchMaxAge').value = '';
        document.getElementById('exchSortSelect').value = 'newid';
        document.querySelectorAll('.exch-wear-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-pressed', 'false');
        });
        document.querySelectorAll('.exch-sticker-slot-select').forEach((sel) => { sel.value = ''; });
        // The cleared values above were set programmatically, so no 'change'
        // fired and the styled dropdowns (CSUtil.enhanceSelect) would still
        // be showing the old labels - this re-syncs them without triggering
        // the per-select change handlers (which would each reload the page).
        document.querySelectorAll('.exch-select').forEach((sel) => {
          sel.dispatchEvent(new Event('cs-select-sync'));
        });
        floatSlider?.reset();
        updateActiveFilterSections();
        loadPage({ resetToFirstPage: true });
      });

      // Re-fires the same request that just failed, same as js/csdb.js's
      // identical db-retry-btn - only ever visible when setEmptyState('error')
      // put it there.
      document.getElementById('exchRetryBtn')?.addEventListener('click', () => {
        loadPage();
      });

      const filtersToggle = document.querySelector('.exch-filters-toggle');
      const sidebar = document.getElementById('exchSidebarFilters');
      const backdrop = document.getElementById('exchSidebarBackdrop');
      function openDrawer() {
        sidebar?.classList.add('is-open');
        if (backdrop) backdrop.hidden = false;
        filtersToggle?.setAttribute('aria-expanded', 'true');
      }
      function closeDrawer() {
        sidebar?.classList.remove('is-open');
        if (backdrop) backdrop.hidden = true;
        filtersToggle?.setAttribute('aria-expanded', 'false');
      }
      filtersToggle?.addEventListener('click', () => {
        if (sidebar?.classList.contains('is-open')) closeDrawer(); else openDrawer();
      });
      document.querySelector('.exch-sidebar-close')?.addEventListener('click', closeDrawer);
      backdrop?.addEventListener('click', closeDrawer);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sidebar?.classList.contains('is-open')) closeDrawer();
      });

      document.getElementById('exchGrid')?.addEventListener('click', (e) => {
        const tile = e.target.closest('.exch-tile');
        if (!tile) return;
        const id = Number(tile.dataset.definitionId);
        const item = currentItems.find((i) => i.definitionId === id);
        if (item) openModal(item);
      });

      // Exterior tabs in the owners panel are re-rendered (innerHTML) on
      // every fetch/tab switch, so this is delegated on the document once
      // rather than re-attached per render.
      document.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('.exch-owners-tab');
        if (!tabBtn || !ownersState) return;
        ownersState.activeTab = tabBtn.dataset.tab;
        renderOwnersPanel();
      });

      document.getElementById('exchCloseModal')?.addEventListener('click', closeModal);
      document.getElementById('exchDetailModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'exchDetailModal') closeModal();
      });
      document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('exchDetailModal');
        if (!modal || modal.hidden) return;
        if (e.key === 'Escape') closeModal();
      });

      document.getElementById('exchPrevPage')?.addEventListener('click', () => {
        if (currentPage > 1) { currentPage -= 1; loadPage(); }
      });
      document.getElementById('exchNextPage')?.addEventListener('click', () => {
        const totalPages = Math.max(Math.ceil(totalItems / perPage), 1);
        if (currentPage < totalPages) { currentPage += 1; loadPage(); }
      });
    } catch (e) {
      console.error('Error initialising CSGO Exchange page:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
