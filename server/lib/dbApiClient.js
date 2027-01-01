// The website's side: asks the program on the VPS.

"use strict";


const DEFAULT_TIMEOUT_MS = 5000;

function baseUrl() {
  const url = process.env.DB_API_URL;
  if (!url) {
    throw new Error("DB_API_URL is not set (required when DB_MODE=remote - see .env.example)");
  }
  return url.replace(/\/+$/, "");
}

function timeoutMs() {
  return Number(process.env.DB_API_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
}

function authHeader() {
  const token = process.env.DB_API_TOKEN;
  if (!token) {
    throw new Error("DB_API_TOKEN is not set (required when DB_MODE=remote - see .env.example)");
  }
  return `Bearer ${token}`;
}

// Deliberately throws rather than swallowing errors - a remote call failing
// is not a new failure mode for the functions that call this: every one of
// them already throws today when a local mysql2 query fails (connection
// refused, bad credentials, a transaction rolled back, etc.), and every
// caller either already catches that or is covered by the same
// isConfigured()/fail-closed guards each *Db.js file runs first. See each
// file's own module.exports swap (search DB_MODE in server/lib/) for
// exactly which functions route through here.
// Node's fetch only says "fetch failed". The real reason (the site's address
// could not be found, nothing answered on that port, a bad certificate, a
// timeout) is in e.cause, so it is added to the message for stderr.log.
function fetchReason(e) {
  const cause = e && e.cause;
  if (!cause) return "";
  const parts = [cause.code, cause.message].filter(Boolean);
  return parts.length ? ` (${parts.join(": ")}) - DB_API_URL is ${process.env.DB_API_URL || "not set"}` : "";
}

// timeout (optional, 2 Dec 2026): for a call that needs longer than the usual
// few seconds, such as trustpilot.readLive, which waits for Trustpilot.
async function callRpc(moduleName, method, args, timeout) {
  let res;
  try {
    res = await fetch(`${baseUrl()}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader()
      },
      body: JSON.stringify({ module: moduleName, method, args: args || [] }),
      signal: AbortSignal.timeout(timeout || timeoutMs())
    });
  } catch (e) {
    throw new Error(`DB API request failed (${moduleName}.${method}): ${e.message}${fetchReason(e)}`, { cause: e });
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON response (e.g. a proxy error page) - res.ok check below
    // still produces a useful error message.
  }

  if (!res.ok) {
    const message = (body && body.error) || `status ${res.status}`;
    throw new Error(`DB API call ${moduleName}.${method} failed: ${message}`);
  }

  return body ? body.result : undefined;
}

// Short in-memory cache for read-mostly, argument-stable RPC calls (filter
// dropdown lists: distinct collections/weapons/tournaments/sticker names -
// see each *Db.js file's cacheTtlMs argument to makeRemoteProxy below).
// Every DB-backed request already pays this file's real network round trip
// to the VPS on top of whatever the shared-hosting side itself costs
// (measured live: the VPS's own /health responds in ~130-140ms, in addition
// to - not instead of - the hosting side's own overhead) - a page like the
// Skins Database or CSGO Exchange fires 4-5 of these dropdown-list calls on
// every single page load for data that's the same for every visitor and
// rarely changes, so skipping the round trip entirely on a cache hit is a
// straightforward win. NOT used for listItems/getItemHistory/
// getDefinitionOwnership - those vary per request (filters/pagination/
// owner/item id) and caching them would show stale or wrong data.
const cache = new Map(); // key -> { expiresAt, promise }

async function callRpcCached(moduleName, method, args, ttlMs) {
  const key = `${moduleName}.${method}(${JSON.stringify(args)})`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;
  // Cache the in-flight promise, not just the resolved value - concurrent
  // requests during a cold cache (several visitors loading the page at
  // once) share one real RPC call instead of each firing their own. A
  // rejection is evicted immediately rather than cached for the full TTL,
  // so a transient DB API blip doesn't keep failing every request behind it
  // until the TTL expires on its own.
  const promise = callRpc(moduleName, method, args);
  cache.set(key, { expiresAt: Date.now() + ttlMs, promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

async function getHealth() {
  const res = await fetch(`${baseUrl()}/health`, {
    headers: { Authorization: authHeader() },
    signal: AbortSignal.timeout(timeoutMs())
  });
  if (!res.ok) {
    throw new Error(`DB API health check failed: status ${res.status}`);
  }
  return res.json();
}

// Wraps a lib file's real module.exports: `remoteMethodNames` lists which
// keys are DB-backed calls to proxy over RPC; everything else (pure
// constants/helpers like exchangeDb.js's RARITY_SLUGS or clampPerPage) is
// copied through unchanged, since those never touch the DB and shouldn't
// pay for a network round trip.
//
// `cacheTtlMs` (optional) opts specific method names into the short-lived
// cache above instead of a bare RPC call every time - only pass method
// names here that return the same answer for every caller (no
// user/filter/id-specific argument that would make caching wrong).
function makeRemoteProxy(moduleName, localExports, remoteMethodNames, cacheTtlMs) {
  const proxied = { ...localExports };
  for (const name of remoteMethodNames) {
    const ttl = cacheTtlMs && cacheTtlMs[name];
    proxied[name] = ttl ? (...args) => callRpcCached(moduleName, name, args, ttl) : (...args) => callRpc(moduleName, name, args);
  }
  return proxied;
}

module.exports = { callRpc, getHealth, makeRemoteProxy };
