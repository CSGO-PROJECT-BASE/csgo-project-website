"use strict";

// Frontend coverage for js/chat.js - the highest-priority file per the
// current pass, and the one with the most real behavior to get wrong:
// deduplicated polling (only append genuinely new messages, never wipe and
// rebuild the whole thread on every 4s tick), and honest error states (a
// failed load/send must never look like nothing happened).
//
// Timers: chat.js drives polling via window.setInterval(poll, POLL_MS).
// jsdom's window has its OWN timer implementation, separate from Node's
// global setInterval/setTimeout - node:test's built-in timer mocking patches
// the latter, not the former, so it doesn't reach code running inside the
// jsdom vm context at all. Rather than reach for a third-party fake-timer
// library, this stubs window.setInterval/clearInterval BEFORE chat.js loads
// to simply CAPTURE the poll callback instead of scheduling it - the test
// then invokes that captured function directly whenever it wants to
// simulate "one poll tick happened", fully synchronously and
// deterministically. No real waiting, no timing flakiness.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

const CHAT_HTML = `<!doctype html><html><body>
  <div class="chat-content">
  <div class="chat-list" role="listbox" aria-label="Conversations" id="chatThreadList"></div>
  <p class="empty-state" id="chatNoFriendsState" hidden>
    <span class="empty-state-title">No friends yet</span>
  </p>
  <div class="empty-state empty-state--error" id="chatConversationsError" hidden>
    <button class="btn btn--secondary btn--sm" type="button" id="chatConversationsRetry">Retry</button>
  </div>
  <div class="chat-room-header" id="chatRoomHeader" hidden>
    <button type="button" id="chatBackBtn"></button>
    <span class="avatar avatar--md room-avatar" id="chatRoomAvatar"></span>
    <h2 id="chatRoomName">-</h2>
  </div>
  <div class="chat-messages" id="chatMessages" aria-live="polite">
    <p class="empty-state" id="chatSelectState">
      <span class="empty-state-title">Select a conversation</span>
    </p>
  </div>
  <p class="chat-connection-notice" id="chatConnectionNotice" role="status" hidden>Having trouble reconnecting&hellip;</p>
  <form class="chat-input-panel" id="chatForm" hidden>
    <input class="field-input chat-input" type="text" id="chatInput" maxlength="2000" />
    <button class="btn btn--primary chat-send-btn" type="submit">Send</button>
  </form>
  </div>
  <button id="chatMuteBtn" hidden></button>
</body></html>`;

// Builds a fetch mock backed by a mutable `scenario` object, and a `calls`
// log every test can assert against. Matches the real API shapes exactly
// (see server/routes/chat.js) - a test that gets these wrong would be
// testing a fictional API, not this one.
function makeFetchMock(scenario, calls) {
  return async function fetchMock(url, options) {
    calls.push({ url: String(url), method: (options && options.method) || "GET" });
    const method = (options && options.method) || "GET";

    if (url === "/api/chat/conversations" && method === "GET") {
      if (scenario.conversationsError) return { ok: false, status: 500, json: async () => ({ error: "internal_error" }) };
      return { ok: true, status: 200, json: async () => ({ conversations: scenario.conversations || [] }) };
    }
    const messagesMatch = /^\/api\/chat\/([^/]+)\/messages$/.exec(url);
    if (messagesMatch && method === "GET") {
      const steamId = messagesMatch[1];
      if (scenario.messagesError && scenario.messagesError[steamId]) {
        return { ok: false, status: 500, json: async () => ({ error: "internal_error" }) };
      }
      return { ok: true, status: 200, json: async () => ({ messages: (scenario.messagesByThread && scenario.messagesByThread[steamId]) || [] }) };
    }
    if (messagesMatch && method === "POST") {
      if (scenario.beforeSendAnswer) await scenario.beforeSendAnswer;
      if (scenario.sendFails) return { ok: false, status: 400, json: async () => ({ error: "internal_error" }) };
      const body = JSON.parse(options.body);
      const message = {
        messageId: scenario.nextMessageId || 999,
        senderSteamId: scenario.currentUserSteamId,
        recipientSteamId: messagesMatch[1],
        body: body.body,
        sentAt: Math.floor(Date.now() / 1000),
        read: false
      };
      return { ok: true, status: 200, json: async () => ({ ok: true, message }) };
    }
    const readMatch = /^\/api\/chat\/([^/]+)\/read$/.exec(url);
    if (readMatch && method === "POST") {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error("unmocked fetch: " + method + " " + url);
  };
}

async function setupChat(scenario) {
  const calls = [];
  let capturedPollFn = null;
  const window = await loadClientScript(["util.js", "chat.js"], {
    html: CHAT_HTML,
    fetch: makeFetchMock(scenario, calls),
    stub(win) {
      win.CSAuth = { getCurrentUser: async () => ({ steamId: scenario.currentUserSteamId }) };
      // See this file's header - captures the poll callback instead of
      // actually scheduling it, so tests can invoke "one poll tick" on
      // demand instead of waiting on real time.
      win.setInterval = (fn) => { capturedPollFn = fn; return 1; };
      win.clearInterval = () => {};
      Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
    }
  });
  // init() awaits getCurrentUser() and the first loadConversations() before
  // calling startPolling - both are real microtask/promise chains kicked
  // off by the DOMContentLoaded dispatch inside loadClientScript, so they
  // need a moment to settle before the test can rely on the DOM being
  // painted or capturedPollFn being set.
  await flush();
  return {
    window,
    calls,
    poll: async () => { assert.ok(capturedPollFn, "expected polling to have started"); capturedPollFn(); await flush(); }
  };
}

// Lets pending microtasks (promise .then chains) actually run - jsdom's
// event loop still goes through Node's real microtask queue, so a handful
// of empty-macrotask ticks is enough to let a chain of `await fetch(...).then(...)`
// calls fully settle without needing real elapsed time.
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function baseScenario(overrides) {
  return Object.assign(
    {
      currentUserSteamId: "76561198000000001",
      conversations: [],
      messagesByThread: {},
      messagesError: {},
      conversationsError: false,
      sendFails: false
    },
    overrides
  );
}

test("renders the conversation list from the real API shape, with names HTML-escaped", async () => {
  const scenario = baseScenario({
    conversations: [
      { steamId: "76561198000000002", personaName: '<b>Evil</b> "Name"', avatarUrl: null, lastMessage: "hi", lastMessageWasMine: false, lastSentAt: 100, unread: 2, lastSeenAt: null }
    ]
  });
  const { window } = await setupChat(scenario);
  const threadButtons = window.document.querySelectorAll(".chat-thread");
  assert.equal(threadButtons.length, 1);
  // Checked via the real parsed DOM, not a substring match on serialized
  // HTML - innerHTML re-escapes different characters depending on WHERE a
  // character sits (a literal < inside an already-quoted alt="" attribute
  // needs no further escaping to be inert, unlike inside text content), so
  // a naive string search can't reliably tell "safely inert" apart from
  // "actually injected". The DOM itself can: no real <b> element must exist
  // anywhere in the rendered row, and both the visible name and the
  // avatar's alt text must round-trip to the exact original string.
  assert.equal(threadButtons[0].querySelectorAll("b").length, 0, "the name must never become a real element");
  assert.equal(threadButtons[0].querySelector("strong").textContent, '<b>Evil</b> "Name"');
  assert.equal(threadButtons[0].querySelector("img").getAttribute("alt"), '<b>Evil</b> "Name"');
});

test("a conversations load failure shows the error state with a working retry button", async () => {
  const scenario = baseScenario({ conversationsError: true });
  const { window, calls } = await setupChat(scenario);
  const errorState = window.document.getElementById("chatConversationsError");
  assert.equal(errorState.hidden, false);

  scenario.conversationsError = false;
  scenario.conversations = [{ steamId: "76561198000000002", personaName: "Bob", unread: 0 }];
  window.document.getElementById("chatConversationsRetry").click();
  await flush();
  assert.equal(errorState.hidden, true);
  assert.equal(window.document.querySelectorAll(".chat-thread").length, 1);
  assert.ok(calls.filter((c) => c.url === "/api/chat/conversations").length >= 2, "retry must actually re-fetch");
});

test("opening a thread loads and renders its messages, escaped, and marks it read", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({
    conversations: [{ steamId: otherId, personaName: "Bob", unread: 1 }],
    messagesByThread: {
      [otherId]: [
        { messageId: 1, senderSteamId: otherId, recipientSteamId: "76561198000000001", body: "hello <script>", sentAt: 100, read: false }
      ]
    }
  });
  const { window, calls } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const messagesEl = window.document.getElementById("chatMessages");
  // Checked via the real parsed DOM (see the earlier escaping test's
  // comment for why a substring match on serialized HTML isn't reliable
  // enough on its own): no real <script> element anywhere, and the bubble's
  // text content round-trips to the exact original string.
  assert.equal(messagesEl.querySelectorAll("script").length, 0, "the message body must never become a real <script> element");
  assert.match(messagesEl.querySelector(".chat-bubble").textContent, /hello <script>/);
  assert.ok(calls.some((c) => c.url === `/api/chat/${otherId}/read` && c.method === "POST"), "opening a thread must mark it read");
});

test("a message-load failure shows a retry state instead of an empty or stale thread", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({
    conversations: [{ steamId: otherId, personaName: "Bob", unread: 0 }],
    messagesError: { [otherId]: true }
  });
  const { window } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const messagesEl = window.document.getElementById("chatMessages");
  assert.ok(messagesEl.querySelector('[data-action="retry-thread"]'), "expected a retry affordance on failure");
  assert.match(messagesEl.textContent, /Couldn't load messages/i);
});

test("a poll tick appends only genuinely new messages - it never wipes and rebuilds the thread", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({
    conversations: [{ steamId: otherId, personaName: "Bob", unread: 0 }],
    messagesByThread: {
      [otherId]: [{ messageId: 1, senderSteamId: otherId, recipientSteamId: "76561198000000001", body: "first", sentAt: 100, read: true }]
    }
  });
  const { window, poll } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const messagesEl = window.document.getElementById("chatMessages");
  const firstBubble = messagesEl.querySelector(".message-row");
  assert.ok(firstBubble, "expected the first message to have rendered");

  // Simulate the next poll returning the SAME message plus one new one.
  scenario.messagesByThread[otherId] = [
    { messageId: 1, senderSteamId: otherId, recipientSteamId: "76561198000000001", body: "first", sentAt: 100, read: true },
    { messageId: 2, senderSteamId: otherId, recipientSteamId: "76561198000000001", body: "second", sentAt: 200, read: false }
  ];
  await poll();

  const rows = messagesEl.querySelectorAll(".message-row");
  assert.equal(rows.length, 2, "expected exactly one new bubble to be appended, not a duplicate of the first");
  // The ORIGINAL DOM node must still be the same object - proof this was an
  // append, not innerHTML wiped and rebuilt from scratch (which would have
  // discarded scroll position and re-triggered every reveal/aria-live
  // announcement for messages the reader had already seen).
  assert.equal(messagesEl.querySelector(".message-row"), firstBubble);
  assert.match(messagesEl.textContent, /second/);
});

test("a poll failure shows the connection notice without disturbing the messages already on screen; it clears once a poll succeeds again", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({
    conversations: [{ steamId: otherId, personaName: "Bob", unread: 0 }],
    messagesByThread: {
      [otherId]: [{ messageId: 1, senderSteamId: otherId, recipientSteamId: "76561198000000001", body: "first", sentAt: 100, read: true }]
    }
  });
  const { window, poll } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const notice = window.document.getElementById("chatConnectionNotice");
  assert.equal(notice.hidden, true);

  scenario.messagesError = { [otherId]: true };
  await poll();
  assert.equal(notice.hidden, false, "a failed poll must surface the connection notice");
  assert.match(window.document.getElementById("chatMessages").textContent, /first/, "existing messages must stay visible through a poll failure");

  scenario.messagesError = {};
  await poll();
  assert.equal(notice.hidden, true, "the notice must clear once polling recovers");
});

test("sending a message appends it optimistically and clears the input", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({ conversations: [{ steamId: otherId, personaName: "Bob", unread: 0 }], messagesByThread: { [otherId]: [] } });
  const { window } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const input = window.document.getElementById("chatInput");
  input.value = "hey there";
  window.document.getElementById("chatForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await flush();

  assert.equal(input.value, "", "the input must clear once the message is sent");
  assert.match(window.document.getElementById("chatMessages").textContent, /hey there/);
});

test("a failed send restores the typed message to the input instead of losing it", async () => {
  const otherId = "76561198000000002";
  const scenario = baseScenario({ conversations: [{ steamId: otherId, personaName: "Bob", unread: 0 }], messagesByThread: { [otherId]: [] }, sendFails: true });
  const { window } = await setupChat(scenario);
  window.document.querySelector(".chat-thread").click();
  await flush();

  const input = window.document.getElementById("chatInput");
  input.value = "this should not be lost";
  window.document.getElementById("chatForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await flush();

  assert.equal(input.value, "this should not be lost", "a failed send must give the player their draft back, not silently discard it");
  assert.equal(input.disabled, false, "the input must be re-enabled after a failed send");
});

test("on a phone, tapping a conversation opens it and the back button returns to the list", async () => {
  const { window } = await setupChat(baseScenario({
    conversations: [
      { steamId: "76561198000000002", personaName: "Bob", avatarUrl: null, lastMessage: "hi", lastMessageWasMine: false, lastSentAt: 100, unread: 0, lastSeenAt: null }
    ]
  }));
  const page = window.document.querySelector(".chat-content");
  assert.equal(page.classList.contains("is-room-open"), false);
  window.document.querySelector(".chat-thread").click();
  await flush();
  assert.equal(page.classList.contains("is-room-open"), true);
  window.document.getElementById("chatBackBtn").click();
  await flush();
  assert.equal(page.classList.contains("is-room-open"), false);
});

const BOB = "76561198000000002";
const ANN = "76561198000000003";

// Sends a message to Bob, opens Ann before the answer is back, then lets it arrive.
// viaBack: goes back to the list first, and opens Ann only after the answer.
async function sendToBobThenOpenAnn(sendFails, viaBack) {
  let answer;
  const scenario = baseScenario({
    conversations: [{ steamId: BOB, personaName: "Bob", unread: 0 }, { steamId: ANN, personaName: "Ann", unread: 0 }],
    messagesByThread: { [BOB]: [], [ANN]: [] },
    beforeSendAnswer: new Promise((resolve) => { answer = resolve; }),
    sendFails
  });
  const { window, calls } = await setupChat(scenario);
  const doc = window.document;
  const open = async (id) => { doc.querySelector(`[data-steam-id="${id}"]`).click(); await flush(); };
  const input = doc.getElementById("chatInput");
  await open(BOB);
  input.value = "only for Bob";
  doc.getElementById("chatForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  if (viaBack) doc.getElementById("chatBackBtn").click();
  else await open(ANN);
  answer();
  await flush();
  if (viaBack) await open(ANN);
  return { doc, input, open, calls };
}

test("a message sent to one player never shows in another player's conversation", async () => {
  const { doc, calls } = await sendToBobThenOpenAnn(false);
  assert.doesNotMatch(doc.getElementById("chatMessages").textContent, /only for Bob/);
  const posts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages"));
  assert.deepEqual(posts.map((c) => c.url), [`/api/chat/${BOB}/messages`]);
});

test("a failed message goes back in its own conversation's box, never another player's", async () => {
  const { input, open } = await sendToBobThenOpenAnn(true);
  assert.equal(input.value, "");
  await open(BOB);
  assert.equal(input.value, "only for Bob");
});

test("pressing the back button while a message is sending: if it fails, it only comes back for the player it was for", async () => {
  const { input, open } = await sendToBobThenOpenAnn(true, true);
  assert.equal(input.value, "");
  await open(BOB);
  assert.equal(input.value, "only for Bob");
  await open(ANN);
  assert.equal(input.value, "");
});

test("unsent text stays with the player it was typed for", async () => {
  const scenario = baseScenario({
    conversations: [{ steamId: BOB, personaName: "Bob", unread: 0 }, { steamId: ANN, personaName: "Ann", unread: 0 }],
    messagesByThread: { [BOB]: [], [ANN]: [] }
  });
  const { window } = await setupChat(scenario);
  const doc = window.document;
  const input = doc.getElementById("chatInput");
  const open = async (id) => { doc.querySelector(`[data-steam-id="${id}"]`).click(); await flush(); };
  await open(BOB);
  input.value = "half a thought";
  doc.getElementById("chatBackBtn").click();
  await open(ANN);
  assert.equal(input.value, "");
  await open(BOB);
  assert.equal(input.value, "half a thought");
});
