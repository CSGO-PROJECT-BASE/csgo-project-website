// The leaderboard page: loads the list and searches it.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  // The leaderboard has one ladder per game mode, the same three as the
  // launcher (5 Oct 2026): Competitive 5v5 and Wingman 2v2 rank players by
  // their rating in that mode; League ranks teams by league points.

  const STORAGE_KEY = 'cs-leaderboard-mode';
  const MODES = {
    competitive: {
      title: W('leaderboard.js.competitiveTitle', 'Competitive 5v5'),
      subtitle: W('leaderboard.js.competitiveSub', 'Rating from ranked 5v5 matches. You join after 10 placement matches.'),
      emptyTitle: W('leaderboard.js.competitiveEmpty', 'No ranked players yet'),
      emptyBody: W('leaderboard.js.competitiveEmptyBody', 'Ratings appear here once players finish their 10 placement matches.'),
      notListed: W('leaderboard.js.competitiveNotListed', 'You are not on this list yet. It shows the top 200 players who have finished their 10 placement matches.'),
      search: W('leaderboard.js.findPlayer', 'Find a player…')
    },
    wingman: {
      title: W('leaderboard.js.wingmanTitle', 'Wingman 2v2'),
      subtitle: W('leaderboard.js.wingmanSub', 'Wingman has its own rating and its own 10 placement matches, separate from 5v5.'),
      emptyTitle: W('leaderboard.js.wingmanEmpty', 'No ranked Wingman players yet'),
      emptyBody: W('leaderboard.js.wingmanEmptyBody', 'Wingman ratings appear here once players finish their 10 Wingman placement matches.'),
      notListed: W('leaderboard.js.wingmanNotListed', 'You are not on this list yet. It shows the top 200 players who have finished their 10 Wingman placement matches.'),
      search: W('leaderboard.js.findPlayer', 'Find a player…')
    },
    league: {
      title: W('leaderboard.js.leagueTitle', 'League'),
      subtitle: W('leaderboard.js.leagueSub', 'Teams ranked by league points this season. League matches do not change your 5v5 rating.'),
      emptyTitle: W('leaderboard.js.leagueEmpty', 'No league results yet'),
      emptyBody: W('leaderboard.js.leagueEmptyBody', 'Teams appear here once they have played a League match this season.'),
      search: W('leaderboard.js.findTeam', 'Find a team…')
    }
  };
  function headCell(name, text) {
    return '<th scope="col" class="lb-c-' + name + '">' + text + '</th>';
  }
  const PLAYER_HEAD = headCell('rank', W('leaderboard.js.rank', 'Rank')) + headCell('name', W('leaderboard.js.player', 'Player')) + headCell('tier', W('leaderboard.js.tier', 'Tier')) +
    headCell('main', W('leaderboard.js.rating', 'Rating')) + headCell('extra', W('leaderboard.js.winRate', 'Win Rate')) + headCell('extra', W('leaderboard.js.matches', 'Matches'));
  const TEAM_HEAD = headCell('rank', W('leaderboard.js.rank', 'Rank')) + headCell('name', W('leaderboard.js.team', 'Team')) + headCell('main', W('leaderboard.js.points', 'Points')) +
    headCell('extra', W('leaderboard.js.won', 'Won')) + headCell('extra', W('leaderboard.js.lost', 'Lost')) + headCell('extra', W('leaderboard.js.roundDiff', 'Round difference'));

  function profileUrlFor(steamId) {
    return '/pages/player.html?steamId=' + encodeURIComponent(steamId);
  }

  function setTierChip(el, tier) {
    if (!el) return;
    CSUtil.setRankGroupClass(el, 'tier-chip', CSUtil.rankGroupFor(tier));
    el.textContent = tier || '';
  }

  // The top three get the same quiet gold, silver and bronze number the
  // launcher's Rankings page uses. Everyone else is a plain number.
  function rankCell(rank) {
    const medal = ['gold', 'silver', 'bronze'][rank - 1];
    return '<td class="lb-c-rank"><span class="lb-pos' + (medal ? ' lb-pos--' + medal : '') + '">' + rank + '</span></td>';
  }

  function emptyRow(title, body) {
    return '<tr class="lb-empty"><td colspan="6"><div class="empty-state"><span class="empty-state-title">' + CSUtil.escapeHtml(title) + '</span>' +
      (body ? '<span class="empty-state-body">' + CSUtil.escapeHtml(body) + '</span>' : '') + '</div></td></tr>';
  }

  document.addEventListener('DOMContentLoaded', function () {
    const tbody = document.getElementById('leaderboardTableBody');
    const headRow = document.getElementById('leaderboardHeadRow');
    const ownBar = document.getElementById('leaderboardOwn');
    const ownText = document.getElementById('leaderboardOwnText');
    const searchInput = document.getElementById('leaderboardSearch');
    const jumpToMeBtn = document.getElementById('leaderboardJumpToMe');
    const modeButtons = Array.prototype.slice.call(document.querySelectorAll('#leaderboardModes [data-mode]'));
    const titleEl = document.getElementById('leaderboardTitle');
    const subtitleEl = document.getElementById('leaderboardSubtitle');
    if (!tbody) return;

    let currentMode = 'competitive';
    let currentUserRow = null;
    let noResultsRow = null;
    let requestNumber = 0;
    const userPromise = (window.CSAuth && window.CSAuth.getCurrentUser) ? window.CSAuth.getCurrentUser() : Promise.resolve(null);

    function filterRows(query) {
      const q = query.trim().toLowerCase();
      let anyVisible = false;
      Array.prototype.forEach.call(tbody.querySelectorAll('tr[data-player-name]'), function (tr) {
        const isMatch = !q || tr.dataset.playerName.indexOf(q) !== -1;
        tr.hidden = !isMatch;
        if (isMatch) anyVisible = true;
      });
      if (noResultsRow) noResultsRow.hidden = !q || anyVisible;
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () { filterRows(searchInput.value); });
    }
    if (jumpToMeBtn) {
      jumpToMeBtn.addEventListener('click', function () {
        if (!currentUserRow) return;
        if (searchInput && searchInput.value) {
          searchInput.value = '';
          filterRows('');
        }
        const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        currentUserRow.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
        const link = currentUserRow.querySelector('a');
        if (link) link.focus({ preventScroll: true });
      });
    }

    function addNoResultsRow(label) {
      noResultsRow = document.createElement('tr');
      noResultsRow.hidden = true;
      noResultsRow.className = 'lb-empty';
      noResultsRow.innerHTML = '<td colspan="6"><div class="empty-state"><span class="empty-state-title">' + label + '</span></div></td>';
      tbody.appendChild(noResultsRow);
      if (searchInput && searchInput.value) filterRows(searchInput.value);
    }

    // "You are #17", or why you are not on the list yet.
    function renderOwn(players, currentUser, info) {
      if (!ownBar || !ownText || !currentUser) return;
      const at = players.findIndex(function (p) { return p.steamId === currentUser.steamId; });
      ownBar.hidden = false;
      if (jumpToMeBtn) jumpToMeBtn.hidden = at === -1;
      if (at === -1) {
        ownText.textContent = info.notListed;
        return;
      }
      const me = players[at];
      ownText.innerHTML = '<span class="lb-own-label">' + CSUtil.escapeHtml(W('leaderboard.js.yourPlace', 'Your place')) + '</span> <strong class="lb-own-rank">#' + (at + 1).toLocaleString() + '</strong> ' +
        '<span class="lb-own-more">' + CSUtil.escapeHtml(W('leaderboard.js.ratingN', '{n} rating', { n: me.skillRating.toLocaleString() })) + '</span>';
    }

    function renderPlayers(players, currentUser, info) {
      if (!players || !players.length) {
        tbody.innerHTML = emptyRow(info.emptyTitle, info.emptyBody);
        return;
      }
      renderOwn(players, currentUser, info);
      tbody.innerHTML = players.map(function (p, i) {
        const isYou = Boolean(currentUser && currentUser.steamId === p.steamId);
        const rawName = p.personaName || p.steamId;
        const winRate = p.winRate != null ? p.winRate + '%' : '—';
        const matches = Number(p.matches) || 0;
        // The line under the name is for phones, where the last two columns
        // do not fit. Only one of the two is ever shown (css/leaderboard.css).
        const more = matches ? W('leaderboard.js.wonPlayed', '{rate} won, {n} played', { rate: winRate, n: matches.toLocaleString() }) : W('leaderboard.js.noMatches', 'No matches yet');
        return `
          <tr${isYou ? ' class="is-you"' : ''} data-player-name="${CSUtil.escapeHtml(rawName.toLowerCase())}">
            ${rankCell(i + 1)}
            <td class="lb-c-name">
              <a class="lb-player" href="${profileUrlFor(p.steamId)}">
                <span class="avatar lb-avatar">${CSUtil.avatarImgMarkup(p.avatarUrl, '', 'loading="lazy"')}</span>
                <span class="lb-who">
                  <span class="lb-name-line"><span class="lb-name">${CSUtil.escapeHtml(rawName)}</span>${isYou ? '<span class="lb-you-tag">' + CSUtil.escapeHtml(W('leaderboard.js.you', 'You')) + '</span>' : ''}</span>
                  <span class="lb-more">${more}</span>
                </span>
              </a>
            </td>
            <td class="lb-c-tier"><span class="tier-chip"></span></td>
            <td class="lb-c-main">${p.skillRating.toLocaleString()}</td>
            <td class="lb-c-extra">${winRate}</td>
            <td class="lb-c-extra">${matches.toLocaleString()}</td>
          </tr>
        `;
      }).join('');

      Array.prototype.forEach.call(tbody.querySelectorAll('tr'), function (tr, i) {
        setTierChip(tr.querySelector('.tier-chip'), players[i].rankTier);
      });
      currentUserRow = tbody.querySelector('tr.is-you');
      addNoResultsRow(CSUtil.escapeHtml(W('leaderboard.js.noPlayersMatch', 'No players match your search')));
    }

    function renderTeams(teams, info) {
      if (!teams || !teams.length) {
        tbody.innerHTML = emptyRow(info.emptyTitle, info.emptyBody);
        return;
      }
      tbody.innerHTML = teams.map(function (t, i) {
        const diff = t.roundDiff > 0 ? '+' + t.roundDiff : String(t.roundDiff);
        return `
          <tr data-player-name="${CSUtil.escapeHtml((t.name + ' ' + t.tag).toLowerCase())}">
            ${rankCell(i + 1)}
            <td class="lb-c-name">
              <span class="lb-player">
                <span class="lb-team-tag">${CSUtil.escapeHtml(t.tag || '–')}</span>
                <span class="lb-who">
                  <span class="lb-name-line"><span class="lb-name">${CSUtil.escapeHtml(t.name)}</span></span>
                  <span class="lb-more">${t.wins} won, ${t.losses} lost, rounds ${diff}</span>
                </span>
              </span>
            </td>
            <td class="lb-c-main">${t.points.toLocaleString()}</td>
            <td class="lb-c-extra">${t.wins}</td>
            <td class="lb-c-extra">${t.losses}</td>
            <td class="lb-c-extra">${diff}</td>
          </tr>
        `;
      }).join('');
      addNoResultsRow(CSUtil.escapeHtml(W('leaderboard.js.noTeamsMatch', 'No teams match your search')));
    }

    async function load(mode) {
      const info = MODES[mode] || MODES.competitive;
      const thisRequest = ++requestNumber;
      currentMode = mode;
      currentUserRow = null;
      noResultsRow = null;

      modeButtons.forEach(function (btn) {
        const on = btn.dataset.mode === mode;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      if (titleEl) titleEl.textContent = info.title;
      if (subtitleEl) subtitleEl.textContent = info.subtitle;
      if (headRow) headRow.innerHTML = mode === 'league' ? TEAM_HEAD : PLAYER_HEAD;
      if (ownBar) ownBar.hidden = true;
      if (jumpToMeBtn) jumpToMeBtn.hidden = true;
      if (searchInput) {
        searchInput.value = '';
        searchInput.placeholder = info.search;
      }

      try {
        const [res, currentUser] = await Promise.all([
          fetch('/api/stats/leaderboard?mode=' + encodeURIComponent(mode), { credentials: 'same-origin' }),
          userPromise
        ]);
        if (thisRequest !== requestNumber) return; // a newer tab was picked meanwhile
        if (!res.ok) throw new Error('GET /api/stats/leaderboard failed with status ' + res.status);
        const data = await res.json();
        if (thisRequest !== requestNumber) return;

        if (mode === 'league') {
          if (subtitleEl && data.season && data.season.name) {
            subtitleEl.textContent = W('leaderboard.js.seasonSub', '{season}. Teams ranked by league points. League matches do not change your 5v5 rating.', { season: data.season.name });
          }
          renderTeams(data.teams, info);
        } else {
          renderPlayers(data.players, currentUser, info);
        }
      } catch (e) {
        if (thisRequest !== requestNumber) return;
        console.error('Error loading leaderboard:', e);
        tbody.innerHTML = emptyRow(W('leaderboard.js.failed', 'Couldn’t load the leaderboard'), W('leaderboard.js.tryAgain', 'Try again in a moment.'));
      }
    }

    modeButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const mode = btn.dataset.mode;
        if (mode === currentMode && requestNumber > 0) return;
        try { localStorage.setItem(STORAGE_KEY, mode); } catch (e) { /* remembering the tab is optional */ }
        load(mode);
      });
    });

    let startMode = 'competitive';
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && MODES[saved]) startMode = saved;
    } catch (e) { /* storage blocked: start on Competitive */ }
    load(startMode);
  });
})();
