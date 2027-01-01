"use strict";

// Frontend coverage for js/app.js's chat-badge fetch - specifically the
// duplicate-request fix: on every page it must fetch /api/chat/conversations
// once to compute the sidebar badge, EXCEPT the Chat page itself, where
// js/chat.js's own load already fetches the same endpoint and sets the same
// badge moments later - firing both was a real, measurable duplicate
// request on every single Chat page load (see the fix's own comment).

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function makeFetchMock(calls) {
  return async function fetchMock(url) {
    calls.push(String(url));
    if (String(url) === "/api/chat/conversations") {
      return { ok: true, json: async () => ({ conversations: [{ steamId: "1", unread: 3 }] }) };
    }
    throw new Error("unmocked fetch: " + url);
  };
}

async function setupApp(html) {
  const calls = [];
  const window = await loadClientScript("app.js", {
    html,
    fetch: makeFetchMock(calls),
    stub(win) {
      win.CSAuth = { requireAuth: async () => true };
      win.CSUtil = { setChatBadge: () => {} };
    }
  });
  await flush();
  return { window, calls };
}

test("fetches the unread chat count on a normal (non-chat) page", async () => {
  const { calls } = await setupApp("<!doctype html><html><body></body></html>");
  assert.ok(calls.includes("/api/chat/conversations"), "expected the badge fetch to run on a normal page");
});

test("skips the badge fetch on the Chat page itself, where chat.js already fetches and sets it", async () => {
  const { calls } = await setupApp('<!doctype html><html><body><div id="chatThreadList"></div></body></html>');
  assert.equal(calls.length, 0, "expected no duplicate /api/chat/conversations request on the Chat page");
});
