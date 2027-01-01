// Builds the Steam sign-in address and checks Steam's answer with Steam.

"use strict";

const crypto = require("crypto");

const STEAM_OPENID_ENDPOINT = "https://steamcommunity.com/openid/login";
const CLAIMED_ID_RE = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;

// A random per-login token, embedded in openid.return_to and cross-checked
// against the value stashed in the session that started the login. Steam's
// check_authentication step verifies the signature over openid.return_to, so
// an attacker cannot forge a different state value without invalidating the
// assertion - this is what actually binds a Steam assertion to the browser
// session that requested it and prevents login CSRF (an attacker completing
// their own login and tricking a victim into opening the resulting callback
// URL, which would otherwise log the victim into the attacker's account).
function generateState() {
  return crypto.randomBytes(24).toString("hex");
}

// 7 Oct 2026: the sign-in answer from Steam was never checked to be an answer
// meant for THIS site. Steam signs the address it sends the player back to
// (openid.return_to), and it will happily confirm an answer that was made for
// a different website. So if a player signed in through Steam on someone
// else's site, that site could pass the answer on to us and be signed in
// here as that player (an admin included). Now the answer is only accepted
// when Steam's signed return address is our own callback address with this
// browser's own login check in it, and when Steam's signature covers both the
// return address and the player's id.
// The callback path here must match the one server/routes/auth.js sends.
const CALLBACK_PATH = "/auth/steam/callback";

// Checks that Steam's answer was made for this site.
function answerIsForThisSite(query, expectedState) {
  const signed = typeof query["openid.signed"] === "string" ? query["openid.signed"].split(",") : [];
  if (!signed.includes("return_to") || !signed.includes("claimed_id")) {
    return false;
  }
  const siteUrl = process.env.SITE_URL;
  if (!siteUrl) {
    // Only possible on a developer's own PC: the live site refuses to start
    // without SITE_URL (server/index.js) and never begins a login without it.
    return true;
  }
  const returnTo = query["openid.return_to"];
  if (typeof returnTo !== "string") {
    return false;
  }
  try {
    const got = new URL(returnTo);
    const want = new URL(siteUrl + CALLBACK_PATH);
    return got.origin === want.origin && got.pathname === want.pathname && got.searchParams.get("state") === expectedState;
  } catch {
    return false;
  }
}

function buildAuthUrl(options) {
  const returnTo = options.returnTo + "?state=" + encodeURIComponent(options.state);
  const params = new URLSearchParams({
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "checkid_setup",
    "openid.return_to": returnTo,
    "openid.realm": options.realm,
    "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
    "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select"
  });
  return STEAM_OPENID_ENDPOINT + "?" + params.toString();
}

// Asks Steam itself whether the answer is real.
async function verifyAssertion(query, expectedState) {
  try {
    if (!query || query["openid.mode"] !== "id_res") {
      return null;
    }

    if (
      typeof expectedState !== "string" ||
      expectedState.length === 0 ||
      typeof query.state !== "string" ||
      query.state !== expectedState
    ) {
      return null;
    }

    if (!answerIsForThisSite(query, expectedState)) {
      console.warn("Steam OpenID: refused a sign-in answer that was not made for this site.");
      return null;
    }

    const claimedId = query["openid.claimed_id"];
    const match = typeof claimedId === "string" && claimedId.match(CLAIMED_ID_RE);
    if (!match) {
      return null;
    }
    const steamId = match[1];

    const verifyParams = new URLSearchParams();
    for (const key of Object.keys(query)) {
      if (key.indexOf("openid.") === 0) {
        verifyParams.set(key, query[key]);
      }
    }
    verifyParams.set("openid.mode", "check_authentication");

    // Ask Steam to confirm the login. One retry when Steam cannot be reached
    // or answers with a server error: the first call after a quiet spell is
    // the one most likely to hit a slow connection, and failing it made the
    // player sign in twice. A clear "not valid" answer is never retried.
    const body = verifyParams.toString();
    for (let attempt = 1; attempt <= 2; attempt++) {
      let response;
      try {
        response = await fetch(STEAM_OPENID_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body,
          // Never leave a login hanging for minutes when Steam does not answer.
          signal: AbortSignal.timeout(8000)
        });
      } catch (e) {
        if (attempt === 2) throw e;
        continue;
      }

      if (response.status >= 500 && attempt === 1) {
        continue;
      }
      if (!response.ok) {
        return null;
      }

      const text = await response.text();
      const isValid = /is_valid\s*:\s*true/.test(text);
      return isValid ? steamId : null;
    }
    return null;
  } catch (e) {
    console.error("Steam OpenID verification error:", e);
    return null;
  }
}

module.exports = { generateState, buildAuthUrl, verifyAssertion };
