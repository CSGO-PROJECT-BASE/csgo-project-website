// The friends page: search, ask, accept, remove, and who is online.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  const ONLINE_WINDOW_SECONDS = 5 * 60;

  const TOAST_ICONS = {
    success: '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>',
    error: '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4" /><path d="M12 16h.01" /></svg>'
  };

  let toastTimer = null;
  function showToast(message, type) {
    const toast = document.getElementById('friendToast');
    if (!toast) return;
    const kind = type === 'error' ? 'error' : 'success';
    toast.innerHTML = '<span class="toast-icon-wrap">' + TOAST_ICONS[kind] + '</span><span>' + CSUtil.escapeHtml(message) + '</span>';
    toast.classList.remove('toast--success', 'toast--error');
    toast.classList.add('is-visible', 'toast--' + kind);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove('is-visible'); }, 3000);
  }

  function avatarImg(url, alt) {
    return CSUtil.avatarImgMarkup(url, alt, 'loading="lazy"');
  }

  function isOnline(lastSeenAt) {
    if (!lastSeenAt) return false;
    return (Date.now() / 1000 - lastSeenAt) < ONLINE_WINDOW_SECONDS;
  }

  function fmtLastSeen(lastSeenAt) {
    if (!lastSeenAt) return W('friends.js.neverSeen', 'Never seen on the app');
    const mins = Math.floor((Date.now() / 1000 - lastSeenAt) / 60);
    if (mins < 1) return W('friends.js.onlineNow', 'Online now');
    if (mins < 60) return W('friends.js.seenMinutes', 'Last seen {n}m ago', { n: mins });
    const hours = Math.floor(mins / 60);
    if (hours < 24) return W('friends.js.seenHours', 'Last seen {n}h ago', { n: hours });
    return W('friends.js.seenDays', 'Last seen {n}d ago', { n: Math.floor(hours / 24) });
  }

  async function api(path, options) {
    const res = await fetch(path, { credentials: 'same-origin', ...options });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed with status ${res.status}`);
    return body;
  }

  document.addEventListener('DOMContentLoaded', function () {
    const searchInput = document.getElementById('friendSearch');
    const dropdown = document.getElementById('friendSearchDropdown');
    let searchDebounce = null;

    function setDropdownOpen(isOpen) {
      dropdown.hidden = !isOpen;
      if (searchInput) searchInput.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }

    async function runSearch(query) {
      if (!query) {
        setDropdownOpen(false);
        dropdown.innerHTML = '';
        return;
      }
      // Feedback for the fetch itself (not the debounce wait before it) -
      // otherwise a slow search leaves the dropdown blank with no sign
      // anything is happening.
      dropdown.innerHTML = '<div class="friends-search-loading skeleton" role="status">' + W('friends.js.searching', 'Searching…') + '</div>';
      setDropdownOpen(true);
      try {
        const { players } = await api('/api/friends/search?q=' + encodeURIComponent(query));
        if (searchInput.value.trim() !== query) return; // stale response, a newer search is already in flight
        if (!players.length) {
          dropdown.innerHTML = '<div class="friends-search-empty">' + W('friends.js.noPlayers', 'No matching players') + '</div>';
          setDropdownOpen(true);
          return;
        }
        dropdown.innerHTML = players.map(function (p) {
          const name = CSUtil.escapeHtml(p.personaName || p.steamId);
          return `
            <div class="friends-search-result" role="option" aria-label="${name}" data-steam-id="${p.steamId}">
              <span class="avatar avatar--sm">${avatarImg(p.avatarUrl, p.personaName)}</span>
              <span class="friends-search-result-name">${name}</span>
              <button class="btn btn--primary btn--sm add-friend-btn" type="button" data-steam-id="${p.steamId}">${W('friends.js.addFriend', 'Add Friend')}</button>
            </div>
          `;
        }).join('');
        setDropdownOpen(true);
      } catch (e) {
        console.error('Error searching players:', e);
        showToast(W('friends.js.searchFailed', 'Search failed - please try again.'), 'error');
        setDropdownOpen(false);
      }
    }

    if (searchInput && dropdown) {
      searchInput.addEventListener('input', function () {
        clearTimeout(searchDebounce);
        const query = searchInput.value.trim();
        searchDebounce = setTimeout(function () { runSearch(query); }, 200);
      });
      searchInput.addEventListener('focus', function () {
        if (searchInput.value.trim()) setDropdownOpen(true);
      });
      document.addEventListener('click', function (e) {
        if (!e.target.closest('.friends-search-input-wrap')) setDropdownOpen(false);
      });
      dropdown.addEventListener('click', async function (e) {
        const btn = e.target.closest('.add-friend-btn');
        if (!btn) return;
        btn.disabled = true;
        try {
          await api('/api/friends/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ steamId: btn.dataset.steamId })
          });
          const name = btn.closest('.friends-search-result').querySelector('.friends-search-result-name').textContent;
          showToast(W('friends.js.requestSent', 'Friend request sent to {name}', { name: name }));
          setDropdownOpen(false);
          searchInput.value = '';
          loadAll();
        } catch (e2) {
          showToast(e2.message, 'error');
          btn.disabled = false;
        }
      });
    }

    function friendRow(link, actions, linkToProfile) {
      const online = isOnline(link.lastSeenAt);
      const name = CSUtil.escapeHtml(link.personaName || link.steamId);
      // Only accepted friends have a profile worth viewing (linkToProfile is
      // false for incoming/outgoing rows) - avatar + name become a link to
      // the read-only profile view, the rest of the row (status pill,
      // action buttons) stays outside the <a> so Accept/Remove don't navigate.
      const identity = `
          <span class="avatar avatar--md friend-avatar">${avatarImg(link.avatarUrl, link.personaName)}${online ? '<span class="friend-avatar-dot" aria-hidden="true"></span>' : ''}</span>
          <div class="friend-meta">
            <p class="friend-name">${name}</p>
            <p class="friend-status">${online ? W('friends.js.onlineNow', 'Online now') : fmtLastSeen(link.lastSeenAt)}</p>
          </div>
      `;
      return `
        <article class="friend-item reveal" role="listitem" data-friend-name="${name}">
          ${linkToProfile
            ? `<a class="friend-item-identity" href="/pages/player.html?steamId=${encodeURIComponent(link.steamId)}">${identity}</a>`
            : identity}
          <span class="badge badge--${online ? 'success' : 'neutral'} friend-pill">${online ? W('friends.js.online', 'Online') : W('friends.js.offline', 'Offline')}</span>
          ${actions}
        </article>
      `;
    }

    // Accepted friends only - online-first, grouped under "Online — N" /
    // "Offline — N" headers so an at-a-glance skim doesn't require reading
    // every row's status pill. The offline group gets .friend-panel-offline
    // (existing CSS: border-top + spacing) to visually separate it.
    function friendGroupLabel(label, count) {
      return `
        <p class="friend-group-label" role="presentation">
          <span class="friend-group-dot" aria-hidden="true"></span>${label} — ${count}
        </p>
      `;
    }

    function renderFriendsList(accepted) {
      const listEl = document.getElementById('friendsListItems');
      if (!listEl) return;
      const removeAction = function (f) {
        return `<button class="btn btn--secondary btn--sm" type="button" data-action="remove" data-steam-id="${f.steamId}">${W('friends.js.remove', 'Remove')}</button>`;
      };
      const online = accepted.filter(function (f) { return isOnline(f.lastSeenAt); });
      const offline = accepted.filter(function (f) { return !isOnline(f.lastSeenAt); });

      let html = '';
      if (online.length) {
        html += friendGroupLabel(W('friends.js.online', 'Online'), online.length);
        html += online.map(function (f) { return friendRow(f, removeAction(f), true); }).join('');
      }
      if (offline.length) {
        html += `<div class="friend-panel-offline" role="presentation">`;
        html += friendGroupLabel(W('friends.js.offline', 'Offline'), offline.length);
        html += offline.map(function (f) { return friendRow(f, removeAction(f), true); }).join('');
        html += `</div>`;
      }
      listEl.innerHTML = html;
      wireActionButtons(listEl);
    }

    async function handleAction(steamId, action, btn) {
      try {
        await api(`/api/friends/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ steamId })
        });
        loadAll();
      } catch (e) {
        showToast(e.message, 'error');
        if (btn) btn.disabled = false;
      }
    }

    function wireActionButtons(container) {
      container.querySelectorAll('[data-action]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          // Guard against double-submit from a rapid double-click: the
          // button re-enables itself on failure above, and loadAll()
          // re-renders (and thus re-enables) every button on success.
          if (btn.disabled) return;
          btn.disabled = true;
          handleAction(btn.dataset.steamId, btn.dataset.action, btn);
        });
      });
    }

    async function loadAll() {
      try {
        const { friends } = await api('/api/friends');
        const accepted = friends.filter(function (f) { return f.state === 'accepted'; });
        const incoming = friends.filter(function (f) { return f.state === 'incoming'; });
        const outgoing = friends.filter(function (f) { return f.state === 'outgoing'; });

        const emptyState = document.getElementById('friendsEmptyState');
        renderFriendsList(accepted);
        if (emptyState) emptyState.hidden = accepted.length !== 0;
        setText('friendsCountLabel', accepted.length === 1 ? W('friends.js.oneFriend', '1 friend') : W('friends.js.friendsCount', '{n} friends', { n: accepted.length }));

        const incomingEl = document.getElementById('incomingRequestItems');
        if (incomingEl) {
          incomingEl.innerHTML = incoming.map(function (f) {
            return friendRow(f, `
              <button class="btn btn--primary btn--sm" type="button" data-action="accept" data-steam-id="${f.steamId}">${W('friends.js.accept', 'Accept')}</button>
              <button class="btn btn--secondary btn--sm" type="button" data-action="remove" data-steam-id="${f.steamId}">${W('friends.js.decline', 'Decline')}</button>
            `);
          }).join('');
          wireActionButtons(incomingEl);
        }
        const incomingEmpty = document.getElementById('incomingEmptyState');
        if (incomingEmpty) incomingEmpty.hidden = incoming.length !== 0;

        const outgoingEl = document.getElementById('outgoingRequestItems');
        if (outgoingEl) {
          outgoingEl.innerHTML = outgoing.map(function (f) {
            return friendRow(f, `<button class="btn btn--secondary btn--sm" type="button" data-action="remove" data-steam-id="${f.steamId}">${W('friends.js.cancel', 'Cancel')}</button>`);
          }).join('');
          wireActionButtons(outgoingEl);
        }
        const outgoingEmpty = document.getElementById('outgoingEmptyState');
        if (outgoingEmpty) outgoingEmpty.hidden = outgoing.length !== 0;

        if (window.CSReveal) window.CSReveal.init();

        const requestsCount = incoming.length;
        const requestsTabCount = document.getElementById('requestsTabCount');
        if (requestsTabCount) requestsTabCount.textContent = requestsCount ? `(${requestsCount})` : '';

        setText('summaryOnlineTitle', W('friends.js.activeCount', '{n} Friends Active', { n: accepted.filter(function (f) { return isOnline(f.lastSeenAt); }).length }));
        setText('summaryRequestsTitle', W('friends.js.pendingCount', '{n} Pending', { n: incoming.length }));
        setText('summaryIncoming', String(incoming.length));
        setText('summaryOutgoing', String(outgoing.length));
      } catch (e) {
        console.error('Error loading friends:', e);
        showToast(W('friends.js.loadFailed', 'Could not load your friends list - please refresh.'), 'error');
      }
    }

    function setText(id, text) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }

    loadAll();
  });
})();
