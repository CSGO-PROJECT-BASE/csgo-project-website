// One match row, the same on Home and the profile.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  const COLUMN_COUNT = 8;

  // 7 Oct 2026: the map name comes from the database and was put into the
  // page as it was. A map name with < or " in it would have been read as
  // page code. This makes it plain text. (js/util.js has the same helper,
  // but the Matches page does not load that file.)
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(epochSeconds) {
    if (!epochSeconds) return '';
    return new Date(epochSeconds * 1000).toLocaleDateString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // Dust II is the one common CS map whose display name isn't just its
  // workshop id title-cased with the de_/cs_ prefix stripped (Mirage,
  // Inferno, Overpass, Nuke, Ancient, Anubis, Vertigo all are).
  const MAP_NAME_OVERRIDES = { dust2: 'Dust II' };

  function formatMapName(rawName) {
    const stripped = String(rawName || '').replace(/^(de|cs|aim|gd)_/, '').trim();
    if (!stripped) return '';
    if (MAP_NAME_OVERRIDES[stripped]) return MAP_NAME_OVERRIDES[stripped];
    return stripped
      .split(/[_\s]+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  // The API carries a real map_name (server/lib/eloDb.js) only for matches
  // played after the game server started reporting it - older rows have ''
  // there, so those fall back to the matchId's "...#m3" slot suffix (which
  // map slot within a series this was, not a map name). Exported
  // (mapLabelFor, below) so js/matches.js's per-map win-rate breakdown
  // groups rows the exact same way the table's own Map column labels them.
  function mapLabelFor(match) {
    const formatted = formatMapName(match && match.mapName);
    if (formatted) return formatted;
    const m = /#m(\d+)/.exec((match && match.matchId) || '');
    return m ? W('common.js.matchHistory.mapSlot', 'Map {n}', { n: m[1] }) : '—';
  }

  function emptyStateRow(title, body, extraHtml) {
    return (
      `<tr><td colspan="${COLUMN_COUNT}"><div class="empty-state">` +
      `<span class="empty-state-title">${title}</span>` +
      `<span class="empty-state-body">${body}</span>` +
      `${extraHtml || ''}` +
      `</div></td></tr>`
    );
  }

  // Distinct from the empty case below - a failed fetch used to leave
  // whatever was already in the tbody (the server-rendered "No matches
  // yet" markup, or a stale skeleton) untouched, so an outage looked
  // identical to "you have zero matches". This renders a clearly different
  // message with a retry action instead. onRetry defaults to a full page
  // reload, which is always a safe way to re-run whatever fetch produced
  // the failure in the first place.
  function renderError(tbody, onRetry) {
    if (!tbody) return;
    tbody.innerHTML = emptyStateRow(
      W('common.js.matchHistory.errorTitle', 'Couldn’t load your matches'),
      W('common.js.matchHistory.errorBody', 'Something went wrong reaching the server. Please try again.'),
      '<button type="button" class="btn btn--ghost btn--sm" data-match-history-retry>' + W('common.js.matchHistory.retry', 'Retry') + '</button>'
    );
    const retryBtn = tbody.querySelector('[data-match-history-retry]');
    if (retryBtn) {
      retryBtn.addEventListener('click', function () {
        (typeof onRetry === 'function' ? onRetry : function () { window.location.reload(); })();
      });
    }
  }

  // Shimmer placeholder rows shown the moment the page loads, before the
  // real fetch (kicked off by js/matches.js or js/profile.js) resolves -
  // replaces the flash of the server-rendered "No matches yet" empty state
  // that used to show first regardless of whether the player actually has
  // matches. render()/renderError() below both fully replace these via
  // tbody.innerHTML once the real result is known.
  function renderSkeleton(tbody, rows) {
    if (!tbody) return;
    const rowCount = rows || 6;
    const cellsHtml = new Array(COLUMN_COUNT).fill('<td><span class="skeleton match-skel-bar"></span></td>').join('');
    tbody.innerHTML = new Array(rowCount).fill(`<tr class="match-row-skeleton" aria-hidden="true">${cellsHtml}</tr>`).join('');
  }

  // Draws the matches.
  function render(tbody, matches) {
    if (!tbody) return;

    if (!matches || !matches.length) {
      tbody.innerHTML = emptyStateRow(W('common.js.matchHistory.emptyTitle', 'No matches yet'), W('common.js.matchHistory.emptyBody', 'Play a match to see your history here.'));
      return;
    }

    tbody.innerHTML = matches.map(function (m) {
      // A tied match (equal rounds won/lost - most often a forfeited/
      // disconnected match) is a real third outcome, not a loss - collapsing
      // it into "loss" here used to misrepresent it as a Defeat everywhere
      // this list renders.
      const result = m.result === 'win' ? 'win' : m.result === 'tie' ? 'tie' : 'loss';
      const badgeVariant = result === 'win' ? 'success' : result === 'tie' ? 'warning' : 'danger';
      const resultLabel = result === 'win' ? W('common.js.matchHistory.victory', 'Victory') : result === 'tie' ? W('common.js.matchHistory.tie', 'Tie') : W('common.js.matchHistory.defeat', 'Defeat');
      const kd = (m.deaths > 0 ? m.kills / m.deaths : m.kills).toFixed(2);
      return `
        <tr class="match-${result}">
          <td><span class="badge badge--${badgeVariant}">${resultLabel}</span></td>
          <td class="num">${m.roundsWon} - ${m.roundsLost}</td>
          <td>${escapeHtml(mapLabelFor(m))}${m.mode === 'wingman' ? ' <span class="match-mode-tag">' + W('common.js.matchHistory.wingman', 'Wingman') + '</span>' : m.mode === 'league' ? ' <span class="match-mode-tag">' + W('common.js.matchHistory.league', 'League') + '</span>' : ''}</td>
          <td class="num">${m.kills}</td>
          <td class="num">${m.deaths}</td>
          <td class="num">${kd}</td>
          <td class="num">${(m.wasPlacementMatch || m.eloDelta === null || m.eloDelta === undefined) ? '<span class="match-placement">' + W('common.js.matchHistory.placement', 'Placement') + '</span>' : (m.eloDelta > 0 ? '+' : '') + m.eloDelta}</td>
          <td class="num">${fmtDate(m.timestamp)}</td>
        </tr>
      `;
    }).join('');
  }

  // Runs on both views that embed views/partials/match-table.ejs (the
  // standalone Matches page and Profile's Match History tab) - registered
  // before js/matches.js's/js/profile.js's own DOMContentLoaded handlers
  // (this file loads earlier in both pages' script lists), so the skeleton
  // is in place before either page's fetch has a chance to resolve.
  document.addEventListener('DOMContentLoaded', function () {
    renderSkeleton(document.querySelector('.matches-table tbody'));
  });

  window.CSMatchHistory = {
    render: render,
    renderSkeleton: renderSkeleton,
    renderError: renderError,
    mapLabelFor: mapLabelFor,
    fmtDate: fmtDate
  };
})();
