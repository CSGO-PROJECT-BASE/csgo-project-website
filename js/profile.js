// Draws a player's profile page, and saves your own About card.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  function fmtDate(epochSeconds) {
    if (!epochSeconds) return '';
    return new Date(epochSeconds * 1000).toLocaleDateString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function el(id) { return document.getElementById(id); }
  // Also drops the "skeleton" loading-placeholder class (see the
  // .rank-readout-icon/.quick-value elements in profile.ejs) - same pattern
  // as js/home.js's setText, so real content and the error path (below)
  // both settle the shimmer instead of leaving it stuck.
  function setText(id, text) {
    const e = el(id);
    if (!e) return;
    e.textContent = text;
    e.classList.remove('skeleton');
  }

  // Moved to js/util.js (CSUtil.rankGroupFor/setRankGroupClass) so
  // js/leaderboard.js and js/matchHistory.js can share the same tier-group
  // logic instead of each re-deriving it. Thin local aliases so the rest of
  // this file reads the same as before.
  const rankGroupFor = window.CSUtil.rankGroupFor;
  const setRankGroupClass = window.CSUtil.setRankGroupClass;

  // Mirrors server/lib/rankTier.js's own TIERS list exactly (highest to
  // lowest) - needed client-side only to name the *next* tier up for the
  // meter's label ("210 ELO to A3"), which the API doesn't return on its
  // own. If the server's list ever changes, this needs to change with it.
  const TIERS = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3', 'E1', 'E2', 'E3'];
  function nextTierLabel(tier) {
    const idx = TIERS.indexOf(tier);
    return idx <= 0 ? 'Star' : TIERS[idx - 1];
  }

  // A short descriptive name per tier group (E/D/C/B/A/Star), shown next to
  // the raw tier code ("Tier B2 · Contender") so the rank badge reads as a
  // real competitive ladder rather than a bare letter-grade. Same name for
  // every player in that group - not a per-player stat.
  const TIER_GROUP_NAMES = {
    e: W('profile.js.group.e', 'Recruit'),
    d: W('profile.js.group.d', 'Challenger'),
    c: W('profile.js.group.c', 'Veteran'),
    b: W('profile.js.group.b', 'Contender'),
    a: W('profile.js.group.a', 'Elite'),
    star: W('profile.js.group.star', 'Legend')
  };

  // Draws the rank, or how far the placement matches are.
  function renderRankReadout(profile) {
    const readout = el('rankReadout');
    const meterWrap = el('rankReadoutMeterWrap');
    const meter = el('rankReadoutMeter');
    const icon = el('rankReadoutIcon');
    const labelCurrent = el('rankMeterLabelCurrent');
    const labelNext = el('rankMeterLabelNext');
    if (!profile || !profile.ratingVisible) {
      setRankGroupClass(readout, 'rank-readout', null);
      setRankGroupClass(icon, 'rank-readout-icon', null);
      setRankGroupClass(meter, 'rank-meter-fill', null);
      if (icon) {
        icon.classList.remove('skeleton');
        icon.classList.add('rank-readout-icon--pending');
        icon.innerHTML =
          '<svg viewBox="0 0 24 24" aria-hidden="true">' +
          '<rect x="5" y="11" width="14" height="10" rx="2.5" />' +
          '<path d="M8 11V7.5a4 4 0 0 1 8 0V11" />' +
          '<circle cx="12" cy="15.25" r="1.3" fill="currentColor" stroke="none" />' +
          '<path d="M12 16.8v1.7" />' +
          '</svg>';
      }
      setText('rankReadoutTitle', W('profile.js.inPlacements', 'In Placements'));
      const played = profile ? profile.placementMatchesPlayed : 0;
      const required = profile ? profile.placementMatchesRequired : 10;
      setText('rankReadoutMeta', W('profile.js.placementsPlayed', '{played}/{required} placement matches played', { played: played, required: required }));
      // Meter here tracks placement progress, not ELO-to-next-tier - no
      // "current tier / points to next tier" labels apply yet.
      if (labelCurrent) labelCurrent.textContent = '';
      if (labelNext) labelNext.textContent = W('profile.js.placementsShort', '{played}/{required} placements', { played: played, required: required });
      if (meterWrap && meter) {
        meterWrap.hidden = false;
        meterWrap.setAttribute('aria-label', W('profile.js.placementsPlayed', '{played}/{required} placement matches played', { played: played, required: required }));
        meter.style.width = `${Math.min(100, (played / required) * 100)}%`;
      }
      return;
    }

    const rating = profile.skillRating;
    const tier = profile.rankTier;
    const group = rankGroupFor(tier);

    if (icon) icon.classList.remove('rank-readout-icon--pending');
    setRankGroupClass(readout, 'rank-readout', group);
    setRankGroupClass(icon, 'rank-readout-icon', group);
    setRankGroupClass(meter, 'rank-meter-fill', group);
    setText('rankReadoutIcon', tier === 'Star' ? '★' : tier);
    setText('rankReadoutTitle', W('profile.js.tierTitle', 'Tier {tier} · {group}', { tier: tier, group: TIER_GROUP_NAMES[group] || '' }));
    setText('rankReadoutMeta', `${rating.toLocaleString()} ELO`);
    if (labelCurrent) labelCurrent.textContent = tier === 'Star' ? 'Star' : tier;
    if (meterWrap && meter) {
      if (tier === 'Star') {
        meterWrap.hidden = false;
        meterWrap.setAttribute('aria-label', W('profile.js.topRank', 'Top rank'));
        meter.style.width = '100%';
        if (labelNext) labelNext.textContent = W('profile.js.topRank', 'Top rank');
      } else {
        const bandFloor = Math.min(Math.floor(rating / 200) * 200, 2800);
        const progress = ((rating - bandFloor) / 200) * 100;
        const pointsToNext = bandFloor + 200 - rating;
        meterWrap.hidden = false;
        meterWrap.setAttribute('aria-label', W('profile.js.progress', '{n}% progress to next rank', { n: Math.round(progress) }));
        meter.style.width = `${progress}%`;
        if (labelNext) labelNext.textContent = W('profile.js.eloToNext', '{points} ELO to {tier}', { points: pointsToNext.toLocaleString(), tier: nextTierLabel(tier) });
      }
    }
  }

  function renderQuickStats(career) {
    setText('quickMatches', career ? String(career.matches) : '0');
    setText('quickWinRate', career && career.winRate != null ? `${career.winRate}%` : '—');
    setText('quickKd', career ? career.kd.toFixed(2) : '0.00');
  }

  // Five-axis "playstyle" snapshot for the radar chart (js/charts.js
  // renderRadar - already built and styled, just never wired up to a page
  // before now). Values are 0-100 so the chart component stays generic -
  // the ceilings below are rough, documented-as-such benchmarks for a
  // readable shape, not official ranks (25 kills/match, 100 ADR, and 2.5
  // K/D are all comfortably above what a strong competitive CS player
  // averages, so a great player fills most but not all of the web rather
  // than maxing every axis at 100).
  // Short labels for the chart itself (tight radial space at some card
  // widths clips full words like "Survival"/"Win Rate" no matter how the
  // plot radius is tuned) - the legend row below has room to wrap, so it
  // keeps the full names.
  const RADAR_AXES = [W('profile.js.axis.kills', 'Kills'), 'ADR', 'K/D', W('profile.js.axis.win', 'Win%'), W('profile.js.axis.surv', 'Surv')];
  const RADAR_LEGEND_LABELS = [W('profile.js.kills', 'Kills'), 'ADR', 'K/D', W('profile.js.winRate', 'Win Rate'), W('profile.js.survival', 'Survival')];
  function buildRadarStats(career) {
    const clamp = function (n) { return Math.max(0, Math.min(100, Math.round(n || 0))); };
    if (!career || !career.matches) {
      return RADAR_LEGEND_LABELS.map(function (label) { return { label: label, value: 0, raw: '—' }; });
    }
    const killsPerMatch = career.kills / career.matches;
    const deathsPerMatch = career.deaths / career.matches;
    const survival = clamp(100 - (deathsPerMatch / 25) * 100);
    return [
      { label: RADAR_LEGEND_LABELS[0], value: clamp((killsPerMatch / 25) * 100), raw: killsPerMatch.toFixed(1) },
      { label: 'ADR', value: clamp((career.adr / 100) * 100), raw: String(career.adr) },
      { label: 'K/D', value: clamp((career.kd / 2.5) * 100), raw: career.kd.toFixed(2) },
      { label: RADAR_LEGEND_LABELS[3], value: clamp(career.winRate), raw: career.winRate != null ? career.winRate + '%' : '—' },
      { label: RADAR_LEGEND_LABELS[4], value: survival, raw: survival + '%' }
    ];
  }

  // Overview tab's compact summary of the same five stats the Stats tab's
  // radar chart plots (buildRadarStats above) - horizontal bars instead of
  // a full chart, so the tab a visitor lands on first still shows a
  // playstyle snapshot without duplicating the radar's own space-hungry SVG.
  function renderOverviewPlaystyle(career) {
    const matchCountEl = el('playstyleMatchCount');
    if (matchCountEl) {
      matchCountEl.textContent = matchCount(career);
    }
    const barsEl = el('playstyleBars');
    if (!barsEl) return;
    const stats = buildRadarStats(career);
    // Width is per-stat dynamic data (0-100), so it can't be baked into a
    // fixed set of CSS classes the way the Project page's four known
    // roadmap percentages were - set via the CSSOM below instead of a
    // template-string style="" attribute, which the site's CSP (style-src
    // 'self', no unsafe-inline) silently blocks.
    barsEl.innerHTML = stats.map(function (s) {
      return `<div class="perf-bar-row">` +
        `<span class="perf-bar-label">${CSUtil.escapeHtml(s.label)}</span>` +
        `<span class="perf-bar-track"><span class="perf-bar-fill" data-width="${Number(s.value) || 0}"></span></span>` +
        `<span class="perf-bar-value">${CSUtil.escapeHtml(s.raw)}</span>` +
        `</div>`;
    }).join('');
    barsEl.querySelectorAll('[data-width]').forEach(function (fillEl) {
      fillEl.style.width = fillEl.dataset.width + '%';
    });
  }

  // Draws the stats.
  function renderStatsTab(career, profile, matches) {
    setText('tickerKd', career ? career.kd.toFixed(2) : '0.00');
    setText('tickerWinRate', career && career.winRate != null ? `${career.winRate}%` : '—');
    setText('tickerElo', profile && profile.ratingVisible ? profile.skillRating.toLocaleString() : '—');
    setText('tickerMatches', career ? String(career.matches) : '0');
    setText('tickerWins', career ? String(career.wins) : '0');
    setText('tickerLosses', career ? String(career.losses) : '0');

    const radarStats = buildRadarStats(career);
    setText('radarMatchCount', matchCount(career));
    const radarEl = el('radarChart');
    if (radarEl && window.CSCharts) {
      window.CSCharts.renderRadar(radarEl, RADAR_AXES, [
        { label: W('profile.js.you', 'You'), color: '#6394ff', values: radarStats.map(function (s) { return s.value; }), emphasis: true }
      ], W('profile.js.radarLabel', 'Playstyle performance radar'));
    }
    // Left empty when there's no career data - js/charts.js's renderRadar
    // already shows an empty-state message inside the chart itself for this
    // case, and a row of "0"s below it would contradict that instead of
    // reinforcing it.
    const radarStatsEl = el('radarStats');
    if (radarStatsEl) {
      radarStatsEl.innerHTML = (career && career.matches) ? radarStats.map(function (s) {
        return `<div class="radar-chart-stat"><span class="radar-chart-stat-value">${CSUtil.escapeHtml(s.raw)}</span><span class="radar-chart-stat-label">${CSUtil.escapeHtml(s.label)}</span></div>`;
      }).join('') : '';
    }

    const current = profile && profile.ratingVisible ? profile.skillRating.toLocaleString() + ' ELO' : W('profile.js.inPlacements', 'In Placements');
    setText('eloProgressionCurrent', current);
    const chartEl = document.querySelector('.elo-chart');
    if (!profile || !profile.ratingVisible) {
      // Rating is hidden while a player is still in placements - the label
      // above already reflects that, but the chart was still being built
      // from raw eloAfter values regardless, letting the real numbers leak
      // through the dots/tooltips. Show a placements-progress placeholder
      // instead of plotting anything.
      setText('eloProgressionLatestDate', '');
      if (chartEl && window.CSCharts) {
        const played = profile ? profile.placementMatchesPlayed : 0;
        const required = profile ? profile.placementMatchesRequired : 10;
        window.CSCharts.renderChartEmptyState(
          chartEl,
          W('profile.js.placementsPlayedDot', '{played}/{required} placement matches played.', { played: played, required: required }),
          W('profile.js.inPlacements', 'In Placements')
        );
      }
      return;
    }
    if (matches && matches.length) {
      setText('eloProgressionLatestDate', fmtDate(matches[0].timestamp));

      const points = matches
        .filter(function (m) { return !m.wasPlacementMatch && typeof m.eloAfter === 'number' && (!m.mode || m.mode === 'competitive'); })
        .slice()
        .reverse()
        .map(function (m) {
          return { date: fmtDate(m.timestamp), timestamp: m.timestamp, elo: m.eloAfter };
        });
      if (chartEl && window.CSCharts) {
        window.CSCharts.renderEloChart(chartEl, points);
      }
    }
  }

  function renderMatchHistory(matches) {
    if (window.CSMatchHistory) {
      window.CSMatchHistory.render(document.querySelector('.matches-table tbody'), matches);
    }
  }

  function countryName(code) {
    if (!code) return null;
    try {
      return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'region' }).of(code.toUpperCase()) || code;
    } catch (e) {
      return code;
    }
  }

  // The play style is saved in English (the form's values); show it in the page's language.
  const ROLE_KEYS = { 'Rifler': 'rifler', 'AWPer': 'awper', 'IGL': 'igl', 'Entry Fragger': 'entry', 'Support': 'support', 'Lurker': 'lurker', 'Anchor': 'anchor' };
  function roleName(value) {
    return ROLE_KEYS[value] ? W('profile.js.role.' + ROLE_KEYS[value], value) : value;
  }

  function matchCount(career) {
    const n = career ? career.matches : 0;
    return n === 1 ? W('profile.js.oneMatch', '1 match') : W('profile.js.matchesCount', '{n} matches', { n: n });
  }

  function renderAbout(about) {
    const data = about || {};
    setText('aboutCountry', countryName(data.country) || '—');
    setText('aboutFavoriteMap', data.favoriteMap || '—');
    setText('aboutPlayStyle', roleName(data.playStyle) || '—');
    setText('aboutJoined', data.joinedAt ? fmtDate(data.joinedAt) : '—');
  }

  let lastFocusedBeforeAboutModal = null;
  function setModalOpen(modal, open) {
    if (!modal) return;
    modal.hidden = !open;
    modal.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (open) {
      lastFocusedBeforeAboutModal = document.activeElement;
      const firstField = modal.querySelector('input, select, textarea, button');
      if (firstField) firstField.focus();
    } else if (lastFocusedBeforeAboutModal && typeof lastFocusedBeforeAboutModal.focus === 'function') {
      lastFocusedBeforeAboutModal.focus();
      lastFocusedBeforeAboutModal = null;
    }
  }

  // The window for changing your About card.
  function initEditAboutModal(getAbout, onSaved) {
    const modal = el('editAboutModal');
    const panel = modal ? modal.querySelector('.modal-panel') : null;
    const openBtn = el('editAboutBtn');
    const closeBtn = el('closeEditAboutModal');
    const cancelBtn = el('cancelEditAboutBtn');
    const form = el('editAboutForm');
    const saveBtn = el('saveAboutBtn');
    if (!modal || !openBtn || !form) return;

    if (window.CSUtil && CSUtil.trapFocus) {
      CSUtil.trapFocus(panel, function () { return !modal.hidden; });
    }

    const errorEl = el('editAboutError');
    function setError(message) {
      if (!errorEl) return;
      errorEl.textContent = message || '';
      errorEl.hidden = !message;
    }

    openBtn.addEventListener('click', function () {
      const about = getAbout() || {};
      el('aboutFavoriteMapInput').value = about.favoriteMap || '';
      el('aboutPlayStyleInput').value = about.playStyle || '';
      setError(null);
      setModalOpen(modal, true);
    });
    if (closeBtn) closeBtn.addEventListener('click', function () { setModalOpen(modal, false); });
    if (cancelBtn) cancelBtn.addEventListener('click', function () { setModalOpen(modal, false); });
    modal.addEventListener('click', function (e) { if (e.target === modal) setModalOpen(modal, false); });
    document.addEventListener('keydown', function (e) {
      if (!modal.hidden && e.key === 'Escape') setModalOpen(modal, false);
    });

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      const body = {
        favoriteMap: el('aboutFavoriteMapInput').value,
        playStyle: el('aboutPlayStyleInput').value
      };
      setError(null);
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = W('profile.js.saving', 'Saving…'); }
      try {
        const res = await fetch('/api/stats/about', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!res.ok) throw new Error('POST /api/stats/about failed with status ' + res.status);
        onSaved({
          favoriteMap: body.favoriteMap || null,
          playStyle: body.playStyle || null
        });
        setModalOpen(modal, false);
      } catch (err) {
        console.error('Error saving about info:', err);
        setError(W('profile.js.saveFailed', 'Could not save right now - please try again in a moment.'));
      } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = W('profile.js.save', 'Save'); }
      }
    });
  }

  // When viewing a friend's profile (set on <main data-view-steam-id> by
  // server/index.js's /pages/player.html route), the page fetches their data
  // instead of the signed-in user's, and skips every edit affordance - the
  // matching markup (edit button, modal, "view all matches" link) is already
  // absent server-side for this case, so this is just the data-fetch half.
  function viewSteamId() {
    const main = document.getElementById('main');
    return (main && main.dataset.viewSteamId) || null;
  }

  // Own-profile identity comes from js/user.js (data-current-user, also
  // drives the sidebar). Viewing someone else needs the HERO specifically
  // overridden to THEIR name/avatar without touching the sidebar's copy of
  // the signed-in user - hence the .profile-hero-scoped selectors here
  // instead of the global data-current-user ones.
  function renderViewedIdentity(personaName, avatarUrl) {
    const name = document.querySelector('.profile-hero [data-current-user="name"]');
    if (name) name.textContent = personaName || W('profile.js.player', 'Player');
    const avatar = document.querySelector('.profile-hero [data-current-user="avatar"]');
    CSUtil.setAvatar(avatar, avatarUrl, personaName ? W('profile.js.avatarOf', '{name}\'s avatar', { name: personaName }) : '');
  }

  async function wireInventoryButton(viewingSteamId) {
    const btn = document.getElementById('profileInventoryBtn');
    if (!btn) return;
    if (viewingSteamId) {
      btn.href = '/pages/inventory.html?steamId=' + encodeURIComponent(viewingSteamId);
      return;
    }
    try {
      if (window.CSAuth && window.CSAuth.getCurrentUser) {
        const me = await window.CSAuth.getCurrentUser();
        if (me && me.steamId) btn.href = '/pages/inventory.html?steamId=' + encodeURIComponent(me.steamId);
      }
    } catch (e) {
      console.error('Error resolving own steamId for inventory link:', e);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    let currentAbout = null;
    const viewingSteamId = viewSteamId();
    wireInventoryButton(viewingSteamId);

    if (!viewingSteamId) {
      initEditAboutModal(
        function () { return currentAbout; },
        function (updated) {
          currentAbout = Object.assign({}, currentAbout, updated);
          renderAbout(currentAbout);
        }
      );
    }

    // Staff green, Supporter blue, Supporter+ gold: the name takes the
    // colour and a small badge says which. Staff wins the name colour.
    function renderFlair(flair) {
      const nameEl = el('profileName');
      const badges = el('profileFlair');
      if (!nameEl || !badges || !flair) return;
      const membership = flair.role === 'supporter' ? 'Supporter+' : flair.role === 'donator' ? 'Supporter' : '';
      const membershipClass = flair.role === 'supporter' ? 'plus' : 'supporter';
      nameEl.classList.remove('flair-name--staff', 'flair-name--supporter', 'flair-name--plus');
      if (flair.staff) nameEl.classList.add('flair-name--staff');
      else if (membership) nameEl.classList.add('flair-name--' + membershipClass);
      badges.textContent = '';
      const add = (text, kind) => {
        const badge = document.createElement('span');
        badge.className = 'flair-badge flair-badge--' + kind;
        badge.textContent = text;
        // Supporter+ is a name: it reads left to right on an Arabic page too (not +Supporter).
        if (kind !== 'staff') badge.dir = 'ltr';
        badges.appendChild(badge);
      };
      if (flair.staff) add(W('profile.js.admin', 'Admin'), 'staff');
      if (membership) add(membership, membershipClass);
      badges.hidden = badges.childElementCount === 0;
    }

    (async function () {
      try {
        const url = viewingSteamId ? `/api/stats/player/${viewingSteamId}` : '/api/stats/me';
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('GET ' + url + ' failed with status ' + res.status);
        const { profile, career, matches, about, personaName, avatarUrl, flair } = await res.json();

        if (viewingSteamId) renderViewedIdentity(personaName, avatarUrl);
        renderFlair(flair);

        currentAbout = about || null;
        renderRankReadout(profile);
        renderQuickStats(career);
        renderOverviewPlaystyle(career);
        renderStatsTab(career, profile, matches);
        renderMatchHistory(matches);
        renderAbout(currentAbout);
        setText('profileMemberSince', currentAbout && currentAbout.joinedAt ? W('profile.js.joined', 'Joined {date}', { date: fmtDate(currentAbout.joinedAt) }) : '');
      } catch (e) {
        console.error('Error loading profile stats:', e);
        // Previously only touched rankReadoutTitle, leaving quick stats, the
        // About card, and both charts stuck on their initial "–"/"—"
        // placeholders indefinitely with no visible signal anything had gone
        // wrong. Now surfaces a toast and settles every stuck field into an
        // explicit "unavailable" state instead of an ambiguous frozen one.
        if (window.CSUtil && CSUtil.showToast) {
          CSUtil.showToast(W('profile.js.loadFailed', 'Could not load profile stats - please try again in a moment.'), 'error');
        }
        setText('rankReadoutTitle', W('profile.js.unavailable', 'Unavailable'));
        setText('quickMatches', '—');
        setText('quickWinRate', '—');
        setText('quickKd', '—');
        renderAbout(null);
        const playstyleBarsEl = el('playstyleBars');
        if (playstyleBarsEl) playstyleBarsEl.innerHTML = '<p class="empty-state"><span class="empty-state-title">' + W('profile.js.unavailable', 'Unavailable') + '</span></p>';
        const matchesBody = document.querySelector('.matches-table tbody');
        if (matchesBody && window.CSMatchHistory) window.CSMatchHistory.renderError(matchesBody);
      }
    })();
  });
})();
