// The Matches page: draws your match list, with the result and map filters,
// the numbers for each map and the page buttons.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  const PAGE_SIZE = 20;

  // 7 Oct 2026: map names from the database were put into the map cards and
  // the map filter as they were. A map name with < or " in it would have been
  // read as page code. This makes them plain text. (js/util.js has the same
  // helper, but this page does not load that file.)
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  document.addEventListener('DOMContentLoaded', function () {
    const tbody = document.querySelector('.matches-table tbody');
    const mapBreakdownEl = document.getElementById('mapBreakdown');
    const resultFilterEl = document.getElementById('resultFilter');
    const mapFilterEl = document.getElementById('mapFilter');
    const paginationEl = document.getElementById('matchesPagination');
    const paginationSummaryEl = document.getElementById('matchesPaginationSummary');
    const pagerEl = document.getElementById('matchesPager');
    const tierChipEl = document.getElementById('matchesTierChip');

    let allMatches = [];
    let resultFilter = 'all';
    let mapFilter = '';
    let currentPage = 1;

    function filteredMatches() {
      return allMatches.filter(function (m) {
        if (resultFilter !== 'all' && m.result !== resultFilter) return false;
        if (mapFilter && (window.CSMatchHistory ? window.CSMatchHistory.mapLabelFor(m) : '') !== mapFilter) return false;
        return true;
      });
    }

    // Client-side only - the backend has no pagination endpoint and never
    // returns more than 100 matches in one call (see eloDb.getMatchHistory),
    // so the full result of the one /api/stats/me fetch is already
    // everything there is to page through.
    function renderPage() {
      const filtered = filteredMatches();
      const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      currentPage = Math.min(currentPage, totalPages);
      const start = (currentPage - 1) * PAGE_SIZE;
      const pageItems = filtered.slice(start, start + PAGE_SIZE);

      if (!filtered.length && allMatches.length) {
        // Distinct from the genuine "no matches yet" copy render() falls
        // back to - the player does have matches, this filter combination
        // just doesn't match any of them.
        if (tbody) {
          tbody.innerHTML =
            '<tr><td colspan="8"><div class="empty-state">' +
            '<span class="empty-state-title">' + W('matches.js.noneTitle', 'No matches match these filters') + '</span>' +
            '<span class="empty-state-body">' + W('matches.js.noneBody', 'Try a different result or map.') + '</span>' +
            '<button type="button" class="btn btn--ghost btn--sm" id="matchesClearFiltersBtn">' + W('matches.js.clearFilters', 'Clear filters') + '</button>' +
            '</div></td></tr>';
          const clearBtn = document.getElementById('matchesClearFiltersBtn');
          if (clearBtn) clearBtn.addEventListener('click', function () { resetFilters(); });
        }
      } else if (window.CSMatchHistory) {
        window.CSMatchHistory.render(tbody, pageItems);
      }

      if (paginationEl) paginationEl.hidden = filtered.length <= PAGE_SIZE;
      if (paginationSummaryEl) {
        paginationSummaryEl.textContent = filtered.length
          ? W('matches.js.showing', 'Showing {from}–{to} of {total} matches', { from: start + 1, to: Math.min(start + PAGE_SIZE, filtered.length), total: filtered.length })
          : '';
      }
      if (pagerEl) {
        pagerEl.innerHTML = '';
        for (let p = 1; p <= totalPages; p++) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pager-btn' + (p === currentPage ? ' is-active' : '');
          btn.textContent = String(p);
          btn.setAttribute('aria-current', p === currentPage ? 'page' : 'false');
          btn.addEventListener('click', function () {
            currentPage = p;
            renderPage();
            if (tbody) tbody.closest('.card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          });
          pagerEl.appendChild(btn);
        }
      }
    }

    function resetFilters() {
      resultFilter = 'all';
      mapFilter = '';
      currentPage = 1;
      if (mapFilterEl) mapFilterEl.value = '';
      if (resultFilterEl) {
        Array.prototype.forEach.call(resultFilterEl.querySelectorAll('.segmented-btn'), function (btn) {
          btn.classList.toggle('is-active', btn.dataset.resultFilter === 'all');
        });
      }
      renderPage();
    }

    function renderMapBreakdown() {
      if (!mapBreakdownEl) return;
      if (!allMatches.length) {
        mapBreakdownEl.hidden = true;
        return;
      }
      const byMap = new Map();
      allMatches.forEach(function (m) {
        const label = window.CSMatchHistory ? window.CSMatchHistory.mapLabelFor(m) : '—';
        if (!byMap.has(label)) byMap.set(label, { wins: 0, ties: 0, total: 0 });
        const entry = byMap.get(label);
        entry.total += 1;
        // Tracked separately from losses - a tied match (equal rounds,
        // most often forfeited/disconnected) isn't a loss; deriving losses
        // as total-wins used to count every tie as one, understating the
        // real win-loss record.
        if (m.result === 'win') entry.wins += 1;
        else if (m.result === 'tie') entry.ties += 1;
      });

      const cards = Array.from(byMap.entries()).sort(function (a, b) { return b[1].total - a[1].total; });

      mapBreakdownEl.innerHTML = cards.map(function ([label, stats]) {
        const winRate = Math.round((stats.wins / stats.total) * 100);
        const losses = stats.total - stats.wins - stats.ties;
        const record = stats.wins + '-' + losses + (stats.ties ? '-' + stats.ties : '');
        return `
          <div class="map-card" data-map="${escapeHtml(label)}">
            <div class="map-card-head"><h3>${escapeHtml(label)}</h3><span class="map-card-wr num">${winRate}%</span></div>
            <div class="map-bar"><span class="map-bar-fill"></span></div>
            <p class="map-card-record num">${record}</p>
          </div>
        `;
      }).join('');
      mapBreakdownEl.hidden = false;

      Array.prototype.forEach.call(mapBreakdownEl.querySelectorAll('.map-card'), function (card) {
        const label = card.dataset.map;
        const stats = byMap.get(label);
        const fill = card.querySelector('.map-bar-fill');
        if (fill) fill.style.width = Math.round((stats.wins / stats.total) * 100) + '%';
      });

      if (mapFilterEl) {
        const currentValue = mapFilterEl.value;
        mapFilterEl.innerHTML = '<option value="">' + W('matches.js.anyMap', 'Any Map') + '</option>' +
          cards.map(function ([label]) { return `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`; }).join('');
        mapFilterEl.value = currentValue;
      }
    }

    function renderTierChip(profile) {
      if (!tierChipEl) return;
      if (!profile || !profile.ratingVisible || !window.CSUtil) {
        tierChipEl.hidden = true;
        return;
      }
      window.CSUtil.setRankGroupClass(tierChipEl, 'tier-chip', window.CSUtil.rankGroupFor(profile.rankTier));
      tierChipEl.textContent = profile.rankTier;
      tierChipEl.hidden = false;
    }

    if (resultFilterEl) {
      resultFilterEl.addEventListener('click', function (e) {
        const btn = e.target.closest('.segmented-btn');
        if (!btn) return;
        resultFilter = btn.dataset.resultFilter;
        currentPage = 1;
        Array.prototype.forEach.call(resultFilterEl.querySelectorAll('.segmented-btn'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        renderPage();
      });
    }
    if (mapFilterEl) {
      mapFilterEl.addEventListener('change', function () {
        mapFilter = mapFilterEl.value;
        currentPage = 1;
        renderPage();
      });
    }

    function load() {
      if (window.CSMatchHistory) window.CSMatchHistory.renderSkeleton(tbody);
      if (mapBreakdownEl) mapBreakdownEl.hidden = true;
      if (paginationEl) paginationEl.hidden = true;

      fetch('/api/stats/me', { credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('GET /api/stats/me failed with status ' + res.status);
          return res.json();
        })
        .then(function (data) {
          allMatches = data.matches || [];
          currentPage = 1;
          renderTierChip(data.profile);
          renderMapBreakdown();
          renderPage();
        })
        .catch(function (e) {
          console.error('Error loading match history:', e);
          if (window.CSUtil && window.CSUtil.showToast) {
            window.CSUtil.showToast(W('matches.js.loadFailed', 'Couldn’t load your matches - please try again.'), 'error');
          }
          if (window.CSMatchHistory) window.CSMatchHistory.renderError(tbody, load);
          if (mapBreakdownEl) mapBreakdownEl.hidden = true;
          if (paginationEl) paginationEl.hidden = true;
        });
    }

    load();
  });
})();
