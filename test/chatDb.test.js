"use strict";

// Coverage for server/lib/chatDb.js's privacy gate and message validation -
// listMessages/sendMessage both re-check areFriends() server-side on every
// call (a client can't read or send into a thread just by knowing a
// SteamID, regardless of what the UI otherwise allows), which is real
// security-relevant logic, not incidental. Same mocked-pool technique as
// test/friendsDb.test.js/test/adminDb.test.js - server/lib/writeDb.js and
// server/lib/friendsDb.js (chatDb.js's only two dependencies with real
// side effects) are both swapped via the require cache.

const test = require("node:test");
const assert = require("node:assert/strict");

const writeDbPath = require.resolve("../server/lib/writeDb");
const friendsDbPath = require.resolve("../server/lib/friendsDb");

/** @type {{sql: string, params: unknown[]}[]} */
let writeCalls;
let areFriendsCallCount;
let scenario;

require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        writeCalls.push({ sql, params });
        if (sql.includes("FROM website_chat_messages") && sql.includes("SELECT")) {
          return [scenario.messageRows];
        }
        if (sql.startsWith("INSERT INTO website_chat_messages")) {
          return [{ insertId: 987 }];
        }
        return [{ affectedRows: 1 }];
      }
    })
  }
};

require.cache[friendsDbPath] = {
  id: friendsDbPath,
  filename: friendsDbPath,
  loaded: true,
  exports: {
    areFriends: async () => {
      areFriendsCallCount++;
      return scenario.areFriends;
    }
  }
};

const chatDb = require("../server/lib/chatDb");

test.beforeEach(() => {
  writeCalls = [];
  areFriendsCallCount = 0;
  scenario = { areFriends: true, messageRows: [] };
});

test("listMessages returns nothing and never queries the table for two players who aren't friends", async () => {
  scenario.areFriends = false;
  const messages = await chatDb.listMessages("76561198000000001", "76561198000000002", 50);
  assert.deepEqual(messages, []);
  assert.equal(writeCalls.length, 0, "must not even query the message table for a non-friend pair");
});

test("listMessages returns real rows in chronological order (oldest first) for friends", async () => {
  // The SQL fetches DESC (newest first, for LIMIT to cap at the most
  // recent N) - listMessages must reverse it back to chronological for a
  // conversation view that reads top-to-bottom.
  scenario.messageRows = [
    { message_id: 3, sender_steam_id: "76561198000000002", recipient_steam_id: "76561198000000001", body: "third", sent_at: 300, read_at: null },
    { message_id: 2, sender_steam_id: "76561198000000001", recipient_steam_id: "76561198000000002", body: "second", sent_at: 200, read_at: 250 },
    { message_id: 1, sender_steam_id: "76561198000000001", recipient_steam_id: "76561198000000002", body: "first", sent_at: 100, read_at: 250 }
  ];
  const messages = await chatDb.listMessages("76561198000000001", "76561198000000002", 50);
  assert.deepEqual(messages.map((m) => m.messageId), [1, 2, 3]);
  assert.equal(messages[1].read, true); // message 2's read_at is set
  assert.equal(messages[2].read, false); // message 3's read_at is null
});

test("sendMessage rejects an empty/whitespace-only body without touching areFriends or the database", async () => {
  const result = await chatDb.sendMessage("76561198000000001", "76561198000000002", "   ");
  assert.equal(result.ok, false);
  assert.match(result.error, /can't be empty/i);
  assert.equal(areFriendsCallCount, 0);
  assert.equal(writeCalls.length, 0);
});

test("sendMessage rejects a message over the length cap without touching areFriends or the database", async () => {
  const result = await chatDb.sendMessage("76561198000000001", "76561198000000002", "x".repeat(2001));
  assert.equal(result.ok, false);
  assert.match(result.error, /too long/i);
  assert.equal(areFriendsCallCount, 0);
});

test("sendMessage rejects messaging yourself before ever checking the friends table", async () => {
  const result = await chatDb.sendMessage("76561198000000001", "76561198000000001", "hi");
  assert.equal(result.ok, false);
  assert.match(result.error, /message yourself/i);
  assert.equal(areFriendsCallCount, 0, "the self-check must short-circuit before the (more expensive) friends check");
});

test("sendMessage rejects two real, distinct players who are not friends", async () => {
  scenario.areFriends = false;
  const result = await chatDb.sendMessage("76561198000000001", "76561198000000002", "hi");
  assert.equal(result.ok, false);
  assert.match(result.error, /only message accepted friends/i);
  assert.equal(writeCalls.length, 0, "must not insert a message for a non-friend pair");
});

test("sendMessage inserts and returns a trimmed message for two real friends", async () => {
  const result = await chatDb.sendMessage("76561198000000001", "76561198000000002", "  hello there  ");
  assert.equal(result.ok, true);
  assert.equal(result.message.body, "hello there");
  assert.equal(result.message.read, false);
  const insert = writeCalls.find((c) => c.sql.startsWith("INSERT INTO website_chat_messages"));
  assert.deepEqual(insert.params.slice(0, 3), ["76561198000000001", "76561198000000002", "hello there"]);
});

test("markRead marks messages sent TO the caller (not their own sent messages) as read", async () => {
  await chatDb.markRead("76561198000000001", "76561198000000002");
  const update = writeCalls.find((c) => c.sql.startsWith("UPDATE website_chat_messages"));
  assert.ok(update, "expected an UPDATE call");
  // sender_steam_id = otherSteamId (them), recipient_steam_id = steamId (me) -
  // swapping these would mark the caller's OWN sent messages as read instead
  // of the ones actually received, silently breaking unread counts.
  assert.deepEqual(update.params.slice(1), ["76561198000000002", "76561198000000001"]);
});
