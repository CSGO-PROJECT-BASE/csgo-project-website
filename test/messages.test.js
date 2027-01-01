"use strict";

// Messages and tickets for players with no Discord (22 Dec 2026):
// server/lib/messagesDb.js and server/routes/messages.js. The write pool is
// replaced with a small in-memory stand-in that answers each query by its text.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");
const session = require("express-session");

process.env.NODE_ENV = "test";
process.env.SITE_URL = "http://placeholder.test";
delete process.env.DB_MODE;

const PLAYER = "76561198000000501";
const OTHER = "76561198000000502";
let threads;
let posts;
let nextThread;
let nextPost;
let clock;
let lockHeld = false;
const lockQueue = [];

function reset() {
  lockHeld = false;
  lockQueue.length = 0;
  threads = [];
  posts = [];
  nextThread = 1;
  nextPost = 1;
  clock = 1_800_000_000;
}
reset();

// GET_LOCK as MariaDB does it: one holder at a time, the rest wait.
async function getLock() {
  while (lockHeld) await new Promise((resolve) => lockQueue.push(resolve));
  lockHeld = true;
}
function releaseLock() {
  lockHeld = false;
  const next = lockQueue.shift();
  if (next) next();
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

const fakePool = {
  getConnection: async () => ({
    query: async (sql, args) => {
      if (sql.includes("GET_LOCK")) {
        await getLock();
        return [[{ got: 1 }]];
      }
      if (sql.includes("RELEASE_LOCK")) {
        releaseLock();
        return [[{ released: 1 }]];
      }
      await tick(); // let other callers run between queries, as a real database would
      return fakePool.query(sql, args);
    },
    release: () => {}
  }),
  query: async (sql, args = []) => {
    const flat = sql.replace(/\s+/g, " ");
    if (flat.startsWith("SELECT COUNT(*) AS n FROM player_threads WHERE opened_from = ?")) {
      return [[{ n: threads.filter((t) => t.opened_from === args[0] && t.created_at > args[1]).length }]];
    }
    if (flat.startsWith("SELECT CAST(t.steam_id AS CHAR) AS steam_id, SUM(")) {
      const changed = new Set(threads.filter((t) => t.updated_at > args[0] || (t.player_seen_at || 0) > args[1]).map((t) => t.steam_id));
      return [
        [...changed].map((steam) => {
          const mine = threads.filter((t) => t.steam_id === steam);
          let unread = 0;
          for (const t of mine) unread += posts.filter((p) => p.thread_id === t.id && p.from_staff && p.created_at > t.player_read_at).length;
          return { steam_id: steam, unread };
        })
      ];
    }
    if (flat.startsWith("SELECT id, kind, topic, status, created_at, updated_at, player_read_at FROM player_threads")) {
      return [threads.filter((t) => t.steam_id === args[0]).sort((a, b) => b.updated_at - a.updated_at || b.id - a.id)];
    }
    if (flat.startsWith("SELECT thread_id, from_staff, body, created_at FROM player_thread_posts WHERE thread_id IN")) {
      return [posts.filter((p) => args[0].includes(p.thread_id))];
    }
    if (flat.startsWith("SELECT COUNT(*) AS n FROM player_thread_posts p JOIN player_threads")) {
      const mine = new Set(threads.filter((t) => t.steam_id === args[0]).map((t) => t.id));
      return [[{ n: posts.filter((p) => mine.has(p.thread_id) && !p.from_staff && p.created_at > args[1]).length }]];
    }
    if (flat.startsWith("SELECT COUNT(*) AS n FROM player_threads WHERE kind = 'ticket' AND status <> 'closed'")) {
      return [[{ n: threads.filter((t) => t.kind === "ticket" && t.status !== "closed").length }]];
    }
    if (flat.startsWith("INSERT INTO player_threads")) {
      const isNotice = flat.includes("'notice'");
      // The unique open_slot: one ticket that is not closed per player, whatever the timing.
      if (!isNotice && threads.some((t) => t.open_slot === args[5] && t.status !== "closed")) {
        const dup = new Error("Duplicate entry");
        dup.code = "ER_DUP_ENTRY";
        throw dup;
      }
      const t = isNotice
        ? { id: nextThread++, steam_id: args[0], kind: "notice", topic: args[1], status: "closed", created_at: args[2], updated_at: args[3], player_read_at: 0, ticket_channel_id: null }
        : { id: nextThread++, steam_id: args[0], kind: "ticket", topic: args[1], status: "new", created_at: args[2], updated_at: args[3], player_read_at: args[4], ticket_channel_id: null, open_slot: args[5], opened_from: args[6] };
      threads.push(t);
      return [{ insertId: t.id, affectedRows: 1 }];
    }
    if (flat.startsWith("INSERT INTO player_thread_posts (thread_id, from_staff, body, created_at, relayed) VALUES (?, 0")) {
      posts.push({ id: nextPost++, thread_id: args[0], from_staff: 0, body: args[1], created_at: args[2], relayed: 1 });
      return [{ affectedRows: 1 }];
    }
    if (flat.startsWith("INSERT INTO player_thread_posts (thread_id, from_staff, body, created_at) VALUES (?, 0")) {
      posts.push({ id: nextPost++, thread_id: args[0], from_staff: 0, body: args[1], created_at: args[2], relayed: 0 });
      return [{ affectedRows: 1 }];
    }
    if (flat.startsWith("INSERT INTO player_thread_posts (thread_id, from_staff, staff_name, body, created_at, relayed) VALUES (?, 1")) {
      posts.push({ id: nextPost++, thread_id: args[0], from_staff: 1, staff_name: args[1], body: args[2], created_at: args[3], relayed: 1 });
      return [{ affectedRows: 1 }];
    }
    if (flat.startsWith("SELECT CAST(steam_id AS CHAR) AS steam_id, status FROM player_threads WHERE id")) {
      return [threads.filter((t) => t.id === args[0]).map((t) => ({ steam_id: t.steam_id, status: t.status }))];
    }
    if (flat.startsWith("UPDATE player_threads SET updated_at = ?")) {
      const t = threads.find((x) => x.id === args[1]);
      t.updated_at = args[0];
      if (flat.includes("status = 'closed'")) t.status = "closed";
      return [{ affectedRows: 1 }];
    }
    if (flat.startsWith("UPDATE player_threads SET status = 'closed', open_slot = NULL")) {
      const t = threads.find((x) => x.id === args[0] && x.status !== "closed");
      if (t) Object.assign(t, { status: "closed", open_slot: null });
      return [{ affectedRows: t ? 1 : 0 }];
    }
    if (flat.startsWith("SELECT CAST(steam_id AS CHAR) AS steam_id FROM player_threads WHERE id")) {
      return [threads.filter((t) => t.id === args[0]).map((t) => ({ steam_id: t.steam_id }))];
    }
    if (flat.startsWith("UPDATE player_threads SET player_read_at")) {
      let n = 0;
      for (const t of threads.filter((x) => x.steam_id === args[2] && x.player_read_at < args[3])) {
        t.player_read_at = args[0];
        t.player_seen_at = args[1];
        n++;
      }
      return [{ affectedRows: n }];
    }
    if (flat.startsWith("SELECT t.id, CAST(t.steam_id AS CHAR)")) {
      return [threads.filter((t) => t.status === "new" && t.kind === "ticket").map((t) => ({ ...t, first_body: posts.find((p) => p.thread_id === t.id).body }))];
    }
    if (flat.startsWith("SELECT p.id, p.thread_id, p.body")) {
      return [
        posts
          .filter((p) => !p.relayed && !p.from_staff && threads.find((t) => t.id === p.thread_id).status === "open")
          .map((p) => ({ ...p, steam_id: threads.find((t) => t.id === p.thread_id).steam_id, channel_id: String(threads.find((t) => t.id === p.thread_id).ticket_channel_id) }))
      ];
    }
    if (flat.startsWith("UPDATE player_threads SET status = 'open'")) {
      const t = threads.find((x) => x.id === args[1] && x.status === "new");
      if (t) Object.assign(t, { status: "open", ticket_channel_id: args[0] });
      return [{ affectedRows: t ? 1 : 0 }];
    }
    if (flat.startsWith("UPDATE player_thread_posts SET relayed = 1")) {
      let n = 0;
      for (const p of posts.filter((x) => args[0].includes(x.id) && !x.from_staff)) {
        p.relayed = 1;
        n++;
      }
      return [{ affectedRows: n }];
    }
    throw new Error("unexpected query: " + flat);
  }
};

function inject(rel, exportsObj) {
  const file = require.resolve(path.join("..", "server", "lib", rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
}
inject("writeDb", { getPool: () => fakePool, isConfigured: () => true });
inject("db", { getPool: () => fakePool, isConfigured: () => true });
const realOpenId = require("../server/lib/steamOpenId");
let who = PLAYER;
let access = "allowed";
inject("steamOpenId", {
  generateState: realOpenId.generateState,
  buildAuthUrl: realOpenId.buildAuthUrl,
  verifyAssertion: async (query, expected) => (query.state && query.state === expected ? who : null)
});
inject("whitelistDb", {
  getAccessStatus: async () => access,
  isWhitelisted: async () => access === "allowed",
  STATUS_ALLOWED: "allowed",
  STATUS_BANNED: "banned",
  STATUS_NO_ACCESS: "no_access"
});

const realNow = Date.now;
Date.now = () => clock * 1000;
const messagesDb = require("../server/lib/messagesDb");
const messagesRouter = require("../server/routes/messages");
const authRouter = require("../server/routes/auth");
test.after(() => {
  Date.now = realNow;
});

test.beforeEach(() => {
  reset();
  who = PLAYER;
  access = "allowed";
});

test("one open ticket at a time, at most 3 a day, and words are needed", async () => {
  assert.deepEqual(await messagesDb.openTicket(PLAYER, "Bug or crash", "  "), { ok: false, error: "empty" });
  const first = await messagesDb.openTicket(PLAYER, "Bug or crash", "The game closes when I join a match.");
  assert.ok(first.ok);
  assert.deepEqual(await messagesDb.openTicket(PLAYER, "Bug or crash", "Another one please"), { ok: false, error: "open_already" });
  for (let i = 0; i < 2; i++) {
    threads.find((t) => t.status !== "closed").status = "closed";
    assert.ok((await messagesDb.openTicket(PLAYER, "Something else", "Question number " + i)).ok);
  }
  threads.find((t) => t.status !== "closed").status = "closed";
  assert.deepEqual(await messagesDb.openTicket(PLAYER, "Something else", "A fourth today"), { ok: false, error: "too_many" });
  clock += 25 * 3600;
  assert.ok((await messagesDb.openTicket(PLAYER, "Something else", "A new day")).ok);
});

test("a player can only answer their own open ticket; staff show as Staff; reading clears the count", async () => {
  const { id } = await messagesDb.openTicket(PLAYER, "My account or items", "My knife is gone from my inventory.");
  assert.deepEqual(await messagesDb.reply(OTHER, id, "I am someone else"), { ok: false, error: "not_yours" });
  await messagesDb.markTicketOpen(id, "123456789012345678");
  clock += 60;
  assert.deepEqual(await messagesDb.reply(PLAYER, id, "It was a Karambit."), { ok: true });

  const forBot = await messagesDb.listForBot(10);
  assert.equal(forBot.tickets.length, 0, "the ticket is open, not new");
  assert.equal(forBot.posts.length, 1);
  assert.equal(forBot.posts[0].channelId, "123456789012345678");
  await messagesDb.markRelayed([forBot.posts[0].id]);
  assert.equal((await messagesDb.listForBot(10)).posts.length, 0, "never copied twice");

  clock += 60;
  await messagesDb.staffReply(id, { text: "Found it, it is back now.", staffName: "SomeMod" });
  const state = await messagesDb.getThreads(PLAYER);
  assert.equal(state.unread, 1);
  const last = state.threads[0].posts.at(-1);
  assert.deepEqual(Object.keys(last).sort(), ["at", "fromStaff", "text"], "no staff name reaches the player");
  clock += 60;
  await messagesDb.markRead(PLAYER, messagesDb.newestStaffAt(state));
  assert.equal((await messagesDb.getThreads(PLAYER)).unread, 0);

  await messagesDb.staffReply(id, { text: "Closing this now.", staffName: "SomeMod", close: true });
  assert.deepEqual(await messagesDb.reply(PLAYER, id, "Wait one more thing"), { ok: false, error: "closed" });
});

test("hidden characters are taken out of what is saved", () => {
  assert.equal(messagesDb.cleanText("a\u202Eb\u200Bc\u0007d", 100), "abcd");
});

function startApp() {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "..", "views"));
  app.use(session({ name: "cs_sid", secret: "test", resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    res.locals.assetVersion = "t";
    next();
  });
  app.use("/auth", authRouter);
  app.use(messagesRouter);
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function cookieFrom(res, old) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : old;
}

async function signIn(base) {
  const start = await fetch(base + "/auth/steam?redirect=" + encodeURIComponent("/messages.html"), { redirect: "manual" });
  const cookie = cookieFrom(start);
  const state = new URL(new URL(start.headers.get("location")).searchParams.get("openid.return_to")).searchParams.get("state");
  const cb = await fetch(`${base}/auth/steam/callback?state=${state}&openid.mode=id_res`, { redirect: "manual", headers: { Cookie: cookie } });
  return { cb, cookie: cookieFrom(cb, cookie) };
}

const tokenIn = (html) => (html.match(/name="token" value="([0-9a-f]+)"/) || [])[1];

test("the page: someone with no Discord signs in, opens a ticket and reads the answer", async () => {
  access = "no_access"; // got in through the website check, not a member yet
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    assert.match(await (await fetch(base + "/messages.html")).text(), /Sign In With Steam/);
    const { cb, cookie } = await signIn(base);
    assert.equal(cb.headers.get("location"), "/messages.html");
    const page = await (await fetch(base + "/messages.html", { headers: { Cookie: cookie } })).text();
    assert.match(page, /Open a ticket/);
    const sent = await fetch(base + "/messages/ticket", {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokenIn(page), topic: "Signing in or my code", text: "My code says it is used already." }).toString()
    });
    assert.equal(sent.status, 303);
    assert.equal(threads.length, 1);
    assert.equal(threads[0].steam_id, PLAYER, "the Steam account comes from the sign-in");
    await messagesDb.markTicketOpen(threads[0].id, "123456789012345678");
    clock += 120;
    await messagesDb.staffReply(threads[0].id, { text: "Try again now, I reset it.", staffName: "SomeMod" });
    const after = await (await fetch(base + "/messages.html", { headers: { Cookie: cookie } })).text();
    assert.match(after, /Try again now, I reset it\./);
    assert.match(after, /1 new/);
    assert.doesNotMatch(after, /SomeMod/);
  } finally {
    server.close();
  }
});


test("review 23 Dec: 30 sends at once make one ticket, and the total is capped", async () => {
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => messagesDb.openTicket(PLAYER, "Bug or crash", "Flood number " + i)));
  assert.equal(all.filter((r) => r.ok).length, 1);
  assert.equal(threads.length, 1);
  for (let i = 0; i < messagesDb.MAX_OPEN_TICKETS; i++) {
    threads.push({ id: nextThread++, steam_id: "7656119800000" + String(1000 + i), kind: "ticket", status: "open", created_at: clock, updated_at: clock, player_read_at: 0, open_slot: "x" + i });
  }
  assert.deepEqual(await messagesDb.openTicket(OTHER, "Bug or crash", "Is anybody there?"), { ok: false, error: "busy" });
});

test("review 23 Dec: a long Russian message fits, a too long one is refused and kept, and a late answer stays unread", async () => {
  const russian = ("Игра не запускается " + "я".repeat(1990)).slice(0, 2000);
  assert.ok((await messagesDb.openTicket(PLAYER, "Bug or crash", russian)).ok);
  assert.equal(posts[0].body.length, 2000);
  assert.deepEqual(await messagesDb.reply(PLAYER, threads[0].id, russian + "ещё"), { ok: false, error: "too_long" });
  // The page shows one staff answer; a second lands while it loads.
  await messagesDb.markTicketOpen(threads[0].id, "123456789012345678");
  clock += 60;
  await messagesDb.staffReply(threads[0].id, { text: "First answer", staffName: "SomeMod" });
  const shown = await messagesDb.getThreads(PLAYER);
  clock += 1;
  await messagesDb.staffReply(threads[0].id, { text: "Second answer", staffName: "SomeMod" });
  await messagesDb.markRead(PLAYER, messagesDb.newestStaffAt(shown));
  assert.equal((await messagesDb.getThreads(PLAYER)).unread, 1);
});

test("review 23 Dec: the page takes 2,000 Russian letters and keeps the words when it says no", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    const { cookie } = await signIn(base);
    const page = await (await fetch(base + "/messages.html", { headers: { Cookie: cookie } })).text();
    const russian = ("Игра не запускается " + "я".repeat(1990)).slice(0, 2000);
    const sent = await fetch(base + "/messages/ticket", {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokenIn(page), topic: "Bug or crash", text: russian }).toString()
    });
    assert.equal(sent.status, 303);
    const page2 = await (await fetch(base + "/messages.html", { headers: { Cookie: cookie } })).text();
    const again = await fetch(base + "/messages/reply", {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokenIn(page2), threadId: String(threads[0].id), reply: "Ещё одно " + russian }).toString()
    });
    const html = await again.text();
    assert.equal(again.status, 400);
    assert.match(html, /longer than 2,000 letters/);
    assert.match(html, /Ещё одно Игра не запускается/, "the words are still in the box");
  } finally {
    server.close();
  }
});


test("round 3: 300 new players at once stop at the places for players with no account; the last ones are kept", async () => {
  const steam = (i) => "7656119810" + String(1000000 + i);
  const all = await Promise.all(
    Array.from({ length: 300 }, (_, i) => messagesDb.openTicket(steam(i), "Bug or crash", "Flood from player " + i, { hasAccount: false }))
  );
  assert.equal(all.filter((r) => r.ok).length, messagesDb.NEWCOMER_PLACES);
  assert.ok(all.filter((r) => !r.ok).every((r) => r.error === "busy"));
  // A player who already has a game account still gets in, up to the full limit.
  const members = await Promise.all(
    Array.from({ length: 50 }, (_, i) => messagesDb.openTicket(steam(500 + i), "Bug or crash", "Member " + i, { hasAccount: true }))
  );
  assert.equal(members.filter((r) => r.ok).length, messagesDb.MAX_OPEN_TICKETS - messagesDb.NEWCOMER_PLACES);
  assert.equal(threads.filter((t) => t.status !== "closed").length, messagesDb.MAX_OPEN_TICKETS);
  const forBot = await messagesDb.listForBot(10);
  assert.equal(forBot.openTickets, messagesDb.MAX_OPEN_TICKETS);
  assert.equal(forBot.maxOpen, messagesDb.MAX_OPEN_TICKETS);
});

test("round 3: one connection can open only a few new tickets a day, whatever account it signs in with", async () => {
  const from = "a".repeat(32);
  const results = [];
  for (let i = 0; i < messagesDb.TICKETS_PER_CONNECTION_A_DAY + 2; i++) {
    results.push(await messagesDb.openTicket("7656119820" + String(1000000 + i), "Bug or crash", "Account number " + i, { from }));
  }
  assert.equal(results.filter((r) => r.ok).length, messagesDb.TICKETS_PER_CONNECTION_A_DAY);
  assert.equal(results.at(-1).error, "too_many");
  assert.ok(!threads.some((t) => t.opened_from && t.opened_from !== from), "only the scramble is kept");
  clock += 25 * 3600;
  assert.ok((await messagesDb.openTicket("76561198209999999", "Bug or crash", "A new day", { from })).ok);
});

test("round 3: the launcher count goes back to 0 however late the player reads", async () => {
  const { id } = await messagesDb.openTicket(PLAYER, "Bug or crash", "It crashes on the first round.");
  await messagesDb.markTicketOpen(id, "123456789012345678");
  clock += 60;
  await messagesDb.staffReply(id, { text: "Which map was it?", staffName: "SomeMod" });
  const sentAt = clock;
  assert.deepEqual(await messagesDb.unreadFor(sentAt - 120), [{ steamId: PLAYER, unread: 1 }]);
  clock += 3 * 3600; // read three hours later; the bot last sent counts a minute ago
  const lastSent = clock - 60;
  const state = await messagesDb.getThreads(PLAYER);
  await messagesDb.markRead(PLAYER, messagesDb.newestStaffAt(state));
  assert.deepEqual(await messagesDb.unreadFor(lastSent - 120), [{ steamId: PLAYER, unread: 0 }]);
});


test("round 4: one IPv6 home is one connection for the 5 a day", () => {
  const { connectionTag } = messagesRouter._forTests;
  const req = (ip) => ({ ip, get: () => "" });
  assert.equal(connectionTag(req("2001:db8:1:2::1")), connectionTag(req("2001:db8:1:2:ffff:1:2:3")));
  assert.notEqual(connectionTag(req("2001:db8:1:2::1")), connectionTag(req("2001:db8:9:9::1")));
  assert.notEqual(connectionTag(req("203.0.113.1")), connectionTag(req("203.0.113.2")));
  assert.match(connectionTag(req("203.0.113.1")), /^[0-9a-f]{32}$/);
});
