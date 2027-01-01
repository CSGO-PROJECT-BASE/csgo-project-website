// Asks who is signed in, signs out, sends to sign in.

(function () {

  let cachedUser;
  let pendingFetch = null;

  // Asks once who is signed in and remembers the answer.
  function fetchMe() {
    if (pendingFetch) {
      return pendingFetch;
    }
    if (cachedUser !== undefined) {
      return Promise.resolve(cachedUser);
    }

    pendingFetch = fetch('/api/me', { credentials: 'same-origin' })
      .then(function (res) {
        if (res.status === 401) {
          return null;
        }
        if (!res.ok) {
          throw new Error('Unexpected /api/me status: ' + res.status);
        }
        return res.json();
      })
      .then(function (data) {
        cachedUser = data && data.authenticated ? data : null;
        return cachedUser;
      })
      .catch(function (e) {
        console.error('Failed to fetch current user:', e);
        cachedUser = null;
        return null;
      });

    pendingFetch.then(function () {
      pendingFetch = null;
    });

    return pendingFetch;
  }

  function isAuthenticated() {
    return fetchMe().then(function (user) {
      return Boolean(user);
    });
  }

  function getCurrentUser() {
    return fetchMe();
  }

  function currentPathWithQuery() {
    return window.location.pathname + window.location.search + window.location.hash;
  }

  // Only lets a page of our own site be opened after signing in.
  function isSafeRedirect(path) {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    if (path.charAt(0) !== '/' || path.charAt(1) === '/' || path.charAt(1) === '\\') {
      return false;
    }
    if (path.indexOf('\\') !== -1) {
      return false;
    }
    // 10 Nov 2026 sweep: browsers silently drop tabs and line breaks from a
    // web address, so "/<tab>/evil.com" turns into "//evil.com" (another
    // site). No real page address has these characters in it.
    for (let i = 0; i < path.length; i++) {
      const code = path.charCodeAt(i);
      if (code < 32 || code === 127) {
        return false;
      }
    }
    return true;
  }

  function login(redirectTarget) {
    const query = isSafeRedirect(redirectTarget) ? '?redirect=' + encodeURIComponent(redirectTarget) : '';
    window.location.href = '/auth/steam' + query;
  }

  function logout() {
    return fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
      .catch(function (e) {
        console.error('Logout request failed:', e);
      })
      .then(function () {
        cachedUser = null;
      });
  }

  function requireAuth(options) {
    const opts = options || {};
    return isAuthenticated().then(function (ok) {
      if (ok) {
        return true;
      }
      const fallback = opts.fallback || '../pages/login.html';
      const redirectParam = encodeURIComponent(currentPathWithQuery());
      window.location.replace(fallback + '?redirect=' + redirectParam);
      return false;
    });
  }

  function goToApp() {
    window.location.href = '../pages/app.html';
  }

  window.CSAuth = {
    isAuthenticated,
    getCurrentUser,
    login,
    logout,
    isSafeRedirect,
    requireAuth,
    goToApp
  };
})();
