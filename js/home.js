// Fills the signed-in home page: rank, last matches, top of the leaderboard,
// friends online.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  // Matches js/friends.js's own definition of "online" - a friend counts as
  // active if they were seen on the app within the last 5 minutes.
  const ONLINE_WINDOW_SECONDS = 5 * 60;

  function el(id) { return document.getElementById(id); }
  // Also drops the "skeleton" placeholder class (see app.ejs's stat-strip
  // markup + the .stat-tile-value.skeleton rule in components.css) - every
  // call here is either real data landing or the error fallback below, so
  // this is the one place that needs to happen regardless of which.
  function setText(id, text) {
    const e = el(id);
    if (!e) return;
    e.textContent = text;
    e.classList.remove('skeleton');
  }

  function fmtRelative(epochSeconds) {
    if (!epochSeconds) return '';
    const diffMs = Date.now() - epochSeconds * 1000;
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return W('app.js.justNow', 'just now');
    if (mins < 60) return W('app.js.minsAgo', '{n}m ago', { n: mins });
    const hours = Math.floor(mins / 60);
    if (hours < 24) return W('app.js.hoursAgo', '{n}h ago', { n: hours });
    return W('app.js.daysAgo', '{n}d ago', { n: Math.floor(hours / 24) });
  }

  function emptyState(title, body) {
    return `<p class="empty-state"><span class="empty-state-title">${title}</span>` +
      (body ? `<span class="empty-state-body">${body}</span>` : '') + '</p>';
  }

  // Up-to-2-letter monogram for a match row's map tile (e.g. "Mirage" -> "MI",
  // "Dust II" -> "DI") - a neutral stand-in for a real map thumbnail, since
  // assets/maps only has art for 4 of the game's map pool and every match
  // row needs to render something regardless of which map it was.
  function mapAbbrev(label) {
    const words = String(label || '').trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return (words[0] || '—').slice(0, 2).toUpperCase();
  }

  const ARROW_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>';
  const ARROW_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7" /></svg>';

  // --- Recent matches ------------------------------------------------

  // Draws the last matches.
  function renderMatches(matches) {
    const container = el('dashboardMatches');
    if (!container) return;
    if (!matches || !matches.length) {
      container.innerHTML = emptyState(W('app.js.noMatches', 'No matches yet'), W('app.js.noMatchesBody', 'Play a match to see your recent results here.'));
      return;
    }
    const mapLabelFor = (window.CSMatchHistory && window.CSMatchHistory.mapLabelFor) || function () { return '—'; };
    const escapeHtml = window.CSUtil ? window.CSUtil.escapeHtml : function (s) { return s; };
    container.innerHTML = matches.map(function (m) {
      // A tied match is a real third outcome (equal rounds won/lost, most
      // often a forfeited/disconnected match) - collapsing it into "loss"
      // used to show it as a Loss here.
      const result = m.result === 'win' ? 'win' : m.result === 'tie' ? 'tie' : 'loss';
      const resultLabel = result === 'win' ? W('app.js.win', 'Win') : result === 'tie' ? W('app.js.tie', 'Tie') : W('app.js.loss', 'Loss');
      const eloUp = m.eloDelta > 0;
      // Placement matches never show a rating change, the same as the
      // launcher. The server already strips the number; this is the label.
      const isPlacement = m.wasPlacementMatch || m.eloDelta === null || m.eloDelta === undefined;
      const modeTag = m.mode === 'wingman' ? ' &middot; ' + W('app.js.wingman', 'Wingman') : m.mode === 'league' ? ' &middot; ' + W('app.js.league', 'League') : '';
      const eloCell = isPlacement
        ? '<span class="match-row-elo match-row-elo--placement">' + W('app.js.placement', 'Placement') + '</span>'
        : `<span class="match-row-elo num ${eloUp ? 'is-up' : 'is-down'}">${eloUp ? ARROW_UP : ARROW_DOWN}${Math.abs(m.eloDelta)}</span>`;
      const mapName = escapeHtml(mapLabelFor(m));
      return `
        <div class="match-row">
          <span class="match-row-bar match-row-bar--${result}" aria-hidden="true"></span>
          <span class="match-row-mapicon" aria-hidden="true">${escapeHtml(mapAbbrev(mapLabelFor(m)))}</span>
          <span class="match-row-map">
            <span class="match-row-map-name">${mapName}</span>
            <span class="match-row-meta">
              <span class="match-row-result is-${result}">${resultLabel}</span>
              &middot; ${fmtRelative(m.timestamp)}${modeTag}
            </span>
          </span>
          <span class="match-row-score num">${m.roundsWon}&ndash;${m.roundsLost}</span>
          <span class="match-row-kd num">${m.kills}/${m.deaths}</span>
          ${eloCell}
        </div>
      `;
    }).join('');
  }

  function renderMatchesSkeleton() {
    const container = el('dashboardMatches');
    if (!container) return;
    container.innerHTML = new Array(3).fill(
      '<div class="match-row match-row--skeleton" aria-hidden="true">' +
      '<span class="skeleton match-row-skel match-row-skel--bar"></span>' +
      '<span class="skeleton match-row-skel match-row-skel--mapicon"></span>' +
      '<span class="skeleton match-row-skel match-row-skel--map"></span>' +
      '<span class="skeleton match-row-skel match-row-skel--score"></span>' +
      '<span class="skeleton match-row-skel match-row-skel--elo"></span>' +
      '</div>'
    ).join('');
  }

  function renderMatchesError() {
    const container = el('dashboardMatches');
    if (!container) return;
    container.innerHTML = emptyState(W('app.js.matchesFailed', 'Couldn’t load your matches'), W('app.js.tryAgain', 'Please try again in a moment.'));
  }

  // --- Identity hero rank chip -----------------------------------------

  // Draws the rank.
  function renderRankChip(profile) {
    const chip = el('homeRankChip');
    const icon = el('homeRankIcon');
    if (!chip) return;
    chip.classList.remove('skeleton');
    chip.hidden = false;
    // ratingVisible && skillRating is finite - guarding both keeps the
    // dashboard safe if the server ever returns visible:true with a null
    // skillRating (data race, backfill lag) instead of throwing and blanking
    // the whole card.
    if (!profile || !profile.ratingVisible || !Number.isFinite(profile.skillRating)) {
      // Still in placements - same "X/Y Placement Matches" wording already
      // used for #homeEloValue/#homeEloLabel above, instead of hiding this
      // whole chip and leaving a blank gap on the card (what happened
      // before this fix, for every player who hasn't finished placements).
      if (window.CSUtil) window.CSUtil.setRankGroupClass(icon, 'tier-chip', null);
      if (icon) icon.textContent = '–';
      const played = profile ? profile.placementMatchesPlayed : 0;
      const required = profile ? profile.placementMatchesRequired : 10;
      setText('homeRankTier', W('app.js.inPlacements', 'In Placements'));
      setText('homeRankElo', W('app.js.playedOf', '{played}/{required} played', { played: played, required: required }));
      return;
    }
    const group = window.CSUtil ? window.CSUtil.rankGroupFor(profile.rankTier) : null;
    if (window.CSUtil) window.CSUtil.setRankGroupClass(icon, 'tier-chip', group);
    if (icon) icon.textContent = profile.rankTier === 'Star' ? '★' : profile.rankTier;
    setText('homeRankTier', W('app.js.tier', 'Tier {tier}', { tier: profile.rankTier }));
    setText('homeRankElo', W('app.js.elo', '{n} ELO', { n: profile.skillRating.toLocaleString() }));
  }

  // --- Identity hero tags (match count / member since) ------------------

  // Draws the small labels under your name.
  function renderHeroTags(career, joinedAt) {
    const matchesTag = el('homeMatchesTag');
    let matchesShown = false;
    if (matchesTag) {
      if (career && career.matches > 0) {
        setText('homeMatchesTag', W('app.js.matchesTag', '{n} Matches', { n: career.matches.toLocaleString() }));
        matchesTag.hidden = false;
        matchesShown = true;
      } else {
        matchesTag.hidden = true;
      }
    }
    const joinedTag = el('homeJoinedTag');
    let joinedShown = false;
    if (joinedTag) {
      if (joinedAt) {
        const year = new Date(joinedAt * 1000).getFullYear();
        setText('homeJoinedTag', W('app.js.memberSince', 'Member since {year}', { year: year }));
        joinedTag.hidden = false;
        joinedShown = true;
      } else {
        joinedTag.hidden = true;
      }
    }
    // Plain-text tags (no border/background - see css/app.css's .id-tag)
    // read as one run-on phrase with nothing between them otherwise. Driven
    // by JS rather than a CSS adjacency selector so a dangling separator
    // can't show up when only one of the two tags is actually visible.
    const sep = el('homeTagsSep');
    if (sep) sep.hidden = !(matchesShown && joinedShown);
  }

  // --- Leaderboard position -------------------------------------------

  // Draws the part of the leaderboard round you.
  function renderRank(players, myIndex) {
    const container = el('dashboardRank');
    if (!container) return;
    if (myIndex === -1 || !players || !players.length) {
      container.innerHTML = emptyState(W('app.js.notRanked', 'Not ranked yet'), W('app.js.notRankedBody', 'Finish your placement matches to join the leaderboard.'));
      return;
    }
    const escapeHtml = window.CSUtil ? window.CSUtil.escapeHtml : function (s) { return s; };
    const avatarImg = window.CSUtil ? window.CSUtil.avatarImgMarkup : function () { return ''; };
    // A couple of rows above the player (context, not a full board) plus
    // their own highlighted row - matches the compact "nearby standings"
    // preview rather than a bare rank number.
    const start = Math.max(0, myIndex - 3);
    const neighbors = players.slice(start, myIndex);
    const rowsHtml = neighbors.map(function (p, i) {
      const rank = start + i + 1;
      const name = p.personaName || p.steamId;
      return `
        <div class="lb-row">
          <span class="lb-rank num">${rank}</span>
          <span class="avatar avatar--xs">${avatarImg(p.avatarUrl, name)}</span>
          <span class="lb-row-name">${escapeHtml(name)}</span>
          <span class="lb-row-elo num">${p.skillRating.toLocaleString()}</span>
        </div>
      `;
    }).join('');
    const me = players[myIndex];
    container.innerHTML = rowsHtml +
      `<div class="lb-you">
        <div>
          <p class="lb-you-label">${W('app.js.yourRank', 'Your rank')}</p>
          <p class="lb-you-value num">#${(myIndex + 1).toLocaleString()}</p>
        </div>
        <span class="lb-you-elo num">${W('app.js.elo', '{n} ELO', { n: me.skillRating.toLocaleString() })}</span>
      </div>`;
  }

  function renderRankSkeleton() {
    const container = el('dashboardRank');
    if (!container) return;
    container.innerHTML =
      '<span class="skeleton dashboard-rank-skel dashboard-rank-skel--value"></span>' +
      '<span class="skeleton dashboard-rank-skel dashboard-rank-skel--meta"></span>';
  }

  function renderRankError() {
    const container = el('dashboardRank');
    if (!container) return;
    container.innerHTML = emptyState(W('app.js.lbFailed', 'Couldn’t load the leaderboard'), W('app.js.tryAgain', 'Please try again in a moment.'));
  }

  // --- Friends online ---------------------------------------------------

  // Draws the friends who are online.
  function renderFriends(friends) {
    const container = el('dashboardFriends');
    if (!container) return;
    const accepted = friends.filter(function (f) { return f.state === 'accepted'; });
    const online = accepted.filter(function (f) {
      return f.lastSeenAt && (Date.now() / 1000 - f.lastSeenAt) < ONLINE_WINDOW_SECONDS;
    });
    if (!accepted.length) {
      container.innerHTML = emptyState(W('app.js.noFriends', 'No friends yet'), W('app.js.noFriendsBody', 'Add friends to see who’s online.'));
      return;
    }
    if (!online.length) {
      container.innerHTML = emptyState(W('app.js.noFriendsOnline', 'No friends online'), W('app.js.noneActive', '0 of {total} friends active right now.', { total: accepted.length }));
      return;
    }
    const avatarImg = window.CSUtil ? window.CSUtil.avatarImgMarkup : function () { return ''; };
    const escapeHtml = window.CSUtil ? window.CSUtil.escapeHtml : function (s) { return s; };
    // Each online friend is listed once, with a name. The rest are counted.
    const shown = online.slice(0, 5);
    const rowsHtml = shown.map(function (f) {
      const name = f.personaName || f.steamId;
      return `
        <a class="friend-row" href="/pages/player.html?steamId=${encodeURIComponent(f.steamId)}">
          <span class="friend-row-avatar"><span class="avatar avatar--sm">${avatarImg(f.avatarUrl, '')}</span><span class="friend-row-dot" aria-hidden="true"></span></span>
          <span class="friend-row-name">${escapeHtml(name)}</span>
          <span class="friend-row-status">${W('app.js.online', 'Online')}</span>
        </a>
      `;
    }).join('');
    const more = online.length - shown.length;
    container.innerHTML =
      `<p class="dashboard-friends-count">${W('app.js.friendsCount', '{online} of {total} friends online now', { online: online.length, total: accepted.length })}</p>` +
      rowsHtml +
      (more > 0 ? `<a class="dashboard-panel-link dashboard-friends-more" href="/pages/friends.html">${W('app.js.andMore', 'and {n} more', { n: more })}</a>` : '');
  }

  function renderFriendsSkeleton() {
    const container = el('dashboardFriends');
    if (!container) return;
    container.innerHTML = new Array(3).fill(
      '<div class="friend-row" aria-hidden="true"><span class="avatar avatar--sm skeleton"></span>' +
      '<span class="skeleton friend-row-skel"></span></div>'
    ).join('');
  }

  function renderFriendsError() {
    const container = el('dashboardFriends');
    if (!container) return;
    container.innerHTML = emptyState(W('app.js.friendsFailed', 'Couldn’t load friends'), W('app.js.tryAgain', 'Please try again in a moment.'));
  }

  document.addEventListener('DOMContentLoaded', function () {
    renderMatchesSkeleton();
    renderRankSkeleton();
    renderFriendsSkeleton();

    (async function () {
      try {
        const res = await fetch('/api/stats/home-summary', { credentials: 'same-origin' });
        if (!res.ok) throw new Error('GET /api/stats/home-summary failed with status ' + res.status);
        const { profile, recentMatches, career, joinedAt } = await res.json();

        if (profile && profile.ratingVisible && Number.isFinite(profile.skillRating)) {
          setText('homeEloValue', profile.skillRating.toLocaleString());
          setText('homeEloLabel', W('app.js.eloRank', 'ELO · Rank {tier}', { tier: profile.rankTier }));
        } else {
          const played = profile ? profile.placementMatchesPlayed : 0;
          const required = profile ? profile.placementMatchesRequired : 10;
          setText('homeEloValue', `${played}/${required}`);
          setText('homeEloLabel', W('app.js.placementMatches', 'Placement Matches'));
        }
        renderRankChip(profile);
        renderHeroTags(career, joinedAt);

        if (career && career.matches > 0) {
          setText('homeWinRateValue', `${career.winRate}%`);
          setText('homeKdValue', career.kd.toFixed(2));
        } else {
          setText('homeWinRateValue', '—');
          setText('homeKdValue', '—');
        }

        // Real ELO change from the most recent match, if there is one and
        // the player's rating is visible (placement players have no
        // meaningful ELO chip to attach a delta to).
        const eloDelta = el('homeEloDelta');
        if (eloDelta) {
          const last = recentMatches && recentMatches.length ? recentMatches[0] : null;
          // Only a rated competitive match moves the number on this tile.
          if (profile && profile.ratingVisible && last && typeof last.eloDelta === 'number' && (!last.mode || last.mode === 'competitive')) {
            const delta = last.eloDelta;
            const up = delta > 0;
            eloDelta.textContent = `${up ? '+' : ''}${delta}`;
            eloDelta.classList.toggle('is-up', up);
            eloDelta.classList.toggle('is-down', !up);
            eloDelta.hidden = false;
          } else {
            eloDelta.hidden = true;
          }
        }

        renderMatches(recentMatches);
      } catch (e) {
        console.error('Error loading home summary:', e);
        // Previously only the *Label spans were touched here, so a failed
        // fetch left the *Value spans stuck on their skeleton placeholder
        // indefinitely instead of settling into a visible "stats didn't
        // load" state.
        setText('homeEloValue', '—');
        setText('homeEloLabel', W('app.js.unavailable', 'Unavailable'));
        setText('homeWinRateValue', '—');
        setText('homeKdValue', '—');
        const matchesTag = el('homeMatchesTag');
        if (matchesTag) matchesTag.hidden = true;
        const joinedTag = el('homeJoinedTag');
        if (joinedTag) joinedTag.hidden = true;
        renderMatchesError();
      }
    })();

    (async function () {
      try {
        const [lbRes, me] = await Promise.all([
          fetch('/api/stats/leaderboard', { credentials: 'same-origin' }),
          (window.CSAuth && window.CSAuth.getCurrentUser) ? window.CSAuth.getCurrentUser() : Promise.resolve(null)
        ]);
        if (!lbRes.ok) throw new Error('GET /api/stats/leaderboard failed with status ' + lbRes.status);
        const { players } = await lbRes.json();
        const idx = (me && players) ? players.findIndex(function (p) { return p.steamId === me.steamId; }) : -1;
        setText('homeRankValue', idx === -1 ? '—' : `#${(idx + 1).toLocaleString()}`);
        renderRank(players, idx);
      } catch (e) {
        console.error('Error loading leaderboard position:', e);
        setText('homeRankValue', '—');
        renderRankError();
      }
    })();

    (async function () {
      try {
        const res = await fetch('/api/friends', { credentials: 'same-origin' });
        if (!res.ok) throw new Error('GET /api/friends failed with status ' + res.status);
        const { friends } = await res.json();
        renderFriends(friends || []);
      } catch (e) {
        console.error('Error loading friends for dashboard:', e);
        renderFriendsError();
      }
    })();
  });
})();
