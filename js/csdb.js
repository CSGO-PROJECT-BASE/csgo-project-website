// The Skins pages: the filters, the list, and one skin with its owners and
// price history.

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

// --- Server-side data loading -------------------------------------------
// Was: one GET /api/skins?perPage=20000 request on page load, pulling the
// entire ~7.8k-item qualifying catalog into the browser, with every filter/
// sort/page change re-slicing that in-memory array (see this file's git
// history / the prior audit that flagged it as the site's biggest perf
// issue). Now: search/float/rarity/collection/source/age/sticker/pattern/
// owner filtering, sorting, and pagination all happen server-side
// (server/routes/skins.js, server/lib/skinsDb.js) - the browser only ever
// holds the current page's ~10-100 items.

// Item provenance (item_instances.origin) is no longer mapped or labelled
// here. This file used to carry two hand-maintained copies of the game's
// origin vocabulary - a DB-value -> filter-slug map feeding a row field
// nothing ever read, and a DB-value -> label map duplicated again in
// js/exchange.js and twice more server-side. All four are now one list,
// server/lib/itemOrigins.js: the Source dropdown's options come from
// /api/skins/sources, and each item's display label arrives on the response
// as `originLabel`.

let catalogLoadFailed = false;
let currentItems = [];
let totalItems = 0;
let currentPage = 1;
let perPage = 50;
let currentRankOffset = 0;

// Bumped on every loadPage() call - a response is only applied if this
// still matches the value it was fetched under, so a slow response for a
// filter change the user has already moved past can never overwrite a
// newer one that resolved first (belt-and-suspenders with the
// AbortController below, which handles the common case but can't cover
// every timing edge - e.g. a request that was already in the network stack
// past the point abort() can stop it).
let requestSeq = 0;
let inFlightController = null;
let isLoading = false;
// Only shows the loading skeleton if a request is still in flight after
// this long - most page/filter changes resolve well under this on a normal
// connection, so this avoids a skeleton flashing in and immediately being
// replaced by real rows (the "no flashing or jumping layout" requirement).
const SKELETON_DELAY_MS = 150;
let skeletonTimer = null;

let filterDebounceTimer = null;
let lastFocusedBeforeModal = null;

let currentUserProfile = null;
async function loadCurrentUserProfile(){
  try{
    if(!window.CSAuth || !window.CSAuth.getCurrentUser) return;
    currentUserProfile = await window.CSAuth.getCurrentUser();
  }catch(e){
    console.error('Error loading current user profile:', e);
  }
}

function ownerDisplayFor(item){
  if(currentUserProfile && item.ownerId === currentUserProfile.steamId){
    return {name: currentUserProfile.personaName || item.ownerId, avatar: currentUserProfile.avatarUrl};
  }
  return {name: item.ownerName || item.ownerId, avatar: item.ownerAvatar};
}

const CURRENCIES = CSUtil.CURRENCIES;
let currentCurrency = 'USD';
try {
  const saved = localStorage.getItem('cs-currency');
  if (saved && CURRENCIES[saved]) currentCurrency = saved;
} catch (e) {}

function formatPrice(usdAmount){

  if(usdAmount == null) return '—';
  const c = CURRENCIES[currentCurrency] || CURRENCIES.USD;
  const converted = usdAmount * c.rate;
  return c.symbol + converted.toLocaleString(undefined, {minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals});
}

// Reflects CSUtil.fxMeta's freshness onto the small info affordance next to
// the currency picker - called once on load (static/fallback state) and
// again once loadLiveRates() resolves. Kept as a title/tooltip rather than
// always-visible text: the common case (live rates, everything fine) should
// stay quiet, and the `.is-stale` class is the only thing that visually
// stands out, for the uncommon case where it's worth noticing.
function updateCurrencyRatesInfo(){
  const info = document.getElementById('currencyRatesInfo');
  if(!info) return;
  const meta = CSUtil.describeFxMeta(CSUtil.fxMeta);
  info.title = meta.text;
  info.classList.toggle('is-stale', meta.isStale);
}


// Reshapes one /api/skins item (server/routes/skins.js's response shape)
// into what this page's rendering code expects - same field names/shapes
// the old client-side-loaded catalog used, so renderTable/openModal below
// didn't need to change at all.
function shapeItem(it){
  return {
    id: it.itemId,
    weapon: it.weapon,
    name: it.skin,
    collection: it.collection || W('csdb.js.notAvailable', 'N/A'),
    rarity: it.rarity,
    exterior: wearName(it.wear) || '—',
    float: it.float,
    price: it.price,
    img: it.image,
    pattern: it.seed,
    stattrak: it.statTrak,
    souvenir: it.souvenir,
    tournament: it.tournament || null,
    originLabel: it.originLabel || W('csdb.js.unknown', 'Unknown'),
    ownerId: it.owner.steamId,
    ownerName: it.owner.personaName,
    ownerAvatar: it.owner.avatarUrl,
    ageDays: it.acquiredAt ? Math.floor((Date.now()/1000 - it.acquiredAt) / 86400) : null,
    stickers: (it.stickers || []).map(s => ({
      slot: s.slot,
      name: s.name || W('csdb.js.unknownSticker', 'Unknown Sticker'),
      fullName: s.name || W('csdb.js.unknownSticker', 'Unknown Sticker'),
      img: s.image,
      wear: s.wear != null ? Math.round(s.wear * 1000) / 10 : null,
      price: s.price
    }))
  };
}

// Reads every filter control's current value into the query string
// server/routes/skins.js expects. Also doubles as the single source of
// truth for "what filters are currently set", reused both to build the
// fetch URL and to sync the visible browser URL (updateUrlFromFilters).
function buildQueryParams(){
  const params = new URLSearchParams();

  const q = (document.getElementById('searchInput')?.value || '').trim();
  if(q) params.set('search', q);

  const minFloat = parseFloat(document.getElementById('minFloat')?.value ?? 0);
  const maxFloat = parseFloat(document.getElementById('maxFloat')?.value ?? 1);
  if(!isNaN(minFloat) && minFloat > 0) params.set('minFloat', String(minFloat));
  if(!isNaN(maxFloat) && maxFloat < 1) params.set('maxFloat', String(maxFloat));

  if(document.getElementById('statTrak')?.checked) params.set('statTrak', 'true');
  if(document.getElementById('souvenir')?.checked) params.set('souvenir', 'true');
  if(document.getElementById('normal')?.checked) params.set('normal', 'true');

  const patternVal = document.getElementById('patternSeed')?.value;
  if(patternVal) params.set('patternSeed', patternVal);

  const rarity = document.getElementById('raritySelect')?.value;
  if(rarity) params.set('rarity', rarity);

  const itemType = document.getElementById('itemTypeSelect')?.value;
  if(itemType) params.set('itemType', itemType);

  const collection = document.getElementById('collectionSelect')?.value;
  if(collection) params.set('collection', collection);

  const tournamentEventId = document.getElementById('tournamentSelect')?.value;
  if(tournamentEventId) params.set('tournamentEventId', tournamentEventId);

  const source = document.getElementById('sourceSelect')?.value;
  if(source) params.set('source', source);

  const ownerId = (document.getElementById('ownerSteamId')?.value || '').trim();
  if(ownerId) params.set('ownerSteamId', ownerId);

  const minAge = document.getElementById('minAge')?.value;
  if(minAge) params.set('minAge', minAge);
  const maxAge = document.getElementById('maxAge')?.value;
  if(maxAge) params.set('maxAge', maxAge);

  Array.from(document.querySelectorAll('.db-sticker-slot-select')).forEach(sel => {
    if(sel.value) params.set('sticker' + sel.dataset.slot, sel.value);
  });

  const sort = document.getElementById('sortSelectTop')?.value || 'lowfloat';
  if(sort !== 'lowfloat') params.set('sort', sort);

  params.set('page', String(currentPage));
  params.set('perPage', String(perPage));

  return params;
}

// Keeps the address bar in sync with the current filters/page (without
// spamming browser history - replaceState, not pushState, since a filter
// tweak isn't a navigation a user expects Back to step through) so a
// reload or a shared link reproduces the same view. Strips page/perPage
// when they're just the defaults to keep plain/default URLs clean.
function updateUrlFromFilters(params){
  const url = new URL(window.location.href);
  const clean = new URLSearchParams(params);
  if(clean.get('page') === '1') clean.delete('page');
  if(clean.get('perPage') === '50') clean.delete('perPage');
  url.search = clean.toString();
  window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
}

// Hydrates every filter control from the page's own URL on first load, the
// mirror image of updateUrlFromFilters - lets a bookmarked/shared/reloaded
// URL reproduce the same filtered view instead of always starting blank.
function hydrateFiltersFromUrl(){
  const params = new URLSearchParams(window.location.search);
  if(![...params.keys()].length) return;

  const setValue = (id, value) => { const el = document.getElementById(id); if(el && value != null) el.value = value; };
  const setChecked = (id) => { const el = document.getElementById(id); if(el) el.checked = true; };

  if(params.has('search')) setValue('searchInput', params.get('search'));
  if(params.has('minFloat')){ setValue('minFloat', params.get('minFloat')); setValue('minValue', Number(params.get('minFloat')).toFixed(6)); }
  if(params.has('maxFloat')){ setValue('maxFloat', params.get('maxFloat')); setValue('maxValue', Number(params.get('maxFloat')).toFixed(6)); }
  if(params.get('statTrak') === 'true') setChecked('statTrak');
  if(params.get('souvenir') === 'true') setChecked('souvenir');
  if(params.get('normal') === 'true') setChecked('normal');
  if(params.has('patternSeed')) setValue('patternSeed', params.get('patternSeed'));
  if(params.has('rarity')) setValue('raritySelect', params.get('rarity'));
  if(params.has('itemType')) setValue('itemTypeSelect', params.get('itemType'));
  // collectionSelect/sourceSelect/sticker-slot <option>s aren't populated
  // yet at this point (they're filled in after their own API calls resolve
  // later in the init sequence), so setting a value against them here would
  // be a no-op - hydrateDeferredFiltersFromUrl() re-applies just those three
  // once their options actually exist.
  if(params.has('ownerSteamId')) setValue('ownerSteamId', params.get('ownerSteamId'));
  if(params.has('minAge')) setValue('minAge', params.get('minAge'));
  if(params.has('maxAge')) setValue('maxAge', params.get('maxAge'));
  if(params.has('sort')) setValue('sortSelectTop', params.get('sort'));

  if(params.has('page')){
    const p = parseInt(params.get('page'));
    if(Number.isFinite(p) && p > 0) currentPage = p;
  }
  if(params.has('perPage')){
    const pp = parseInt(params.get('perPage'));
    if(Number.isFinite(pp) && pp > 0) perPage = pp;
  }
}

// Re-applies whichever URL params depend on <select> options that aren't
// populated until after their own API calls resolve (collection, source,
// sticker names) - called once those options exist.
function hydrateDeferredFiltersFromUrl(){
  const params = new URLSearchParams(window.location.search);
  const setIfPresent = (id, key) => {
    if(!params.has(key)) return;
    const el = document.getElementById(id);
    if(el) el.value = params.get(key);
  };
  setIfPresent('collectionSelect', 'collection');
  setIfPresent('tournamentSelect', 'tournamentEventId');
  // Source is guarded rather than assigned blind: a bookmark or saved
  // filter from before the minting migration can still name a retired
  // source (?source=container), which no longer exists as an option. The
  // assignment is skipped so the select stays on "Any", and since
  // buildQueryParams reads the element (not the URL), the stale value is
  // never sent to the API and drops out of the address bar on the next
  // filter change - ignored, not an error, matching what the server does
  // with an unrecognized source.
  const sourceSelect = document.getElementById('sourceSelect');
  if(sourceSelect && params.has('source')){
    const requested = params.get('source');
    if(Array.from(sourceSelect.options).some(opt => opt.value === requested)) sourceSelect.value = requested;
  }
  // The sticker-slot selects have no id (only a shared class + data-slot),
  // so they're addressed directly rather than through setIfPresent's
  // getElementById lookup.
  document.querySelectorAll('.db-sticker-slot-select').forEach(sel => {
    const key = 'sticker' + sel.dataset.slot;
    if(params.has(key)) sel.value = params.get(key);
  });
}

function setLoadingState(loading){
  isLoading = loading;
  const prevPageBtn = document.getElementById('prevPage');
  const nextPageBtn = document.getElementById('nextPage');
  const totalPages = Math.max(Math.ceil(totalItems / perPage), 1);
  if(prevPageBtn) prevPageBtn.disabled = loading || currentPage <= 1;
  if(nextPageBtn) nextPageBtn.disabled = loading || currentPage >= totalPages;
}

// Fetches the current filter/page/sort state from the server, guarding
// against three separate race conditions a debounced, user-driven filter
// UI is exposed to:
//  1. An in-flight request is cancelled outright (AbortController) the
//     moment a newer one starts, instead of racing to the finish.
//  2. requestSeq additionally guards the (rare, but real) window where an
//     already-inflight request can't be aborted in time - its response is
//     just dropped if a newer request has since started.
//  3. Duplicate requests: callers debounce free-text input themselves
//     (search/owner/age/float-range), and every other control only fires
//     loadPage() once per discrete user action (a select's change event,
//     a checkbox click), so there's no path that fires the same request
//     twice in a row.
async function loadPage(opts){
  opts = opts || {};
  if(opts.resetToFirstPage) currentPage = 1;

  const params = buildQueryParams();
  const mySeq = ++requestSeq;

  if(inFlightController) inFlightController.abort();
  inFlightController = new AbortController();

  clearTimeout(skeletonTimer);
  skeletonTimer = setTimeout(() => {
    if(mySeq === requestSeq) renderSkeletonRows(Math.min(perPage, 12));
  }, SKELETON_DELAY_MS);
  setLoadingState(true);

  try{
    const res = await fetch('/api/skins?' + params.toString(), {
      credentials: 'same-origin',
      signal: inFlightController.signal
    });
    if(mySeq !== requestSeq) return;
    if(!res.ok) throw new Error('GET /api/skins failed with status ' + res.status);
    const body = await res.json();
    if(mySeq !== requestSeq) return;

    clearTimeout(skeletonTimer);
    catalogLoadFailed = false;
    currentItems = (body.items || []).map(shapeItem);
    totalItems = body.total || 0;
    currentPage = body.page || currentPage;
    perPage = body.perPage || perPage;
    currentRankOffset = body.rankOffset || 0;

    renderTable(currentItems, currentRankOffset);
    updatePaginationUi();
    showSortNote(params.get('sort'), body);
    updateUrlFromFilters(params);
  }catch(e){
    if(e.name === 'AbortError') return; // superseded by a newer request - expected, not an error
    if(mySeq !== requestSeq) return;
    clearTimeout(skeletonTimer);
    console.error('Error loading skins from /api/skins:', e);
    catalogLoadFailed = true;
    currentItems = [];
    totalItems = 0;
    renderTable([], 0);
    updatePaginationUi();
    showSortNote(null, {});
    if(window.CSUtil) CSUtil.showToast(W('csdb.js.loadFailedToast', 'Could not load the skins database - please try again.'), 'error');
  }finally{
    if(mySeq === requestSeq) setLoadingState(false);
  }
}

// Says why a price sort was not done. The server shows the newest first instead.
function showSortNote(sort, body){
  const note = document.getElementById('sortNote');
  if(!note) return;
  const byPrice = sort === 'highvalue' || sort === 'lowvalue';
  let words = '';
  if(byPrice && body.valueSortLimit){
    words = W('csdb.js.sortNote.tooMany', 'Too many skins to sort by price. Add a filter, such as a collection or a search, to get under {limit}. The newest are shown first for now.',
      { limit: Number(body.valueSortLimit).toLocaleString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined) });
  }else if(byPrice && body.pricesUnavailable){
    words = W('csdb.js.sortNote.noPrices', 'Prices are not available right now, so the newest are first.');
  }
  note.textContent = words;
  note.hidden = !words;
}

function debounceLoadPage(){
  clearTimeout(filterDebounceTimer);
  // A real network request per keystroke would be wasteful and could still
  // arrive out of order without the guards in loadPage() above - 350ms
  // covers a normal typing cadence without feeling laggy once it does fire.
  filterDebounceTimer = setTimeout(() => loadPage({resetToFirstPage: true}), 350);
}

const WEAR_BANDS = [
  {max: 0.07, abbr: 'FN'},
  {max: 0.15, abbr: 'MW'},
  {max: 0.38, abbr: 'FT'},
  {max: 0.45, abbr: 'WW'},
  {max: 1, abbr: 'BS'}
];
// The launcher's bands: the upper edge belongs to the next band (a float of
// exactly 0.07 is Minimal Wear), as in the launcher's wear_name_for_float.
function wearAbbr(float){
  return (WEAR_BANDS.find(b => float < b.max) || WEAR_BANDS[WEAR_BANDS.length - 1]).abbr;
}

function setWearRange(min, max){
  const minFloatInput = document.getElementById('minFloat');
  const maxFloatInput = document.getElementById('maxFloat');
  const minValue = document.getElementById('minValue');
  const maxValue = document.getElementById('maxValue');
  if(minFloatInput) minFloatInput.value = min;
  if(maxFloatInput) maxFloatInput.value = max;
  if(minValue) minValue.value = min.toFixed(6);
  if(maxValue) maxValue.value = max.toFixed(6);
}

// Styled dropdowns for the filter <select>s. The implementation moved to
// CSUtil.enhanceSelect (js/util.js) when the CSGO Exchange (js/exchange.js)
// needed the same dropdowns - this page had the only copy.
const enhanceSelect = window.CSUtil.enhanceSelect;

// Shown in #tableBody while a page/filter request is in flight (loadPage
// above) - one skeleton <tr> per visible page-size row, reusing the shared
// .skeleton shimmer from components.css.
function renderSkeletonRows(count){
  const tableBody = document.getElementById('tableBody');
  if(!tableBody) return;
  const row = `
    <tr class="db-skeleton-row" aria-hidden="true">
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--rank"></span></td>
      <td>
        <div class="db-table-skin">
          <span class="skeleton db-skeleton-swatch"></span>
          <div class="db-table-name">
            <span class="skeleton db-skeleton-bar db-skeleton-bar--weapon"></span>
            <span class="skeleton db-skeleton-bar db-skeleton-bar--name"></span>
          </div>
        </div>
      </td>
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--float"></span></td>
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--seed"></span></td>
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--price"></span></td>
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--applied"></span></td>
      <td><span class="skeleton db-skeleton-avatar"></span></td>
      <td><span class="skeleton db-skeleton-bar db-skeleton-bar--action"></span></td>
    </tr>
  `;
  tableBody.innerHTML = row.repeat(count);
  const resultsLabel = document.getElementById('resultsLabel');
  if(resultsLabel) resultsLabel.textContent = W('csdb.js.results.loading', 'Loading results…');
}

// Draws the list.
function renderTable(list, rankOffset){
  try{
    const tableBody = document.getElementById('tableBody');
    if(!tableBody) return;
    tableBody.innerHTML = '';

    if(list.length === 0){
      // A failed fetch also leaves list empty, which used to fall through
      // to this exact same "No results found" copy - indistinguishable
      // from a genuine zero-match search, and looking like the page is
      // just permanently broken with no explanation once the load-failure
      // toast fades.
      const emptyMarkup = catalogLoadFailed
        ? '<span class="empty-state-title">' + W('csdb.js.empty.loadFailedTitle', 'Could not load the skins database') + '</span><span class="empty-state-body">' + W('csdb.js.empty.loadFailedBody', 'Something went wrong fetching results - please try again.') + '</span><button type="button" class="btn btn--secondary btn--sm db-retry-btn">' + W('csdb.js.retry', 'Retry') + '</button>'
        : '<span class="empty-state-title">' + W('csdb.js.empty.noResultsTitle', 'No results found') + '</span><span class="empty-state-body">' + W('csdb.js.empty.noResultsBody', 'Try adjusting your filters or search terms.') + '</span>';
      tableBody.innerHTML = '<tr><td colspan="8"><div class="empty-state">' + emptyMarkup + '</div></td></tr>';
      return;
    }

    list.forEach((item, idx)=>{
      const rank = rankOffset + idx + 1;
      const tr = document.createElement('tr');
      tr.style.setProperty('--rarity-color', rarityColor(item.rarity));
      if(rank === 1) tr.classList.add('db-row-top');

      const slots = [0, 1, 2, 3, 4].map(i => {

        const s = item.stickers && item.stickers.find(st => st.slot === i);
        const stickerLabel = s ? CSUtil.escapeHtml(s.fullName || s.name) : '';
        const stickerImg = s ? CSUtil.escapeHtml(s.img || '') : '';
        return s
          ? `<div class="db-table-applied-badge" tabindex="0" data-sticker-name="${stickerLabel}" data-sticker-wear="${s.wear != null ? CSUtil.escapeHtml(s.wear) : ''}" data-sticker-price="${s.price != null ? CSUtil.escapeHtml(s.price) : ''}" data-sticker-slot="${i + 1}" data-sticker-img="${stickerImg}">${stickerBadgeMedia(stickerImg, stickerLabel)}</div>`
          : `<div class="db-table-applied-badge db-table-applied-badge--empty" aria-hidden="true"></div>`;
      }).join('');

      const weaponName = CSUtil.escapeHtml(item.weapon);
      const itemName = CSUtil.escapeHtml(item.name);
      const fullName = weaponName + ' | ' + itemName;
      const weaponDisplay = item.stattrak
        ? `<span class="db-stattrak-badge">StatTrak™</span> ${weaponName}`
        : item.souvenir
          ? `<span class="db-souvenir-badge">${W('csdb.js.souvenir', 'Souvenir')}</span> ${weaponName}`
          : `★ ${weaponName}`;

      const owner = ownerDisplayFor(item);

      tr.innerHTML = `
        <td><span class="db-rank-num num">#${rank}</span></td>
        <td>
          <div class="db-table-skin">
            <div class="db-item-swatch" tabindex="0" role="button" aria-label="${W('csdb.js.inspectItem', 'Inspect {name}', { name: fullName })}" data-item-id="${CSUtil.escapeHtml(item.id)}" data-item-img="${CSUtil.escapeHtml(item.img || '')}" data-item-name="${fullName}">
              ${item.img
                ? `<img src="${CSUtil.escapeHtml(item.img)}" alt="${fullName}" loading="lazy">`
                : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>'}
            </div>
            <div class="db-table-name">
              <div class="db-table-weapon">${weaponDisplay}</div>
              <div class="db-table-weapon">${itemName}</div>
            </div>
          </div>
        </td>
        <td>
          <div class="db-table-float-wrap">
            <div>
              <div class="db-table-float num">${item.float.toFixed(13).slice(0, 7)}<span class="db-float-rest">${item.float.toFixed(13).slice(7)}</span></div>
              <div class="db-float-bar"><span class="db-float-bar-marker"></span></div>
            </div>
            <div class="db-table-float-label">${wearAbbr(item.float)}</div>
          </div>
        </td>
        <td class="db-table-seed num">${CSUtil.escapeHtml(item.pattern)}</td>
        <td class="db-table-price num">${formatPrice(item.price)}</td>
        <td>
          <div class="db-table-applied">
            ${slots}
          </div>
        </td>
        <td>
          <div class="db-table-owner">
            <a href="/pages/player.html?steamId=${encodeURIComponent(item.ownerId)}" data-owner-name="${CSUtil.escapeHtml(owner.name)}" data-owner-source="${CSUtil.escapeHtml(item.originLabel)}" class="db-owner-avatar">
              ${CSUtil.avatarImgMarkup(owner.avatar, owner.name, 'loading="lazy"')}
            </a>
          </div>
        </td>
        <td>
          <div class="db-table-actions">
            <button class="db-table-icon-btn" data-id="${item.id}" data-action="view" type="button" title="${W('csdb.js.inspect', 'Inspect')}" aria-label="${W('csdb.js.inspectItem', 'Inspect {name}', { name: fullName })}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg></button>
          </div>
        </td>
      `;
      // Set via the CSSOM rather than a template-string style="" attribute
      // (same reasoning throughout this pass - see server/index.js's CSP
      // comment) - direct property/setProperty assignment isn't restricted
      // by style-src the way an inline style attribute is.
      const floatMarker = tr.querySelector('.db-float-bar-marker');
      if (floatMarker) floatMarker.style.left = (item.float * 100).toFixed(2) + '%';
      tableBody.appendChild(tr);
    });
  }catch(e){
    console.error('Error rendering table:', e);
  }
}

// Sets the "Showing X-Y of Z results" label and the Prev/Next button
// disabled state from the server's own totals - split out from renderTable
// (which only draws rows now) so a loading/error state can update these
// independently of whether there's a row list to draw.
function updatePaginationUi(){
  const resultsLabel = document.getElementById('resultsLabel');
  if(resultsLabel){
    const start = totalItems ? currentRankOffset + 1 : 0;
    const end = currentRankOffset + currentItems.length;
    resultsLabel.textContent = totalItems
      ? (totalItems === 1
        ? W('csdb.js.results.showingOne', 'Showing 1 of 1 result')
        : W('csdb.js.results.showing', 'Showing {start}-{end} of {total} results', { start: start, end: end, total: totalItems }))
      : (catalogLoadFailed ? W('csdb.js.results.loadFailed', 'Could not load results') : W('csdb.js.results.none', 'Showing 0 results'));
  }
  const totalPages = Math.max(Math.ceil(totalItems / perPage), 1);
  const prevPageBtn = document.getElementById('prevPage');
  const nextPageBtn = document.getElementById('nextPage');
  if(prevPageBtn) prevPageBtn.disabled = currentPage <= 1;
  if(nextPageBtn) nextPageBtn.disabled = currentPage >= totalPages;
}

// Reads every filter control and marks which sidebar sections have a
// non-default value set, so the sidebar can show at a glance which
// categories are filtering the results without opening each one. Purely
// cosmetic (doesn't touch the query itself) so it can run independently of
// the actual fetch.
function updateActiveFilterSections(){
  const minFloat = parseFloat(document.getElementById('minFloat')?.value ?? 0);
  const maxFloat = parseFloat(document.getElementById('maxFloat')?.value ?? 1);
  const st = document.getElementById('statTrak')?.checked ?? false;
  const sv = document.getElementById('souvenir')?.checked ?? false;
  const normalOnly = document.getElementById('normal')?.checked ?? false;
  const pattern = document.getElementById('patternSeed')?.value;
  const rarity = document.getElementById('raritySelect')?.value || '';
  const itemType = document.getElementById('itemTypeSelect')?.value || '';
  const collection = document.getElementById('collectionSelect')?.value || '';
  const tournamentEventId = document.getElementById('tournamentSelect')?.value || '';
  const source = document.getElementById('sourceSelect')?.value || '';
  const ownerId = (document.getElementById('ownerSteamId')?.value || '').trim();
  const minAge = document.getElementById('minAge')?.value;
  const maxAge = document.getElementById('maxAge')?.value;
  const stickerSlotsActive = Array.from(document.querySelectorAll('.db-sticker-slot-select')).some(sel => sel.value);

  const activeSections = {
    itemType: Boolean(itemType),
    wear: minFloat !== 0 || maxFloat !== 1,
    special: st || sv || normalOnly,
    pattern: Boolean(pattern),
    stickers: stickerSlotsActive,
    rarity: Boolean(rarity),
    collection: Boolean(collection),
    tournament: Boolean(tournamentEventId),
    source: Boolean(source) || Boolean(ownerId),
    age: Boolean(minAge) || Boolean(maxAge)
  };
  Object.keys(activeSections).forEach(function (key) {
    const section = document.querySelector('.db-filter-section[data-filter="' + key + '"]');
    if (section) section.classList.toggle('is-active', activeSections[key]);
  });
}

// The single entry point every filter control funnels through - updates
// the sidebar's active-section indicators and kicks off a fresh, first-page
// server request.
function applyFilters(){
  try{
    updateActiveFilterSections();
    loadPage({resetToFirstPage: true});
  }catch(e){
    console.error('Error applying filters:', e);
  }
}
function debounceApplyFilters(){
  updateActiveFilterSections();
  debounceLoadPage();
}

document.addEventListener('DOMContentLoaded', async ()=>{
  hydrateFiltersFromUrl();
  renderSkeletonRows(8);
  try{
    const [, collectionsResult, stickersResult, tournamentsResult, sourcesResult] = await Promise.all([
      loadCurrentUserProfile(),
      fetch('/api/skins/collections', {credentials: 'same-origin'}).then(r => r.ok ? r.json() : {collections: []}).catch(() => ({collections: []})),
      fetch('/api/skins/stickers', {credentials: 'same-origin'}).then(r => r.ok ? r.json() : {stickers: []}).catch(() => ({stickers: []})),
      fetch('/api/skins/tournaments', {credentials: 'same-origin'}).then(r => r.ok ? r.json() : {tournaments: []}).catch(() => ({tournaments: []})),
      fetch('/api/skins/sources', {credentials: 'same-origin'}).then(r => r.ok ? r.json() : {sources: []}).catch(() => ({sources: []}))
    ]);

    const collectionSelect = document.getElementById('collectionSelect');
    if(collectionSelect){
      (collectionsResult.collections || []).forEach(c => {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        collectionSelect.appendChild(opt);
      });
    }

    const tournamentSelect = document.getElementById('tournamentSelect');
    if(tournamentSelect){
      (tournamentsResult.tournaments || []).forEach(t => {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.name;
        tournamentSelect.appendChild(opt);
      });
    }

    // Source options come from the server (server/lib/itemOrigins.js via
    // /api/skins/sources) rather than being hardcoded here or in
    // views/pages/csdb.ejs, so the only sources ever offered are ones the
    // API will actually accept - a source retired by a game-side migration
    // can't linger as an option that returns an empty page.
    const sourceSelect = document.getElementById('sourceSelect');
    if(sourceSelect){
      (sourcesResult.sources || []).forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.value;
        opt.textContent = s.label;
        sourceSelect.appendChild(opt);
      });
    }

    const stickerNames = stickersResult.stickers || [];
    document.querySelectorAll('.db-sticker-slot-select').forEach(sel => {
      stickerNames.forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        sel.appendChild(opt);
      });
    });

    // Now that collection/source/sticker <option>s actually exist, apply
    // whatever the URL specified for them (hydrateFiltersFromUrl already
    // handled every other control before the first paint).
    hydrateDeferredFiltersFromUrl();

    enhanceSelect(document.getElementById('sortSelectTop'));
    enhanceSelect(document.getElementById('raritySelect'), {
      colorClass: v => v ? `cs-rarity-opt--${v}` : null
    });
    enhanceSelect(document.getElementById('itemTypeSelect'));
    enhanceSelect(collectionSelect);
    enhanceSelect(tournamentSelect);
    enhanceSelect(sourceSelect);
    document.querySelectorAll('.db-sticker-slot-select').forEach(el => enhanceSelect(el));

    updateActiveFilterSections();
    loadPage();

    document.querySelectorAll('.db-filter-header').forEach(btn=>{
      btn.addEventListener('click', ()=>{
        try{
          const sectionId = btn.dataset.section;
          const content = document.getElementById(sectionId);
          if(content){
            const isNowShown = !content.classList.contains('show');
            content.classList.toggle('show');
            btn.setAttribute('aria-expanded', isNowShown);
          }
        }catch(e){
          console.error('Error toggling filter:', e);
        }
      });
    });

    const minFloatInput = document.getElementById('minFloat');
    const maxFloatInput = document.getElementById('maxFloat');
    const minValue = document.getElementById('minValue');
    const maxValue = document.getElementById('maxValue');
    const wearRangeError = document.getElementById('wearRangeError');

    // #minFloat/#maxFloat are two overlapping native range inputs with a
    // static z-index each (css/csdb.css) - when their handles land close
    // together, whichever is on top eats all pointer/keyboard input for
    // both, making the other's handle impossible to grab. Bringing whichever
    // one the user actually starts interacting with to the front (a
    // pointerdown on its track, or keyboard focus landing on it) fixes that
    // without needing to guess a "closer to which end" heuristic that can
    // get it wrong when both handles sit on the same side of the range.
    function raiseSlider(target) {
      if(!minFloatInput || !maxFloatInput) return;
      minFloatInput.style.zIndex = target === minFloatInput ? '5' : '3';
      maxFloatInput.style.zIndex = target === maxFloatInput ? '5' : '3';
    }
    if(minFloatInput && maxFloatInput) {
      minFloatInput.addEventListener('pointerdown', ()=>raiseSlider(minFloatInput));
      maxFloatInput.addEventListener('pointerdown', ()=>raiseSlider(maxFloatInput));
      minFloatInput.addEventListener('focus', ()=>raiseSlider(minFloatInput));
      maxFloatInput.addEventListener('focus', ()=>raiseSlider(maxFloatInput));
    }

    const validateWearRange = () => {
      if(!minValue || !maxValue || !wearRangeError) return true;
      const min = parseFloat(minValue.value);
      const max = parseFloat(maxValue.value);
      const invalid = !isNaN(min) && !isNaN(max) && min > max;
      wearRangeError.hidden = !invalid;
      minValue.closest('.db-slider-values')?.classList.toggle('field--error', invalid);
      return !invalid;
    };

    const updateMinDisplay = () => {
      if(minValue && minFloatInput) {
        minValue.value = parseFloat(minFloatInput.value).toFixed(6);
      }
      validateWearRange();
      debounceApplyFilters();
    };

    const updateMaxDisplay = () => {
      if(maxValue && maxFloatInput) {
        maxValue.value = parseFloat(maxFloatInput.value).toFixed(6);
      }
      validateWearRange();
      debounceApplyFilters();
    };

    if(minFloatInput) {
      minFloatInput.addEventListener('input', updateMinDisplay);
      minFloatInput.addEventListener('change', updateMinDisplay);
    }

    if(maxFloatInput) {
      maxFloatInput.addEventListener('input', updateMaxDisplay);
      maxFloatInput.addEventListener('change', updateMaxDisplay);
    }

    if(minValue && minFloatInput) {
      minValue.addEventListener('input', ()=>{
        const val = parseFloat(minValue.value);
        if(validateWearRange() && !isNaN(val) && val >= 0 && val <= 1) {
          minFloatInput.value = val;
          debounceApplyFilters();
        }
      });
      minValue.addEventListener('change', ()=>{
        const val = parseFloat(minValue.value);
        if(validateWearRange() && !isNaN(val) && val >= 0 && val <= 1) {
          minFloatInput.value = val;
          debounceApplyFilters();
        }
      });
    }

    if(maxValue && maxFloatInput) {
      maxValue.addEventListener('input', ()=>{
        const val = parseFloat(maxValue.value);
        if(validateWearRange() && !isNaN(val) && val >= 0 && val <= 1) {
          maxFloatInput.value = val;
          debounceApplyFilters();
        }
      });
      maxValue.addEventListener('change', ()=>{
        const val = parseFloat(maxValue.value);
        if(validateWearRange() && !isNaN(val) && val >= 0 && val <= 1) {
          maxFloatInput.value = val;
          debounceApplyFilters();
        }
      });
    }

    document.querySelectorAll('.db-wear-btn').forEach((btn)=>{
      btn.addEventListener('click', ()=>{
        try{
          const wasActive = btn.classList.contains('active');
          document.querySelectorAll('.db-wear-btn').forEach(b=>b.classList.remove('active'));

          if(wasActive){
            setWearRange(0, 1);
          } else {
            btn.classList.add('active');
            setWearRange(parseFloat(btn.dataset.min), parseFloat(btn.dataset.max));
          }
          applyFilters();
        }catch(e){
          console.error('Error setting wear preset:', e);
        }
      });
    });

    const searchInput = document.getElementById('searchInput');

    if(searchInput){
      searchInput.addEventListener('keyup', e=>{
        if(e.key === 'Enter') applyFilters();
        else debounceApplyFilters();
      });

      // The '/' hint next to the search input (views/pages/csdb.ejs's
      // .db-search-hint) advertises "press / to focus" - actually wire it
      // up. Skip when the user is already typing somewhere (input/textarea/
      // contenteditable) so the key doesn't hijack real text entry.
      document.addEventListener('keydown', e=>{
        if(e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
        const active = document.activeElement;
        if(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      });
    }

    ['sortSelectTop','statTrak','souvenir','normal','patternSeed','raritySelect','itemTypeSelect','collectionSelect','tournamentSelect','sourceSelect'].forEach(id=>{
      const el = document.getElementById(id);
      if(!el) return;
      el.addEventListener('change', applyFilters);

    });

    ['ownerSteamId','minAge','maxAge'].forEach(id=>{
      const el = document.getElementById(id);
      if(!el) return;
      el.addEventListener('input', debounceApplyFilters);
    });

    document.querySelectorAll('.db-sticker-slot-select').forEach(el=>{
      el.addEventListener('change', applyFilters);
    });

    const perPageSelect = document.getElementById('perPageSelect');
    if(perPageSelect){
      perPageSelect.value = String(perPage);
      perPageSelect.addEventListener('change', ()=>{
        perPage = parseInt(perPageSelect.value) || 50;
        loadPage({resetToFirstPage: true});
      });
      // Same styled listbox as every other filter dropdown on this page
      // (enhanceSelect() dispatches a real 'change' on the underlying
      // select, so the listener above keeps working untouched) - these two
      // were the only selects left rendering as the browser's own unstyled
      // native popup.
      enhanceSelect(perPageSelect);
    }

    const currencySelect = document.getElementById('currencySelect');
    if(currencySelect){
      currencySelect.value = currentCurrency;
      currencySelect.addEventListener('change', ()=>{
        currentCurrency = CURRENCIES[currencySelect.value] ? currencySelect.value : 'USD';
        try { localStorage.setItem('cs-currency', currentCurrency); } catch(e){}
        // Prices are already in currentItems (the current page's items) -
        // this is a pure re-render, not a new request.
        renderTable(currentItems, currentRankOffset);
      });
      enhanceSelect(currencySelect);
    }
    updateCurrencyRatesInfo();
    // Live rates (server/lib/fxRates.js) land after this first render -
    // CURRENCIES is mutated in place by loadLiveRates(), so re-rendering
    // afterward picks up the real numbers without a second fetch of the
    // items themselves.
    CSUtil.loadLiveRates().then(()=>{
      updateCurrencyRatesInfo();
      if(currentCurrency !== 'USD') renderTable(currentItems, currentRankOffset);
    });

    const prevPageBtn = document.getElementById('prevPage');
    const nextPageBtn = document.getElementById('nextPage');

    if(prevPageBtn) prevPageBtn.addEventListener('click', ()=>{
      if(isLoading || currentPage <= 1) return;
      currentPage--;
      loadPage();
      window.scrollTo({top: 0, behavior: 'smooth'});
    });

    if(nextPageBtn) nextPageBtn.addEventListener('click', ()=>{
      const totalPages = Math.max(Math.ceil(totalItems / perPage), 1);
      if(isLoading || currentPage >= totalPages) return;
      currentPage++;
      loadPage();
      window.scrollTo({top: 0, behavior: 'smooth'});
    });

    const resetBtn = document.querySelector('.db-reset-btn');
    if(resetBtn){
      resetBtn.addEventListener('click', ()=>{
        try{
          const searchEl = document.getElementById('searchInput');
          if(searchEl) searchEl.value = '';

          if(minFloatInput) minFloatInput.value = 0;
          if(maxFloatInput) maxFloatInput.value = 1;
          if(minValue) minValue.value = '0.000000';
          if(maxValue) maxValue.value = '1.000000';

          ['statTrak','souvenir','normal'].forEach(id=>{
            const el = document.getElementById(id);
            if(el) el.checked = false;
          });

          document.getElementById('patternSeed') && (document.getElementById('patternSeed').value = '');
          document.getElementById('ownerSteamId') && (document.getElementById('ownerSteamId').value = '');
          document.getElementById('minAge') && (document.getElementById('minAge').value = '');
          document.getElementById('maxAge') && (document.getElementById('maxAge').value = '');

          ['sortSelectTop','raritySelect','itemTypeSelect','collectionSelect','tournamentSelect','sourceSelect'].forEach(id=>{
            const el = document.getElementById(id);
            if(!el) return;
            el.value = id === 'sortSelectTop' ? 'lowfloat' : '';
            el.dispatchEvent(new Event('change', {bubbles: true}));
          });

          document.querySelectorAll('.db-sticker-slot-select').forEach(el=>{
            el.value = '';
            el.dispatchEvent(new Event('change', {bubbles: true}));
          });

          document.querySelectorAll('.db-wear-btn').forEach(b=>b.classList.remove('active'));

          const wearError = document.getElementById('wearRangeError');
          if(wearError) wearError.hidden = true;

          applyFilters();
        }catch(e){
          console.error('Error resetting filters:', e);
        }
      });
    }

    const filtersToggle = document.querySelector('.db-filters-toggle');
    const dbSidebar = document.getElementById('dbSidebarFilters');
    const sidebarBackdrop = document.getElementById('dbSidebarBackdrop');
    function openFilterDrawer(){
      if(!dbSidebar) return;
      dbSidebar.classList.add('is-open');
      if(sidebarBackdrop) sidebarBackdrop.hidden = false;
      if(filtersToggle) filtersToggle.setAttribute('aria-expanded', 'true');
    }
    function closeFilterDrawer(){
      if(!dbSidebar) return;
      dbSidebar.classList.remove('is-open');
      if(sidebarBackdrop) sidebarBackdrop.hidden = true;
      if(filtersToggle) filtersToggle.setAttribute('aria-expanded', 'false');
    }
    if(filtersToggle){
      filtersToggle.addEventListener('click', ()=>{
        if(dbSidebar && dbSidebar.classList.contains('is-open')) closeFilterDrawer();
        else openFilterDrawer();
      });
    }
    const sidebarCloseBtn = document.querySelector('.db-sidebar-close');
    if(sidebarCloseBtn) sidebarCloseBtn.addEventListener('click', closeFilterDrawer);
    if(sidebarBackdrop) sidebarBackdrop.addEventListener('click', closeFilterDrawer);
    document.addEventListener('keydown', e=>{
      if(e.key === 'Escape' && dbSidebar && dbSidebar.classList.contains('is-open')) closeFilterDrawer();
    });

    const table = document.getElementById('dbTable');
    if(table){
      table.addEventListener('click', e=>{
        try{
          const btn = e.target.closest('.db-table-icon-btn');
          if(btn){
            const id = parseInt(btn.dataset.id);
            const action = btn.dataset.action;
            const item = currentItems.find(x=>x.id === id);
            if(action === 'view' && item) openModal(item);
            return;
          }
          // The swatch already looked clickable (hover tint) but did
          // nothing on click - only the separate Inspect icon button
          // opened the detail modal. Clicking (or Enter/Space-activating,
          // see the keydown listener below) the swatch now opens the same
          // modal, matching what its hover/focus affordance implies.
          const swatch = e.target.closest('.db-item-swatch');
          if(swatch){
            const id = parseInt(swatch.dataset.itemId);
            const item = currentItems.find(x=>x.id === id);
            if(item) openModal(item);
            return;
          }
          // Retry button inside the "Could not load the skins database"
          // empty state (renderTable) - re-fires the same request that
          // just failed rather than requiring a full page reload.
          if(e.target.closest('.db-retry-btn')){
            loadPage();
          }
        }catch(e2){
          console.error('Error handling table click:', e2);
        }
      });
      table.addEventListener('keydown', e=>{
        if(e.key !== 'Enter' && e.key !== ' ') return;
        const swatch = e.target.closest('.db-item-swatch');
        if(!swatch) return;
        e.preventDefault();
        swatch.click();
      });
    }

    const stickerTooltip = document.createElement('div');
    stickerTooltip.className = 'db-sticker-tooltip';
    stickerTooltip.setAttribute('role', 'tooltip');
    stickerTooltip.hidden = true;
    document.body.appendChild(stickerTooltip);

    function showStickerTooltip(badge){
      // badge.dataset.* was HTML-escaped once when it was written as a
      // data-* attribute (see the sticker badge markup above) - reading it
      // back via .dataset HTML-DECODES it, so it has to be escaped again
      // before going into innerHTML, same as showOwnerTooltip below already
      // does for its own dataset reads.
      const name = badge.dataset.stickerName ? CSUtil.escapeHtml(badge.dataset.stickerName) : '';
      if(!name) return;
      const wear = badge.dataset.stickerWear;
      const price = badge.dataset.stickerPrice;
      const slot = badge.dataset.stickerSlot;
      const img = badge.dataset.stickerImg ? CSUtil.escapeHtml(badge.dataset.stickerImg) : '';
      const media = img
        ? `<img class="db-sticker-tooltip-img" src="${img}" alt="">`
        : stickerBadgeMedia('', '', 'db-sticker-tooltip-img');
      stickerTooltip.innerHTML = `
        ${media}
        <div class="db-sticker-tooltip-body">
          <p class="db-sticker-tooltip-name">${name}</p>
          <p class="db-sticker-tooltip-meta">${W('csdb.js.sticker.wear', 'Wear: {value}', { value: wear !== '' ? CSUtil.escapeHtml(wear) + '%' : '—' })}</p>
          <p class="db-sticker-tooltip-price">${price !== '' ? formatPrice(Number(price)) : '—'}</p>
        </div>
        <span class="db-sticker-tooltip-slot">${W('csdb.js.sticker.slot', 'Slot {n}', { n: CSUtil.escapeHtml(slot) })}</span>
      `;
      stickerTooltip.hidden = false;
      stickerTooltip.classList.remove('is-visible', 'is-below');
      const r = badge.getBoundingClientRect();
      const tipRect = stickerTooltip.getBoundingClientRect();
      let left = r.left + r.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = r.top - tipRect.height - 10;
      if(top < 8){

        top = r.bottom + 10;
        stickerTooltip.classList.add('is-below');
      }
      stickerTooltip.style.left = `${left}px`;
      stickerTooltip.style.top = `${top}px`;

      const arrowLeft = Math.max(10, Math.min(r.left + r.width / 2 - left, tipRect.width - 10));
      stickerTooltip.style.setProperty('--arrow-left', `${arrowLeft}px`);
      requestAnimationFrame(()=> stickerTooltip.classList.add('is-visible'));
    }

    function hideStickerTooltip(){
      stickerTooltip.classList.remove('is-visible');
      stickerTooltip.hidden = true;
    }

    // Delegated on document (not just `table`) so the same hover/focus
    // tooltip works on any matching badge anywhere on the page - including
    // the ones rendered inside the item detail modal (openModal below),
    // not just the table rows.
    document.addEventListener('mouseover', e=>{
      const badge = e.target.closest('.db-table-applied-badge:not(.db-table-applied-badge--empty)');
      if(badge) showStickerTooltip(badge);
    });
    document.addEventListener('mouseout', e=>{
      const badge = e.target.closest('.db-table-applied-badge:not(.db-table-applied-badge--empty)');
      if(badge && !badge.contains(e.relatedTarget)) hideStickerTooltip();
    });
    document.addEventListener('focusin', e=>{
      const badge = e.target.closest('.db-table-applied-badge:not(.db-table-applied-badge--empty)');
      if(badge) showStickerTooltip(badge);
    });
    document.addEventListener('focusout', e=>{
      const badge = e.target.closest('.db-table-applied-badge:not(.db-table-applied-badge--empty)');
      if(badge) hideStickerTooltip();
    });

    const itemPopup = document.createElement('div');
    itemPopup.className = 'db-item-popup';
    itemPopup.setAttribute('role', 'tooltip');
    itemPopup.hidden = true;
    document.body.appendChild(itemPopup);

    function showItemPopup(swatch){
      // Same re-escape-after-dataset-read as showStickerTooltip above -
      // these were already escaped once into the data-* attributes, but
      // .dataset hands back the decoded value.
      const img = swatch.dataset.itemImg ? CSUtil.escapeHtml(swatch.dataset.itemImg) : '';
      if(!img) return;
      const name = swatch.dataset.itemName ? CSUtil.escapeHtml(swatch.dataset.itemName) : '';
      itemPopup.innerHTML = `<img src="${img}" alt="${name}">`;
      itemPopup.hidden = false;
      itemPopup.classList.remove('is-visible', 'is-below');
      const r = swatch.getBoundingClientRect();
      const tipRect = itemPopup.getBoundingClientRect();
      let left = r.left + r.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = r.top - tipRect.height - 10;
      if(top < 8){
        top = r.bottom + 10;
        itemPopup.classList.add('is-below');
      }
      itemPopup.style.left = `${left}px`;
      itemPopup.style.top = `${top}px`;
      const arrowLeft = Math.max(10, Math.min(r.left + r.width / 2 - left, tipRect.width - 10));
      itemPopup.style.setProperty('--arrow-left', `${arrowLeft}px`);
      requestAnimationFrame(()=> itemPopup.classList.add('is-visible'));
    }

    function hideItemPopup(){
      itemPopup.classList.remove('is-visible');
      itemPopup.hidden = true;
    }

    if(table){
      table.addEventListener('mouseover', e=>{
        const swatch = e.target.closest('.db-item-swatch');
        if(swatch) showItemPopup(swatch);
      });
      table.addEventListener('mouseout', e=>{
        const swatch = e.target.closest('.db-item-swatch');
        if(swatch && !swatch.contains(e.relatedTarget)) hideItemPopup();
      });
      table.addEventListener('focusin', e=>{
        const swatch = e.target.closest('.db-item-swatch');
        if(swatch) showItemPopup(swatch);
      });
      table.addEventListener('focusout', e=>{
        const swatch = e.target.closest('.db-item-swatch');
        if(swatch) hideItemPopup();
      });
    }

    const ownerTooltip = document.createElement('div');
    ownerTooltip.className = 'db-owner-tooltip';
    ownerTooltip.setAttribute('role', 'tooltip');
    ownerTooltip.hidden = true;
    document.body.appendChild(ownerTooltip);

    function showOwnerTooltip(avatar){
      const name = avatar.dataset.ownerName;
      if(!name) return;
      const source = avatar.dataset.ownerSource;

      ownerTooltip.innerHTML = `
        <p class="db-owner-tooltip-name">${CSUtil.escapeHtml(name)}</p>
        <span class="db-owner-tooltip-source-badge">${CSUtil.escapeHtml(source)}</span>
      `;
      ownerTooltip.hidden = false;
      ownerTooltip.classList.remove('is-visible', 'is-below');
      const r = avatar.getBoundingClientRect();
      const tipRect = ownerTooltip.getBoundingClientRect();
      let left = r.left + r.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = r.top - tipRect.height - 10;
      if(top < 8){
        top = r.bottom + 10;
        ownerTooltip.classList.add('is-below');
      }
      ownerTooltip.style.left = `${left}px`;
      ownerTooltip.style.top = `${top}px`;
      const arrowLeft = Math.max(10, Math.min(r.left + r.width / 2 - left, tipRect.width - 10));
      ownerTooltip.style.setProperty('--arrow-left', `${arrowLeft}px`);
      requestAnimationFrame(()=> ownerTooltip.classList.add('is-visible'));
    }

    function hideOwnerTooltip(){
      ownerTooltip.classList.remove('is-visible');
      ownerTooltip.hidden = true;
    }

    if(table){
      table.addEventListener('mouseover', e=>{
        const avatar = e.target.closest('.db-owner-avatar');
        if(avatar) showOwnerTooltip(avatar);
      });
      table.addEventListener('mouseout', e=>{
        const avatar = e.target.closest('.db-owner-avatar');
        if(avatar && !avatar.contains(e.relatedTarget)) hideOwnerTooltip();
      });
      table.addEventListener('focusin', e=>{
        const avatar = e.target.closest('.db-owner-avatar');
        if(avatar) showOwnerTooltip(avatar);
      });
      table.addEventListener('focusout', e=>{
        const avatar = e.target.closest('.db-owner-avatar');
        if(avatar) hideOwnerTooltip();
      });
    }

    const dbTableWrapEl = document.querySelector('.db-table-wrap');
    if(dbTableWrapEl){
      dbTableWrapEl.addEventListener('scroll', hideStickerTooltip);
      dbTableWrapEl.addEventListener('scroll', hideItemPopup);
      dbTableWrapEl.addEventListener('scroll', hideOwnerTooltip);
    }

    const thTooltip = document.createElement('div');
    thTooltip.className = 'tooltip tooltip--wrap tooltip--below';
    thTooltip.setAttribute('role', 'tooltip');

    thTooltip.setAttribute('aria-hidden', 'true');
    document.body.appendChild(thTooltip);

    function showThTooltip(icon){
      const text = icon.dataset.tooltip;
      if(!text) return;
      thTooltip.textContent = text;
      thTooltip.removeAttribute('aria-hidden');
      const r = icon.getBoundingClientRect();
      thTooltip.style.left = `${r.left + r.width / 2}px`;
      thTooltip.style.top = `${r.bottom}px`;
      thTooltip.classList.add('is-visible');
    }
    function hideThTooltip(){
      thTooltip.classList.remove('is-visible');
      thTooltip.setAttribute('aria-hidden', 'true');
    }
    document.querySelectorAll('.db-th-info-icon').forEach(icon=>{
      icon.addEventListener('mouseenter', ()=>showThTooltip(icon));
      icon.addEventListener('mouseleave', hideThTooltip);
      // These icons are now focusable (tabindex="0" in the template) so
      // keyboard/screen-reader users can reach the same explanatory text a
      // mouse user gets on hover - not just via the aria-label read on focus.
      icon.addEventListener('focus', ()=>showThTooltip(icon));
      icon.addEventListener('blur', hideThTooltip);
    });
    if(dbTableWrapEl){
      dbTableWrapEl.addEventListener('scroll', hideThTooltip);
    }

    const detailModal = document.getElementById('detailModal');
    const closeModal = document.getElementById('closeModal');
    if(closeModal) closeModal.addEventListener('click', closeDetailModal);
    if(detailModal){

      detailModal.addEventListener('click', (e)=>{
        if(e.target === detailModal) closeDetailModal();
      });
    }
    document.addEventListener('keydown', (e)=>{
      if(!detailModal || detailModal.hidden) return;
      if(e.key === 'Escape'){
        closeDetailModal();
        return;
      }

      if(e.key === 'Tab'){
        const panel = detailModal.querySelector('.modal-panel');
        if(!panel) return;
        const focusable = Array.from(
          panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
        ).filter(el => !el.disabled && el.offsetParent !== null);
        if(!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if(e.shiftKey && document.activeElement === first){
          e.preventDefault();
          last.focus();
        } else if(!e.shiftKey && document.activeElement === last){
          e.preventDefault();
          first.focus();
        }
      }
    });

  }catch(e){
    console.error('Error initializing CSDB page:', e);
  }
}, {once: true});

// Some applied stickers resolve to a name but no image (a sticker def the
// server's catalog doesn't have artwork mapped for yet) - rendering
// <img src=""> in that case makes the browser re-request the current page
// as an "image", showing a broken-image icon instead of just... not doing
// that. Same diamond fallback glyph the item swatch itself already uses
// when it has no image, just sized for the small sticker badge.
function stickerBadgeMedia(img, label, fallbackClass){
  // loading="lazy" here matters more than it looks - up to 5 of these render
  // per row (db-table-applied-badge, one per sticker slot) alongside the
  // row's own already-lazy item swatch, so a full page of results can mean
  // several hundred of these images if every image request fired eagerly.
  if(img) return `<img src="${img}" alt="${label}" loading="lazy">`;
  const cls = fallbackClass ? `db-table-applied-badge-fallback ${fallbackClass}` : 'db-table-applied-badge-fallback';
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>`;
}

const rarityColor = CSUtil.rarityColor;

// Same badge markup (and data-sticker-* attributes) as the table's "Applied"
// column, so the shared hover/focus tooltip (see showStickerTooltip above,
// now delegated on document) works identically here - just without the
// empty-slot placeholders, since this is a compact "what's on this skin"
// list rather than a fixed 5-column grid.
function stickersRowHtml(stickers){
  const applied = (stickers || []).filter(s => s && s.name);
  if(!applied.length) return '';
  const badges = applied.map(s => {
    const label = CSUtil.escapeHtml(s.fullName || s.name);
    const img = CSUtil.escapeHtml(s.img || '');
    return `<div class="db-table-applied-badge" tabindex="0" data-sticker-name="${label}" data-sticker-wear="${s.wear != null ? CSUtil.escapeHtml(s.wear) : ''}" data-sticker-price="${s.price != null ? CSUtil.escapeHtml(s.price) : ''}" data-sticker-slot="${s.slot + 1}" data-sticker-img="${img}">${stickerBadgeMedia(img, label)}</div>`;
  }).join('');
  return `<div class="db-modal-stickers-row">
    <span class="db-modal-stat-label">${W('csdb.js.modal.stickers', 'Stickers')}</span>
    <div class="db-modal-stickers-list">${badges}</div>
  </div>`;
}

// Wear-boundary ticks under the float bar, proportional to the real bands
// (0-.07 FN, .07-.15 MW, .15-.38 FT, .38-.45 WW, .45-1 BS) rather than five
// equal fifths - matches --float-gradient's own stop positions. Reuses the
// same WEAR_BANDS wearAbbr() already sorts by above, just adding each
// band's start (its predecessor's own max, 0 for the first).
// Widths are fixed CSS classes (css/csdb.css's .db-float-band--w-*), not an
// inline style="width:...%" - the site's CSP (style-src 'self', no
// 'unsafe-inline') blocks inline style attributes rendered through
// innerHTML, same reason the rest of this file only ever mutates
// .style.property directly (see modalFloatMarker below) rather than
// building style="" strings.
function floatBandRowHtml(float){
  let from = 0;
  return WEAR_BANDS.map(b => {
    const active = float >= from && float <= b.max;
    const html = `<span class="db-float-band db-float-band--w-${b.abbr.toLowerCase()}${active ? ' db-float-band--active' : ''}">${b.abbr}</span>`;
    from = b.max;
    return html;
  }).join('');
}

// Opens the window of one skin.
function openModal(item){
  try{
    const modal = document.getElementById('detailModal');
    const content = document.getElementById('modalContent');
    if(!modal || !content) return;
    const color = rarityColor(item.rarity);
    const modalWeapon = CSUtil.escapeHtml(item.weapon);
    const modalName = CSUtil.escapeHtml(item.name);
    const swatchInner = item.img
      ? `<img src="${CSUtil.escapeHtml(item.img)}" alt="${modalWeapon} | ${modalName}">`
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';
    const kindBadge = item.stattrak
      ? '<span class="db-stattrak-badge">StatTrak™</span>'
      : item.souvenir
        ? '<span class="db-souvenir-badge">' + W('csdb.js.souvenir', 'Souvenir') + '</span>'
        : '';
    const ownerHtml = item.ownerId
      ? `<a class="db-modal-owner-link" href="/pages/player.html?steamId=${encodeURIComponent(item.ownerId)}">${CSUtil.escapeHtml(item.ownerName || W('csdb.js.unknown', 'Unknown'))}</a>`
      : '—';
    content.innerHTML = `<div class="db-modal-body">
      <div class="db-item-swatch db-item-swatch--lg">${swatchInner}</div>
      <div class="db-modal-info">
        <p class="db-modal-collection"><span class="db-rarity-chip"></span>${CSUtil.escapeHtml(item.collection)} • ${CSUtil.escapeHtml(CSUtil.rarityName(item.rarity))}</p>
        ${kindBadge ? `<div class="db-modal-title-row">${kindBadge}</div>` : ''}
        <h2 id="modalTitle" class="db-modal-title">${modalWeapon} <span class="db-modal-title-sep">|</span> ${modalName}</h2>
        <div class="db-modal-stat-grid">
          <div class="db-modal-stat"><span class="db-modal-stat-label">${W('csdb.js.modal.exterior', 'Exterior')}</span><span class="db-modal-stat-value">${CSUtil.escapeHtml(item.exterior)}</span></div>
          <div class="db-modal-stat"><span class="db-modal-stat-label">${W('csdb.js.modal.pattern', 'Pattern')}</span><span class="db-modal-stat-value num">#${CSUtil.escapeHtml(item.pattern)}</span></div>
          <div class="db-modal-stat"><span class="db-modal-stat-label">${W('csdb.js.modal.price', 'Price')}</span><span class="db-modal-stat-value db-modal-stat-value--price num">${formatPrice(item.price)}</span></div>
          <div class="db-modal-stat"><span class="db-modal-stat-label">${W('csdb.js.modal.owner', 'Owner')}</span><span class="db-modal-stat-value">${ownerHtml}</span></div>
          ${item.souvenir && item.tournament ? `<div class="db-modal-stat"><span class="db-modal-stat-label">${W('csdb.js.modal.tournament', 'Tournament')}</span><span class="db-modal-stat-value">${CSUtil.escapeHtml(item.tournament)}</span></div>` : ''}
        </div>
        <div class="db-modal-float-row">
          <span class="db-modal-stat-label">${W('csdb.js.modal.float', 'Float')}</span>
          <span class="db-modal-float-value num">${item.float.toFixed(13)}</span>
        </div>
        <div class="db-float-bar db-float-bar--lg"><span class="db-float-bar-marker"></span></div>
        <div class="db-float-band-row" aria-hidden="true">${floatBandRowHtml(item.float)}</div>
        ${stickersRowHtml(item.stickers)}
      </div>
    </div>`;
    const rarityChip = content.querySelector('.db-rarity-chip');
    if (rarityChip) rarityChip.style.background = color;
    // Sets the panel's top rarity-strip (css/csdb.css's #detailModal
    // .modal-panel::before) and the swatch's rarity glow (.db-item-swatch's
    // own background-image) in one place - both just read this custom
    // property, same pattern the table rows already use.
    const panel = modal.querySelector('.modal-panel');
    if (panel) panel.style.setProperty('--rarity-color', color);
    const modalFloatMarker = content.querySelector('.db-float-bar-marker');
    if (modalFloatMarker) modalFloatMarker.style.left = (item.float * 100).toFixed(2) + '%';
    lastFocusedBeforeModal = document.activeElement;
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    const closeBtn = document.getElementById('closeModal');
    if(closeBtn) closeBtn.focus();
  }catch(e){
    console.error('Error opening modal:', e);
  }
}

function closeDetailModal(){
  try{
    const modal = document.getElementById('detailModal');
    if(!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    if(lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function'){
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }catch(e){
    console.error('Error closing modal:', e);
  }
}

})();
