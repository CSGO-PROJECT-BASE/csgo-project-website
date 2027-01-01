"use strict";

// Talks to the Discord bot's website verify routes (22 Dec 2026,
// discord bot/cogs/verify_web.py). The bot runs the same join check as its
// Discord form; this file only carries the request there and the answer back.
//
// Settings (.env): VERIFY_BOT_URL (the bot's address, e.g. http://host:port)
// and VERIFY_BOT_TOKEN (shown by /cs verify apitoken). Without both, the
// verify page says it isn't open yet.

const TIMEOUT_MS = 8000;

// Review 23 Dec 2026: the password, codes and addresses travel on this line,
// so only an https address is used. Anything else counts as not set up (the
// page then says the check isn't open yet). Plain http only for tests on this
// computer (localhost or .invalid test names).
function safeUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ""));
  } catch {
    return null;
  }
  if (url.protocol === "https:") return url;
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname.endsWith(".invalid");
  return url.protocol === "http:" && local && process.env.NODE_ENV !== "production" ? url : null;
}

function isConfigured() {
  return Boolean(process.env.VERIFY_BOT_TOKEN && safeUrl(process.env.VERIFY_BOT_URL));
}

// Asks the Discord bot something about the join check.
async function call(method, path, body) {
  if (!isConfigured()) throw Object.assign(new Error("not_set_up"), { code: "not_set_up" });
  const base = safeUrl(process.env.VERIFY_BOT_URL).toString().replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: "Bearer " + process.env.VERIFY_BOT_TOKEN,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok === false) {
      const error = new Error((data && data.error) || "bot_" + res.status);
      error.code = (data && data.error) || "bot_" + res.status;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function getState(steamId) {
  return call("GET", "/v1/verify/web/state?steamId=" + encodeURIComponent(steamId));
}

function apply(steamId, steamName, answers, ip) {
  return call("POST", "/v1/verify/web/apply", { steamId, steamName, answers, ip });
}

function answer(steamId, text) {
  return call("POST", "/v1/verify/web/answer", { steamId, text });
}

module.exports = { isConfigured, safeUrl, getState, apply, answer, TIMEOUT_MS };
