"use strict";

// Regression coverage for the chat-polling-vs-shared-rate-limit bug: chat
// (js/chat.js polls every 4s - the conversation list, plus the open
// thread's messages) could generate up to ~450 requests in a 15-minute
// window on its own, more than the shared /api limiter's 300 - so an
// actively-chatting player could 429 themselves out of every OTHER /api
// endpoint too. Fixed in server/index.js by exempting /api/chat from the
// shared limiter (skip) and giving it its own, more generous one.
//
// Kept in its own file/app instance (not added to test/server.test.js),
// because express-rate-limit's in-memory counters persist for the life of
// the process/app instance - deliberately exhausting a limiter here must
// never bleed into the ~50 other assertions server.test.js makes against
// its own long-lived app instance.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = process.env.NODE_ENV || "test";
for (const key of [
  "WHITELIST_DB_HOST",
  "WHITELIST_DB_USER",
  "WHITELIST_DB_NAME",
  "WRITE_DB_HOST",
  "WRITE_DB_USER",
  "WRITE_DB_NAME",
  "SESSION_DB_HOST",
  "SESSION_DB_USER",
  "SESSION_DB_NAME",
  "SESSION_STORE"
]) {
  process.env[key] = "";
}

// A fresh require of the app, isolated from server.test.js's own long-lived
// instance/rate-limit counters - node:test runs each file as its own
// process, so this is a genuinely separate module registry, not a cache hit.
const app = require("../server/index.js");

let server;
let baseUrl;

test.before(() => {
  server = http.createServer(app);
  server.listen(0);
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(() => {
  server.close();
});

// Fires `count` requests to `path`, `batchSize` at a time - full concurrency
// (300+ simultaneous sockets to a freshly-listening local server) proved
// unreliable in practice (ECONNREFUSED from the OS/Node's own connection
// handling, nothing to do with the rate limiter itself); small concurrent
// batches stay fast without that flakiness, and express-rate-limit counts
// every request regardless of ordering/concurrency either way.
async function fireBatched(path, count, batchSize = 20) {
  const statuses = [];
  for (let i = 0; i < count; i += batchSize) {
    const n = Math.min(batchSize, count - i);
    const responses = await Promise.all(Array.from({ length: n }, () => fetch(`${baseUrl}${path}`)));
    statuses.push(...responses.map((r) => r.status));
  }
  return statuses;
}

// The realistic "worst case" from js/chat.js: up to ~450 requests/15min from
// one continuously-open, actively-polled chat tab (2 requests/4s cycle -
// conversations + the open thread's messages). Fired well past the OLD
// shared limit (300) to prove chat traffic no longer shares that budget -
// every one of these must succeed at the HTTP-status level (a 401 for "no
// session" is expected and fine; a 429 is exactly the bug this guards
// against).
test("chat endpoints tolerate well over the old shared 300/15min budget without 429ing", async () => {
  const REQUEST_COUNT = 340;
  const statuses = new Set(await fireBatched("/api/chat/conversations", REQUEST_COUNT));
  assert.ok(!statuses.has(429), `expected no 429s from ${REQUEST_COUNT} chat requests, got statuses: ${[...statuses]}`);
  // No session is established in this test, so every one of these is
  // expected to be a clean 401 (requireAuthApi) - confirms the requests
  // actually reached the route/auth layer rather than erroring some other
  // way that would also happen to produce a non-429 status.
  assert.deepEqual([...statuses], [401]);
});

// The general /api limiter must still protect every OTHER endpoint exactly
// as before - this only proves chat was carved out, not that rate limiting
// was weakened or removed. standardHeaders:true means every response from
// that limiter carries its configured ceiling in the RateLimit-Limit header
// (draft-7 format) - reading it back is a fast, deterministic way to confirm
// the general limiter's own limit is untouched (still 300) without needing
// to actually fire 300+ requests at a route this test doesn't care about
// exhausting.
test("a non-chat /api route still reports the original shared 300/15min limit", async () => {
  const res = await fetch(`${baseUrl}/api/me`);
  assert.equal(res.status, 401); // no session - expected, just proves the request reached the app
  const limitHeader = res.headers.get("ratelimit-limit");
  assert.ok(limitHeader, "expected the general /api limiter to still set a RateLimit-Limit header");
  assert.equal(limitHeader, "300");
});

// And the inverse - a chat response must carry ITS OWN limiter's ceiling,
// not the general one's, confirming skip() actually routed it to the
// dedicated limiter rather than just silently dropping enforcement.
test("a chat /api route reports its own, larger limit - not the general one's", async () => {
  const res = await fetch(`${baseUrl}/api/chat/conversations`);
  assert.equal(res.status, 401);
  const limitHeader = res.headers.get("ratelimit-limit");
  assert.ok(limitHeader, "expected the dedicated chat limiter to set a RateLimit-Limit header");
  assert.equal(limitHeader, "1200");
});
