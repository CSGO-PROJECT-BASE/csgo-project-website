// The Project page: shows the staff and who is online.

(function () {
  'use strict';
  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  // Group and role names on the Team tab come from Discord, so they are not translated.
  const W = window.CSWords || function (key, english, vars) { return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english; };

  const avatarImg = CSUtil.avatarImgMarkup;
  const POLL_MS = 10000;

  document.addEventListener('DOMContentLoaded', function () {
    const container = document.getElementById('teamGroups');
    const disabledNotice = document.getElementById('teamWidgetDisabledNotice');
    const staleNote = document.getElementById('teamStaleNote');
    const teamPanel = document.getElementById('project-panel-team');
    if (!container) return;

    // Owners & Developers vs Moderators is the only grouping the data
    // actually carries (no per-person title) - an icon on the group
    // heading and a singularized form of the group name as each person's
    // "role" (Owners & Developers -> Owner & Developer) gives each section
    // and card its own identity without needing per-person titles nobody's
    // supplied, or generic filler copy under every heading explaining what
    // "Owner" or "Moderators" means.
    function groupIcon(name) {
      if (/owner/i.test(name)) {
        return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5A7.5 7.5 0 0 1 19.5 20.5Z" /></svg>';
      }
      if (/mod/i.test(name)) {
        return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 6v6c0 5 3.4 9.4 8 10 4.6-.6 8-5 8-10V6Z" /></svg>';
      }
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01z" /></svg>';
    }
    function singularize(name) {
      return name.replace(/s\b/gi, '');
    }

    // Shimmering placeholder cards shown while the first GET /api/team is in
    // flight, so switching to the Team tab quickly shows "loading" rather
    // than a blank panel until the fetch (or its error state) resolves.
    // Same card/group shell as render() above, just without real data - kept
    // as plain <div>s (not <a>) since there's no Discord user to link to yet.
    function skeletonCard() {
      return `
        <div class="team-member-card team-member-card--skeleton" aria-hidden="true">
          <span class="team-member-avatar-wrap">
            <span class="avatar avatar--lg team-member-avatar skeleton"></span>
          </span>
          <span class="team-member-name skeleton"></span>
          <span class="team-member-role skeleton"></span>
        </div>
      `;
    }
    function skeletonGroup(memberCount) {
      return `
        <section class="team-group">
          <div class="team-group-header">
            <span class="team-group-icon skeleton" aria-hidden="true"></span>
            <h3><span class="team-group-skeleton-title skeleton"></span></h3>
          </div>
          <div class="team-member-list">${Array(memberCount).fill(0).map(skeletonCard).join('')}</div>
        </section>
      `;
    }
    function renderSkeleton() {
      container.setAttribute('aria-busy', 'true');
      container.innerHTML = skeletonGroup(4) + skeletonGroup(2);
    }

    // isInitial gates the staggered fade-in (.reveal) - fine once on page
    // load, but re-running it on every poll tick would make the whole
    // roster flicker/re-animate every 10s even when nothing changed.
    function render(groups, isInitial) {
      container.removeAttribute('aria-busy');
      container.innerHTML = groups.map(function (group) {
        const safeGroupName = CSUtil.escapeHtml(group.name);
        const safeRole = CSUtil.escapeHtml(singularize(group.name));
        const cards = group.members.map(function (m, i) {

          const name = m.username || W('project.js.discordUser', 'Discord user {id}', { id: m.discordId });
          const safeName = CSUtil.escapeHtml(name);
          const revealClass = isInitial ? ' reveal' : '';
          // Per-card stagger delay used to be a literal style="--reveal-delay:
          // ...ms" string here, which the site's CSP (style-src 'self', no
          // unsafe-inline) silently blocks - every card fell through to
          // reveal.js's own generic document-order fallback instead of this
          // intended per-card-within-group timing. Set below via
          // el.style.setProperty() after insertion instead, which is a
          // CSSOM property mutation, not an HTML style attribute, so CSP
          // doesn't touch it (the same pattern already used correctly
          // elsewhere in this codebase, e.g. .rank-meter span's width).
          const revealDelayAttr = isInitial ? ` data-reveal-delay="${i * 60}"` : '';
          return `
            <a class="team-member-card${revealClass}"${revealDelayAttr} href="https://discord.com/users/${encodeURIComponent(m.discordId)}" target="_blank" rel="noopener noreferrer">
              <span class="team-member-avatar-wrap${m.online ? ' team-member-avatar-wrap--online' : ''}">
                <span class="avatar avatar--lg team-member-avatar">${avatarImg(m.avatarUrl, name)}</span>
                <span class="team-member-presence${m.online ? ' team-member-presence--online' : ''}" aria-hidden="true"></span>
              </span>
              <span class="team-member-name">${safeName}</span>
              <span class="team-member-role">${safeRole}</span>
              <span class="badge badge--${m.online ? 'success' : 'neutral'} team-member-status">${m.online ? W('project.js.online', 'Online') : W('project.js.offline', 'Offline')}</span>
            </a>
          `;
        }).join('');
        return `
          <section class="team-group${isInitial ? ' reveal' : ''}">
            <div class="team-group-header">
              <span class="team-group-icon" aria-hidden="true">${groupIcon(group.name)}</span>
              <h3>${safeGroupName}</h3>
            </div>
            <div class="team-member-list">${cards}</div>
          </section>
        `;
      }).join('');
      if (isInitial) {
        container.querySelectorAll('[data-reveal-delay]').forEach(function (el) {
          el.style.setProperty('--reveal-delay', el.dataset.revealDelay + 'ms');
          el.removeAttribute('data-reveal-delay');
        });
      }
      if (isInitial && window.CSReveal) {
        // Content just got injected after the page already loaded - without
        // this, .reveal elements only animate in if the user happens to
        // switch to the Team tab after this fetch resolves (tabs.js
        // re-inits whatever's in the panel on switch); scoping init() here
        // makes it work regardless of that timing.
        window.CSReveal.init(container);
      }
    }

    async function loadAndRender(isInitial) {
      const res = await fetch('/api/team', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('GET /api/team failed with status ' + res.status);
      const { groups, widgetEnabled, stale } = await res.json();
      if (disabledNotice) disabledNotice.hidden = widgetEnabled;
      if (staleNote) staleNote.hidden = !stale;
      render(groups, isInitial);
    }

    renderSkeleton();

    (async function () {
      try {
        await loadAndRender(true);
      } catch (e) {
        console.error('Error loading team roster:', e);
        container.removeAttribute('aria-busy');
        container.innerHTML = '<p class="empty-state"><span class="empty-state-title">' + W('project.js.loadFailedTitle', 'Could not load the team roster') + '</span>' +
          '<span class="empty-state-body">' + W('project.js.loadFailedBody', 'Please refresh the page to try again.') + '</span></p>';
        return;
      }

      // Polls while this tab is visible AND the Team sub-tab is the active
      // one, so a role added/removed in Discord shows up here within
      // POLL_MS instead of needing a page reload - same
      // pause-while-hidden pattern js/chat.js already uses for its own
      // polling, just also gated on which Project sub-tab is showing.
      let pollTimer = null;
      function poll() {
        if (teamPanel && teamPanel.hidden) return;
        loadAndRender(false).catch(function (e) {
          console.error('Error polling team roster:', e);
        });
      }
      function startPolling() {
        if (pollTimer) return;
        pollTimer = setInterval(poll, POLL_MS);
      }
      function stopPolling() {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (document.visibilityState === 'visible') startPolling();
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          poll();
          startPolling();
        } else {
          stopPolling();
        }
      });
    })();
  });
})();
