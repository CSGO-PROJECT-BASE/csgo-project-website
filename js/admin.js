// The staff page: reports, players, trades, sales, log and system, one part
// for each tab.

(function () {
  'use strict';

  const escapeHtml = (window.CSUtil && window.CSUtil.escapeHtml) || function (s) { return s; };
  const showToast = (window.CSUtil && window.CSUtil.showToast) || function () {};
  const rarityColor = (window.CSUtil && window.CSUtil.rarityColor) || function () { return null; };

  // Same swatch this site already uses on the Skins Database and Inventory
  // pages (.db-item-swatch there) - a rarity-tinted tile with the item's own
  // artwork, or the diamond fallback glyph when the catalog has no image
  // mapped for it yet. <img src=""> would otherwise re-request the current
  // page as an "image" and show a broken-image icon instead of just not
  // doing that (same reasoning as js/csdb.js's sticker badges).
  function itemSwatch(name, image, rarity) {
    const media = image
      ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(name)}" loading="lazy">`
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';
    const color = rarity != null ? rarityColor(rarity) : null;
    const style = color ? ` style="--rarity-color: ${escapeHtml(color)};"` : '';
    return `<div class="admin-item-cell"><div class="admin-item-swatch"${style}>${media}</div><span>${escapeHtml(name)}</span></div>`;
  }

  // A proper item card (Trades tab's "View Items" grid) rather than a
  // table row - same anatomy as .inventory-tile on the Inventory page
  // (rarity-glow image, rarity-colored divider strip, name underneath),
  // scaled down for a dense admin list. No per-card "from -> to" line -
  // every card in a group (see groupTradeItemsByDirection below) already
  // moved the same direction, so that's said once in the group's own
  // heading instead of repeated identically under every card.
  function tradeItemCard(item) {
    const media = item.image
      ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.itemName)}" loading="lazy">`
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3 8 9l4 13 4-13-2.5-6" /><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" /><path d="M2 9h20" /></svg>';
    const color = item.rarity != null ? rarityColor(item.rarity) : null;
    const style = color ? ` style="--tile-rarity: ${escapeHtml(color)};"` : '';
    // dedupeTradeItems collapses N identical items (same name+rarity+image)
    // into one card carrying a count instead of N visually-identical cards -
    // the qty badge is how that collapse stays visible rather than silently
    // hiding "there were actually 3 of these".
    const qtyBadge = item.count > 1 ? `<span class="admin-trade-item-qty">×${item.count}</span>` : '';
    return `
      <div class="admin-trade-item-card"${style}>
        <div class="admin-trade-item-image">${media}${qtyBadge}</div>
        <div class="admin-trade-item-divider"></div>
        <div class="admin-trade-item-info">
          <div class="admin-trade-item-name" title="${escapeHtml(item.itemName)}">${escapeHtml(item.itemName)}</div>
        </div>
      </div>
    `;
  }

  // Splits one trade's flat item list into "who gave what to whom" groups -
  // a trade can be one-directional (a straight gift: everything moves
  // A -> B, nothing comes back) or two-directional (an actual swap), and
  // trade_items.original_owner/new_owner already record the real direction
  // per item rather than assuming every item in a trade moved the same way.
  // Preserves first-seen order so the group a viewer would expect first
  // (whichever direction the majority of items moved) renders first.
  function groupTradeItemsByDirection(items) {
    const groups = new Map();
    items.forEach((item) => {
      const key = item.originalOwnerSteamId + '>' + item.newOwnerSteamId;
      if (!groups.has(key)) {
        groups.set(key, {
          fromSteamId: item.originalOwnerSteamId,
          fromName: item.originalOwnerName,
          toSteamId: item.newOwnerSteamId,
          toName: item.newOwnerName,
          items: []
        });
      }
      groups.get(key).items.push(item);
    });
    return Array.from(groups.values());
  }

  // Collapses items that are indistinguishable to look at (same name,
  // rarity, artwork - e.g. 3 copies of the same skin) into one card with a
  // count, instead of one identical card repeated N times. Float/pattern
  // seed differences between the 3 real items are lost here on purpose -
  // this is a trade summary, not the Skins Database; an admin who needs
  // that level of detail on a specific item already has Player Lookup and
  // the Skins Database itself for it.
  function dedupeTradeItems(items) {
    const byKey = new Map();
    items.forEach((item) => {
      const key = item.itemName + '|' + item.rarity + '|' + item.image;
      const existing = byKey.get(key);
      if (existing) existing.count++;
      else byKey.set(key, Object.assign({}, item, { count: 1 }));
    });
    return Array.from(byKey.values());
  }

  function tradeFlowGroupHtml(group) {
    const itemCount = group.items.length;
    return `
      <div class="admin-trade-flow-group">
        <div class="admin-trade-flow-heading">
          ${nameCell(group.fromSteamId, group.fromName)}
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>
          ${nameCell(group.toSteamId, group.toName)}
          <span class="admin-trade-flow-count">${itemCount} item${itemCount === 1 ? '' : 's'}</span>
        </div>
        <div class="admin-trade-items-grid">${dedupeTradeItems(group.items).map(tradeItemCard).join('')}</div>
      </div>
    `;
  }

  function fmtDateTime(epochSeconds) {
    if (!epochSeconds) return '—';
    return new Date(epochSeconds * 1000).toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  }

  // Short relative form ("2h ago") shown under the absolute date/time in
  // every table - lets an admin scan for "what just happened" without
  // reading full timestamps, same reasoning as home.js's dashboard feed.
  function fmtRelative(epochSeconds) {
    if (!epochSeconds) return '';
    const diffSeconds = Math.floor(Date.now() / 1000) - epochSeconds;
    if (diffSeconds < 60) return 'just now';
    if (diffSeconds < 3600) return Math.floor(diffSeconds / 60) + 'm ago';
    if (diffSeconds < 86400) return Math.floor(diffSeconds / 3600) + 'h ago';
    if (diffSeconds < 2592000) return Math.floor(diffSeconds / 86400) + 'd ago';
    return '';
  }

  function dateCell(epochSeconds) {
    const relative = fmtRelative(epochSeconds);
    return `${fmtDateTime(epochSeconds)}${relative ? `<span class="admin-relative-time">${relative}</span>` : ''}`;
  }

  function nameCell(steamId, name) {
    if (!steamId) return '—';
    const label = escapeHtml(name || steamId);
    return `<a href="/pages/player.html?steamId=${encodeURIComponent(steamId)}">${label}</a>`;
  }

  // Same name link as nameCell, plus a small icon button that jumps to
  // this player's own admin dossier (Player Lookup tab) instead of their
  // public profile - for tables where "who is this and what's their
  // history" is the actual question an admin scanning the row has (Audit
  // Log, Reports), not "go look at their public stats page".
  function nameCellWithLookup(steamId, name) {
    if (!steamId) return '—';
    const label = escapeHtml(name || steamId);
    return `<span class="admin-name-lookup-cell">
      <a href="/pages/player.html?steamId=${encodeURIComponent(steamId)}">${label}</a>
      <button type="button" class="icon-btn admin-lookup-jump-btn" data-lookup-jump="${escapeHtml(steamId)}" title="Open in Player Lookup" aria-label="Open ${label} in Player Lookup">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
      </button>
    </span>`;
  }

  function openInPlayerLookup(steamId) {
    const lookupTab = document.getElementById('admin-tab-lookup');
    if (lookupTab) lookupTab.click();
    const searchInput = document.getElementById('playerLookupSearch');
    if (searchInput) searchInput.value = steamId;
    const resultsEl = document.getElementById('playerLookupResults');
    if (resultsEl) resultsEl.innerHTML = '';
    loadPlayerDossier(steamId);
  }

  function emptyRow(colspan, message) {
    return `<tr><td colspan="${colspan}"><div class="empty-state"><span class="empty-state-title">${escapeHtml(message)}</span></div></td></tr>`;
  }

  function errorRow(colspan, message) {
    return `<tr><td colspan="${colspan}"><div class="empty-state"><span class="empty-state-title">Couldn’t load this</span><span class="empty-state-body">${escapeHtml(message)}</span></div></td></tr>`;
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, Object.assign({ credentials: 'same-origin' }, options || {}));
    const body = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      throw new Error(body.error || ('request failed with status ' + res.status));
    }
    return body;
  }

  // --- Audit Log ------------------------------------------------------

  // Friendlier labels for the raw action strings admin_audit_log stores -
  // both the game's own admin tooling and this website write to that table,
  // and neither one is obligated to write something a player-facing table
  // cell should show verbatim (e.g. spawn_items -> "Spawned Items"). Falls
  // back to title-casing the underscored raw value for anything not in this
  // map, so a brand-new action type the game tooling starts writing still
  // shows up readable instead of missing entirely.
  const ACTION_LABELS = {
    spawn_items: 'Spawned Items',
    ban: 'Ban',
    unban: 'Unban',
    invite_create: 'Invite Created',
    invite_revoke: 'Invite Revoked',
    invite_toggle: 'Invite Toggled',
    report_resolve: 'Report Resolved',
    staff_add: 'Staff Added',
    staff_remove: 'Staff Removed'
  };
  function prettifyAction(action) {
    if (!action) return '';
    if (ACTION_LABELS[action]) return ACTION_LABELS[action];
    return action.replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function renderAuditLog(tbody, entries) {
    if (!entries.length) {
      tbody.innerHTML = emptyRow(5, 'No admin actions logged yet.');
      return;
    }
    tbody.innerHTML = entries.map(function (e) {
      return `
        <tr>
          <td>${escapeHtml(prettifyAction(e.action))}</td>
          <td>${nameCellWithLookup(e.actorSteamId, e.actorName)}</td>
          <td>${e.targetSteamId ? nameCellWithLookup(e.targetSteamId, e.targetName) : '—'}</td>
          <td class="admin-detail-cell">${escapeHtml(e.detail || '')}</td>
          <td class="num">${dateCell(e.createdAt)}</td>
        </tr>
      `;
    }).join('');
  }

  let lastAuditLogEntries = [];

  async function loadAuditLog(search, action) {
    const tbody = document.querySelector('#auditLogTable tbody');
    if (!tbody) return;
    try {
      let url = '/api/admin/audit-log?limit=150';
      if (search) url += '&search=' + encodeURIComponent(search);
      if (action) url += '&action=' + encodeURIComponent(action);
      const { entries } = await fetchJson(url);
      lastAuditLogEntries = entries || [];
      renderAuditLog(tbody, lastAuditLogEntries);
    } catch (e) {
      console.error('Error loading audit log:', e);
      tbody.innerHTML = errorRow(5, 'Something went wrong reaching the server.');
    }
  }

  // Populates the Action Type dropdown from whatever distinct action
  // strings actually exist in admin_audit_log right now, rather than a
  // hardcoded list - see server/lib/adminDb.js's getAuditLogActionTypes.
  async function loadAuditLogActionFilter() {
    const select = document.getElementById('auditLogActionFilter');
    if (!select) return;
    try {
      const { actions } = await fetchJson('/api/admin/audit-log/actions');
      (actions || []).forEach(function (action) {
        const option = document.createElement('option');
        option.value = action;
        option.textContent = prettifyAction(action);
        select.appendChild(option);
      });
    } catch (e) {
      console.error('Error loading audit log action types:', e);
      // Dropdown just stays at "All Actions" - the search box still works
      // as a fallback filter.
    }
  }

  // Saves the staff log as a spreadsheet file.
  function exportAuditLogCsv() {
    if (!lastAuditLogEntries.length) {
      showToast('Nothing to export.', 'error');
      return;
    }
    const header = ['Action', 'Actor', 'Target', 'Detail', 'When'];
    const csvEscape = function (value) {
      let str = String(value == null ? '' : value);
      // 7 Oct 2026: a cell that starts with = + - or @ is run as a formula
      // when the file is opened in Excel, and these cells hold text players
      // typed (names, report text). A leading apostrophe makes it plain text.
      if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
      return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    };
    const rows = lastAuditLogEntries.map(function (e) {
      return [
        prettifyAction(e.action),
        e.actorName || e.actorSteamId,
        e.targetName || e.targetSteamId || '',
        e.detail || '',
        e.createdAt ? new Date(e.createdAt * 1000).toISOString() : ''
      ].map(csvEscape).join(',');
    });
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'audit-log-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  // --- Reports ----------------------------------------------------------

  // Draws the reports.
  function renderReports(tbody, reports) {
    if (!reports.length) {
      tbody.innerHTML = emptyRow(6, 'No reports here.');
      return;
    }
    tbody.innerHTML = reports.map(function (r) {
      const statusBadge = r.resolvedAt
        ? `<span class="badge badge--success">Resolved</span>`
        : `<span class="badge badge--warning">Open</span>`;
      const actionCell = r.resolvedAt
        ? `<span class="admin-detail-cell">by ${escapeHtml(r.resolvedByName || '')}</span>`
        : `<button type="button" class="btn btn--secondary btn--sm" data-resolve-report="${r.reportId}">Resolve</button>`;
      return `
        <tr>
          <td>${nameCellWithLookup(r.reporterSteamId, r.reporterName)}</td>
          <td>${nameCellWithLookup(r.subjectSteamId, r.subjectName)}</td>
          <td class="admin-detail-cell">${escapeHtml(r.reason || '')}</td>
          <td class="num">${dateCell(r.createdAt)}</td>
          <td>${statusBadge}</td>
          <td>${actionCell}</td>
        </tr>
      `;
    }).join('');
  }

  async function loadReports(status) {
    const tbody = document.querySelector('#reportsTable tbody');
    if (!tbody) return;
    try {
      const { reports } = await fetchJson('/api/admin/reports?status=' + encodeURIComponent(status) + '&limit=150');
      renderReports(tbody, reports || []);
    } catch (e) {
      console.error('Error loading reports:', e);
      tbody.innerHTML = errorRow(6, 'Something went wrong reaching the server.');
    }
  }

  // --- Trades & Market Activity ---------------------------------------

  // A trade can carry real wallet cash on either side on top of (never
  // instead of) the items themselves - adminDb.js's getTrades() keeps this
  // as an exact figure separate from any item valuation, same reasoning as
  // the app's own bridge_commands.cpp (see its header comment). Shown by
  // the actual player's name, not "A"/"B" (those are just which column the
  // schema happens to put them in, not something an admin reading this
  // page has any reason to already know), and folded into the "View Items"
  // panel next to what that same cash paid for, rather than a standalone
  // column - the large majority of trades never involve money at all, so a
  // column that's "—" almost every row earns its keep less than one more
  // line inside the panel someone opens specifically to see this trade's
  // detail. player_a_cents/player_b_cents are stored in US cents (same
  // unit as players.wallet_balance_cents) - converted to GBP with the same
  // static rate/symbol the Inventory/Skins Database pages use
  // (CSUtil.CURRENCIES), so this reads in the same currency as everywhere
  // else on the site.
  const GBP = (window.CSUtil && window.CSUtil.CURRENCIES && window.CSUtil.CURRENCIES.GBP) || { symbol: '£', rate: 0.78, decimals: 2 };
  function formatGbp(cents) {
    return GBP.symbol + ((cents / 100) * GBP.rate).toFixed(GBP.decimals);
  }
  function tradeCashHtml(t) {
    const parts = [];
    if (t.playerACents != null) parts.push(`<strong>${escapeHtml(t.playerAName)}</strong> put in ${formatGbp(t.playerACents)}`);
    if (t.playerBCents != null) parts.push(`<strong>${escapeHtml(t.playerBName)}</strong> put in ${formatGbp(t.playerBCents)}`);
    return parts.length ? `<div class="admin-trade-cash">${parts.join(' · ')}</div>` : '';
  }

  // Looked up by tradeId when a "View Items" panel opens (see
  // toggleTradeItems) - the cash figures live on the trade row already
  // fetched here, not on the items endpoint, so this is cheaper than a
  // second round trip just to re-read two numbers the list call already has.
  let tradesById = new Map();

  // Draws the trades.
  function renderTrades(tbody, trades) {
    tradesById = new Map(trades.map(function (t) { return [String(t.tradeId), t]; }));
    if (!trades.length) {
      tbody.innerHTML = emptyRow(6, 'No trades on record.');
      return;
    }
    tbody.innerHTML = trades.map(function (t) {
      const statusBadge = t.status === 'Completed'
        ? `<span class="badge badge--success">${escapeHtml(t.status)}</span>`
        : (t.status === 'Cancelled' || t.status === 'Declined')
          ? `<span class="badge badge--neutral">${escapeHtml(t.status)}</span>`
          : `<span class="badge badge--warning">${escapeHtml(t.status)}</span>`;
      // Item detail is loaded on demand into this hidden sibling row the
      // first time "View Items" is clicked, rather than joined into every
      // row up front - most rows are never expanded.
      return `
        <tr>
          <td>${nameCell(t.playerASteamId, t.playerAName)}</td>
          <td>${nameCell(t.playerBSteamId, t.playerBName)}</td>
          <td class="num">${t.itemCount}</td>
          <td>${statusBadge}</td>
          <td class="num">${dateCell(t.createdAt)}</td>
          <td><button type="button" class="btn btn--ghost btn--sm" data-view-trade-items="${t.tradeId}">View Items</button></td>
        </tr>
        <tr class="admin-trade-items-row" data-items-for="${t.tradeId}" hidden>
          <td colspan="6"></td>
        </tr>
      `;
    }).join('');
  }

  async function loadTrades() {
    const tbody = document.querySelector('#tradesTable tbody');
    if (!tbody) return;
    try {
      const { trades } = await fetchJson('/api/admin/trades?limit=150');
      renderTrades(tbody, trades || []);
    } catch (e) {
      console.error('Error loading trades:', e);
      tbody.innerHTML = errorRow(6, 'Something went wrong reaching the server.');
    }
  }

  // Opens a trade to show its items.
  async function toggleTradeItems(btn) {
    const tradeId = btn.dataset.viewTradeItems;
    const detailRow = document.querySelector('.admin-trade-items-row[data-items-for="' + tradeId + '"]');
    if (!detailRow) return;
    if (!detailRow.hidden) {
      detailRow.hidden = true;
      btn.textContent = 'View Items';
      return;
    }
    const cell = detailRow.querySelector('td');
    btn.disabled = true;
    try {
      if (!cell.dataset.loaded) {
        const { items } = await fetchJson('/api/admin/trades/' + encodeURIComponent(tradeId) + '/items');
        const trade = tradesById.get(String(tradeId));
        const cashHtml = trade ? tradeCashHtml(trade) : '';
        const itemsHtml = (items && items.length)
          ? groupTradeItemsByDirection(items).map(tradeFlowGroupHtml).join('')
          : '<span class="empty-state-body">No item detail recorded for this trade.</span>';
        cell.innerHTML = cashHtml + itemsHtml;
        cell.dataset.loaded = '1';
      }
      detailRow.hidden = false;
      btn.textContent = 'Hide Items';
    } catch (e) {
      console.error('Error loading trade items:', e);
      showToast('Could not load items for that trade.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function renderMarketSales(tbody, sales) {
    if (!sales.length) {
      tbody.innerHTML = emptyRow(5, 'No market sales yet.');
      return;
    }
    tbody.innerHTML = sales.map(function (s) {
      return `
        <tr>
          <td>${s.itemName ? itemSwatch(s.itemName, s.image, s.rarity) : '—'}</td>
          <td>${nameCell(s.sellerSteamId, s.sellerName)}</td>
          <td>${nameCell(s.buyerSteamId, s.buyerName)}</td>
          <td class="num">${s.price.toLocaleString()}</td>
          <td class="num">${dateCell(s.soldAt)}</td>
        </tr>
      `;
    }).join('');
  }

  async function loadMarketSales() {
    const tbody = document.querySelector('#marketSalesTable tbody');
    if (!tbody) return;
    try {
      const { sales } = await fetchJson('/api/admin/market-sales?limit=150');
      renderMarketSales(tbody, sales || []);
    } catch (e) {
      console.error('Error loading market sales:', e);
      tbody.innerHTML = errorRow(5, 'Something went wrong reaching the server.');
    }
  }

  // --- Player Lookup ----------------------------------------------------

  function renderLookupResults(container, players) {
    if (!players.length) {
      container.innerHTML = '<p class="empty-state-body">No players match that search.</p>';
      return;
    }
    container.innerHTML = players.map(function (p) {
      return `
        <button type="button" class="admin-lookup-result-item" data-lookup-steam-id="${escapeHtml(p.steamId)}">
          <span>${escapeHtml(p.personaName || p.steamId)}</span>
          <span class="admin-detail-cell">${escapeHtml(p.steamId)}</span>
        </button>
      `;
    }).join('');
  }

  function reportRow(r, otherLabel, otherName, otherSteamId) {
    const statusBadge = r.resolvedAt
      ? `<span class="badge badge--success">Resolved</span>`
      : `<span class="badge badge--warning">Open</span>`;
    return `
      <tr>
        <td>${nameCell(otherSteamId, otherName)}</td>
        <td class="admin-detail-cell">${escapeHtml(r.reason || '')}</td>
        <td class="num">${dateCell(r.createdAt)}</td>
        <td>${statusBadge}</td>
      </tr>
    `;
  }

  // Draws everything about one player.
  function renderDossier(container, player) {
    const statusBadges = [
      player.isAdmin ? `<span class="badge badge--success">Admin</span>` : '',
      player.isWhitelisted ? `<span class="badge badge--neutral">Whitelisted</span>` : `<span class="badge badge--danger">Not Whitelisted</span>`
    ].filter(Boolean).join(' ');

    const filedRows = player.reportsFiled.length
      ? player.reportsFiled.map(function (r) { return reportRow(r, 'Subject', r.subjectName, r.subjectSteamId); }).join('')
      : `<tr><td colspan="4"><div class="empty-state"><span class="empty-state-body">Hasn’t filed any reports.</span></div></td></tr>`;

    const receivedRows = player.reportsReceived.length
      ? player.reportsReceived.map(function (r) { return reportRow(r, 'Reporter', r.reporterName, r.reporterSteamId); }).join('')
      : `<tr><td colspan="4"><div class="empty-state"><span class="empty-state-body">No reports filed against this player.</span></div></td></tr>`;

    container.innerHTML = `
      <button type="button" class="btn btn--ghost btn--sm admin-dossier-back" id="dossierBackBtn">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
        Back to search
      </button>
      <div class="admin-dossier-header">
        <div>
          <h2 class="admin-dossier-name">${nameCell(player.steamId, player.personaName)}</h2>
          <p class="admin-dossier-meta">${escapeHtml(player.steamId)}</p>
        </div>
        <div class="admin-dossier-badges">
          ${statusBadges}
        </div>
      </div>
      <div class="admin-dossier-stats">
        <div><span class="admin-dossier-stat-value">${player.skillRating != null ? player.skillRating : '—'}</span><span class="admin-dossier-stat-label">ELO</span></div>
        <div><span class="admin-dossier-stat-value">${player.reportsReceived.length}</span><span class="admin-dossier-stat-label">Reports Received</span></div>
        <div><span class="admin-dossier-stat-value">${dateCell(player.lastSeenAt) || '—'}</span><span class="admin-dossier-stat-label">Last Seen</span></div>
      </div>
      <div class="admin-dossier-section">
        <h3>Reports Filed By This Player</h3>
        <div class="table-wrap"><table class="table"><thead><tr><th scope="col">Subject</th><th scope="col">Reason</th><th scope="col" class="num">When</th><th scope="col">Status</th></tr></thead><tbody>${filedRows}</tbody></table></div>
      </div>
      <div class="admin-dossier-section">
        <h3>Reports Filed Against This Player</h3>
        <div class="table-wrap"><table class="table"><thead><tr><th scope="col">Reporter</th><th scope="col">Reason</th><th scope="col" class="num">When</th><th scope="col">Status</th></tr></thead><tbody>${receivedRows}</tbody></table></div>
      </div>
    `;
  }

  async function loadPlayerDossier(steamId) {
    const dossierEl = document.getElementById('playerLookupDossier');
    const resultsEl = document.getElementById('playerLookupResults');
    if (!dossierEl) return;
    dossierEl.hidden = false;
    dossierEl.innerHTML = '<p class="empty-state-body">Loading…</p>';
    if (resultsEl) resultsEl.innerHTML = '';
    try {
      const { player } = await fetchJson('/api/admin/players/' + encodeURIComponent(steamId));
      renderDossier(dossierEl, player);
    } catch (e) {
      console.error('Error loading player dossier:', e);
      dossierEl.innerHTML = '<div class="empty-state"><span class="empty-state-title">Couldn’t load this player</span><span class="empty-state-body">Something went wrong reaching the server.</span></div>';
    }
  }

  // Closes the open dossier and returns to a blank search state - the
  // dossier used to just stay open forever with no way back short of
  // reloading the page once you'd clicked into a player.
  function clearPlayerLookup(opts) {
    const options = opts || {};
    const dossierEl = document.getElementById('playerLookupDossier');
    const resultsEl = document.getElementById('playerLookupResults');
    const searchInput = document.getElementById('playerLookupSearch');
    if (dossierEl) {
      dossierEl.hidden = true;
      dossierEl.innerHTML = '';
    }
    if (resultsEl) resultsEl.innerHTML = '';
    if (options.clearInput && searchInput) searchInput.value = '';
    if (options.focus && searchInput) searchInput.focus();
  }

  async function searchLookupPlayers(query) {
    const resultsEl = document.getElementById('playerLookupResults');
    if (!resultsEl) return;
    if (!query.trim()) {
      resultsEl.innerHTML = '';
      return;
    }
    try {
      const { players } = await fetchJson('/api/admin/players/search?q=' + encodeURIComponent(query));
      renderLookupResults(resultsEl, players || []);
    } catch (e) {
      console.error('Error searching players:', e);
      resultsEl.innerHTML = '<p class="empty-state-body">Something went wrong reaching the server.</p>';
    }
  }

  // --- Summary ticker -------------------------------------------------

  // Loads the numbers at the top.
  async function loadSummary() {
    const openReportsEl = document.getElementById('summaryOpenReports');
    if (!openReportsEl) return;
    try {
      const { summary } = await fetchJson('/api/admin/summary');
      if (!summary) return;
      openReportsEl.textContent = summary.openReports;
      document.getElementById('summaryActionsToday').textContent = summary.actionsToday;
      document.getElementById('summaryActiveSessions').textContent = summary.activeSessions;

      const badge = document.getElementById('reportsTabBadge');
      if (badge) {
        badge.hidden = summary.openReports === 0;
        badge.textContent = summary.openReports > 99 ? '99+' : String(summary.openReports);
      }
    } catch (e) {
      console.error('Error loading admin summary:', e);
      // Ticker just stays at its skeleton "–" placeholders - not worth an
      // error state for five numbers that aren't the reason anyone's here.
    }
  }

  // --- System (DB pool + integration health) --------------------------

  function fmtRelativeMs(epochMs) {
    if (!epochMs) return 'just now';
    const seconds = Math.max(0, Math.round((Date.now() - epochMs) / 1000));
    if (seconds < 60) return 'just now';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + 'm ago';
    return Math.round(minutes / 60) + 'h ago';
  }

  // configured:false renders as a plain neutral pill ("Not configured") -
  // that's an expected, non-alarming state for an optional integration
  // (Sentry, the Discord bot) and shouldn't look the same as a pool that
  // IS configured but can't actually be reached right now.
  function healthPill(ok, configured) {
    if (!configured) return '<span class="badge badge--neutral">Not configured</span>';
    return ok ? '<span class="badge badge--success">Reachable</span>' : '<span class="badge badge--danger">Unreachable</span>';
  }

  function poolRowHtml(pool) {
    const detail = !pool.configured
      ? ''
      : pool.ok
        ? `<span class="admin-health-row-latency">${pool.latencyMs}ms</span>`
        : `<span class="admin-health-row-error" title="${escapeHtml(pool.error || '')}">${escapeHtml(pool.error || 'query failed')}</span>`;
    return `
      <div class="admin-health-row">
        <span class="admin-health-row-label"><span>${escapeHtml(pool.label)}</span>${detail}</span>
        ${healthPill(pool.ok, pool.configured)}
      </div>
    `;
  }

  function integrationRowHtml(integration) {
    return `
      <div class="admin-health-row">
        <span class="admin-health-row-label"><span>${escapeHtml(integration.label)}</span></span>
        ${healthPill(true, integration.configured)}
      </div>
    `;
  }

  // Loads whether everything works.
  async function loadSystemHealth() {
    const grid = document.getElementById('dbHealthGrid');
    if (!grid) return;
    try {
      const health = await fetchJson('/api/admin/health');
      grid.innerHTML = health.pools.map(poolRowHtml).join('');
      const integrationsGrid = document.getElementById('integrationsGrid');
      if (integrationsGrid) integrationsGrid.innerHTML = (health.integrations || []).map(integrationRowHtml).join('');
      const checkedEl = document.getElementById('healthCheckedAt');
      if (checkedEl) checkedEl.textContent = 'Checked ' + fmtRelativeMs(health.checkedAt);

      // The tab itself flags trouble even when an admin isn't looking at
      // it - a pool that's configured but unreachable is exactly the kind
      // of thing that otherwise only shows up as "why did logins just stop
      // working" in the server log.
      const anyDown = health.pools.some(function (p) { return p.configured && !p.ok; });
      const badge = document.getElementById('systemTabBadge');
      if (badge) badge.hidden = !anyDown;
    } catch (e) {
      console.error('Error loading system health:', e);
      grid.innerHTML = '<p class="empty-state-body">Something went wrong reaching the server.</p>';
    }
  }

  // Keeps the ticker (and whichever tab is currently open) current without
  // needing a manual reload while an admin has this page open for a while -
  // the tab check re-reads which panel is visible each tick rather than
  // caching it, so switching tabs is reflected on the next refresh with no
  // extra wiring.
  const AUTO_REFRESH_MS = 60 * 1000;
  function refreshActiveTab() {
    loadSummary();
    // Unlike the tab-specific loads below, this always runs regardless of
    // which tab is open - the System tab's own badge (a down pool) is
    // meant to be visible without an admin having clicked into it first.
    loadSystemHealth();
    const activeTab = document.querySelector('.admin-tabs [role="tab"][aria-selected="true"]');
    if (!activeTab) return;
    switch (activeTab.id) {
      case 'admin-tab-audit': {
        const searchInput = document.getElementById('auditLogSearch');
        const actionSelect = document.getElementById('auditLogActionFilter');
        loadAuditLog(searchInput ? searchInput.value : '', actionSelect ? actionSelect.value : '');
        break;
      }
      case 'admin-tab-reports': {
        const activeFilterBtn = document.querySelector('#reportsFilter .segmented-btn.is-active');
        loadReports(activeFilterBtn ? activeFilterBtn.dataset.reportsFilter : 'open');
        break;
      }
      case 'admin-tab-trades':
        loadTrades();
        loadMarketSales();
        break;
      // System deliberately excluded here (see loadSystemHealth() call
      // above, outside this switch) - it always refreshes, tab open or not.
      // Player Lookup deliberately excluded - refreshing mid-search would
      // wipe out whatever an admin is currently looking at.
      default:
        break;
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!document.querySelector('.admin-page')) return;

    loadSummary();
    loadAuditLog();
    loadAuditLogActionFilter();
    loadReports('open');
    loadTrades();
    loadMarketSales();
    loadSystemHealth();

    const refreshHealthBtn = document.getElementById('refreshHealthBtn');
    if (refreshHealthBtn) refreshHealthBtn.addEventListener('click', loadSystemHealth);

    // Skipped while the tab is in the background, like the chat and team
    // polling: an admin page left open all day otherwise keeps hitting the
    // admin API (and through it the database) every minute for nobody.
    setInterval(function () {
      if (document.visibilityState === 'visible') refreshActiveTab();
    }, AUTO_REFRESH_MS);

    // One delegated listener for every nameCellWithLookup button on the
    // page (Audit Log + Reports today) rather than one per table - it's
    // just a click bubbling up to the page's own <main>.
    const adminMain = document.querySelector('.admin-page');
    if (adminMain) {
      adminMain.addEventListener('click', function (event) {
        const btn = event.target.closest('[data-lookup-jump]');
        if (!btn) return;
        openInPlayerLookup(btn.dataset.lookupJump);
      });
    }

    // Debounced the same way js/friends.js's player search already is -
    // fires 200ms after the last keystroke instead of once per character.
    let auditSearchTimer = null;
    const auditLogSearch = document.getElementById('auditLogSearch');
    const auditLogActionFilter = document.getElementById('auditLogActionFilter');
    if (auditLogSearch) {
      auditLogSearch.addEventListener('input', function () {
        clearTimeout(auditSearchTimer);
        auditSearchTimer = setTimeout(function () {
          loadAuditLog(auditLogSearch.value, auditLogActionFilter ? auditLogActionFilter.value : '');
        }, 200);
      });
    }
    if (auditLogActionFilter) {
      auditLogActionFilter.addEventListener('change', function () {
        loadAuditLog(auditLogSearch ? auditLogSearch.value : '', auditLogActionFilter.value);
      });
    }

    const exportAuditLogBtn = document.getElementById('exportAuditLogBtn');
    if (exportAuditLogBtn) {
      exportAuditLogBtn.addEventListener('click', exportAuditLogCsv);
    }

    let lookupSearchTimer = null;
    const playerLookupSearch = document.getElementById('playerLookupSearch');
    if (playerLookupSearch) {
      playerLookupSearch.addEventListener('input', function () {
        clearTimeout(lookupSearchTimer);
        const value = playerLookupSearch.value;
        // Typing means "I'm looking for someone else now" - close whatever
        // dossier is currently open instead of leaving it sitting there
        // under (or above) the new results.
        const dossierEl = document.getElementById('playerLookupDossier');
        if (dossierEl && !dossierEl.hidden) {
          dossierEl.hidden = true;
          dossierEl.innerHTML = '';
        }
        lookupSearchTimer = setTimeout(function () { searchLookupPlayers(value); }, 200);
      });
      playerLookupSearch.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const value = playerLookupSearch.value.trim();
        if (/^\d{17}$/.test(value)) {
          clearTimeout(lookupSearchTimer);
          loadPlayerDossier(value);
        }
      });
    }

    const playerLookupResults = document.getElementById('playerLookupResults');
    if (playerLookupResults) {
      playerLookupResults.addEventListener('click', function (event) {
        const item = event.target.closest('[data-lookup-steam-id]');
        if (!item) return;
        loadPlayerDossier(item.dataset.lookupSteamId);
      });
    }

    const reportsFilter = document.getElementById('reportsFilter');
    if (reportsFilter) {
      reportsFilter.addEventListener('click', function (event) {
        const btn = event.target.closest('.segmented-btn');
        if (!btn) return;
        Array.prototype.forEach.call(reportsFilter.querySelectorAll('.segmented-btn'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        loadReports(btn.dataset.reportsFilter);
      });
    }

    const reportsTable = document.getElementById('reportsTable');
    if (reportsTable) {
      reportsTable.addEventListener('click', async function (event) {
        const btn = event.target.closest('[data-resolve-report]');
        if (!btn) return;
        // Confirmed once, since there's no "un-resolve" affordance in this
        // UI to undo a misclick with - the row would just need a direct DB
        // fix to reopen.
        if (!window.confirm('Mark this report as resolved?')) return;
        btn.disabled = true;
        try {
          await fetchJson('/api/admin/reports/' + encodeURIComponent(btn.dataset.resolveReport) + '/resolve', { method: 'POST' });
          showToast('Report resolved.', 'success');
          const activeFilterBtn = reportsFilter && reportsFilter.querySelector('.segmented-btn.is-active');
          loadReports(activeFilterBtn ? activeFilterBtn.dataset.reportsFilter : 'open');
          loadSummary();
        } catch (e) {
          console.error('Error resolving report:', e);
          showToast('Could not resolve that report.', 'error');
          btn.disabled = false;
        }
      });
    }

    const playerLookupDossier = document.getElementById('playerLookupDossier');
    if (playerLookupDossier) {
      playerLookupDossier.addEventListener('click', function (event) {
        if (event.target.closest('#dossierBackBtn')) {
          clearPlayerLookup({ clearInput: true, focus: true });
        }
      });
    }

    const tradesTable = document.getElementById('tradesTable');
    if (tradesTable) {
      tradesTable.addEventListener('click', function (event) {
        const btn = event.target.closest('[data-view-trade-items]');
        if (!btn) return;
        toggleTradeItems(btn);
      });
    }

  });
})();
