// The Shop page (18 Nov 2026). Memberships are sold on Patreon, so this page
// takes no payment. It shows whether this player's Patreon account is linked,
// which membership they hold right now, and the result of a link just made.
(function () {
  'use strict';
  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) { return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english; };

  // Supporter and Supporter+ are names, so they stay the same in every language.
  let ROLE_NAMES = { donator: 'Supporter', supporter: 'Supporter+' };
  let NOTICES = {
    linked: ['good', W('shop.js.notice.linked', 'Your Patreon account is linked. If you have a membership it is switched on now.')],
    cancelled: ['warn', W('shop.js.notice.cancelled', 'Linking was cancelled on Patreon. Nothing was changed.')],
    expired: ['warn', W('shop.js.notice.expired', 'That link attempt ran out. Press Link Patreon and try again.')],
    failed: ['bad', W('shop.js.notice.failed', 'Patreon could not be reached, so nothing was linked. Try again in a minute.')],
    not_ready: ['warn', W('shop.js.notReady', 'Linking is not switched on yet. Check back shortly.')]
  };

  function $(id) { return document.getElementById(id); }
  function show(el, on) { if (el) el.hidden = !on; }
  function text(el, value) { if (el) el.textContent = value; }

  function getJson(url, options) {
    return fetch(url, Object.assign({ credentials: 'same-origin', headers: { Accept: 'application/json' } }, options || {}))
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, body: body }; }); });
  }

  function showNotice() {
    let code = new URLSearchParams(window.location.search).get('patreon');
    let notice = code && NOTICES[code];
    let el = $('patreonNotice');
    if (!notice || !el) return;
    el.textContent = notice[1];
    el.className = 'patreon-notice patreon-notice--' + notice[0];
    el.hidden = false;
    // So a refresh does not show the same message again.
    if (window.history && window.history.replaceState) window.history.replaceState(null, '', window.location.pathname);
  }

  function niceDate(iso) {
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return '';
    let when = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return when.toLocaleDateString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }

  // Draws the part about Patreon.
  function loadPatreon() {
    return getJson('/api/patreon/status').then(function (result) {
      let s = result.body || {};
      let body = $('patreonLinkBody');
      if (!result.ok || !s.ok) {
        text(body, W('shop.js.patreonCheckFailed', 'We could not check your Patreon link just now. Refresh the page to try again.'));
        return;
      }
      if (!s.linked) {
        text(body, s.ready
          ? W('shop.js.notLinked', 'Not linked yet. Press the button and sign in on Patreon. It takes a few seconds and you only do it once.')
          : W('shop.js.notReady', 'Linking is not switched on yet. Check back shortly.'));
        show($('patreonLinkBtn'), Boolean(s.ready));
        show($('patreonUnlinkBtn'), false);
        return;
      }
      let tier = ROLE_NAMES[s.role];
      let line = s.fullName
        ? W('shop.js.linkedAs', 'Linked to your Patreon account ({name}).', { name: s.fullName })
        : W('shop.js.linkedPlain', 'Linked to your Patreon account.');
      if (tier) {
        line += ' ' + W('shop.js.holdsTier', 'Patreon says you hold {tier}.', { tier: tier });
        if (s.nextChargeDate) line += ' ' + W('shop.js.nextPayment', 'Next payment: {date}.', { date: niceDate(s.nextChargeDate) });
      } else if (s.patronStatus === 'declined_patron') {
        line += ' ' + W('shop.js.paymentDeclined', 'Patreon says your last payment did not go through, so your membership is off until it does.');
      } else {
        line += ' ' + W('shop.js.noTier', 'Patreon says you do not hold one of our memberships right now.');
      }
      text(body, line);
      show($('patreonLinkBtn'), false);
      show($('patreonUnlinkBtn'), true);
    }).catch(function () {
      text($('patreonLinkBody'), W('shop.js.patreonCheckFailed', 'We could not check your Patreon link just now. Refresh the page to try again.'));
    });
  }

  function loadMembership() {
    return getJson('/api/donations/my-roles').then(function (result) {
      let r = result.body || {};
      let el = $('membershipNow');
      if (!result.ok || !r.ok) { text(el, W('shop.js.membershipCheckFailed', 'We could not check your membership just now.')); return; }
      if (r.chargeback) { text(el, W('shop.js.chargeback', 'Your memberships were removed because of a chargeback. Open a ticket in our Discord if you think that is a mistake.')); return; }
      let name = ROLE_NAMES[r.role];
      if (!name) { text(el, W('shop.js.noMembership', 'You do not have a membership on this account.')); return; }
      text(el, r.lifetimeRole === r.role
        ? W('shop.js.hasLifetime', 'You have {name} for the lifetime of the project.', { name: name })
        : W('shop.js.hasMembership', 'You have {name}.', { name: name }));
    }).catch(function () {
      text($('membershipNow'), W('shop.js.membershipCheckFailed', 'We could not check your membership just now.'));
    });
  }

  function wireUnlink() {
    let btn = $('patreonUnlinkBtn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (!window.confirm(W('shop.js.confirmUnlink', 'Unlink your Patreon account? A membership that comes from Patreon switches off until you link again.'))) return;
      btn.disabled = true;
      getJson('/api/patreon/unlink', { method: 'POST' }).then(function () {
        btn.disabled = false;
        loadPatreon();
        loadMembership();
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    showNotice();
    wireUnlink();
    loadPatreon();
    loadMembership();
    // Joining happens in another tab. When the player comes back to this
    // one, show what is true now without them having to refresh.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      loadPatreon();
      loadMembership();
    });
  });
})();
