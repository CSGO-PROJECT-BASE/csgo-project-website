"use strict";

// Ban appeals (11 Dec 2026): server/lib/banAppealsDb.js, server/routes/appeal.js
// and the banned sign-in in server/routes/auth.js.
//
// The two database pools are replaced with a stand-in that keeps bans and
// appeals in memory and answers each query by its text. The real SQL was also
// run against MariaDB by hand (see the change notes).

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");
const session = require("express-session");

process.env.NODE_ENV = "test";
process.env.SITE_URL = "http://placeholder.test";
delete process.env.DB_MODE;

const BANNED = "76561198000000302";
const CLEAN = "76561198000000301";
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

let bans;
let appeals;
let tableMissing;
let accessAnswer;
let nextId;

function reset() {
  bans = [{ ban_id: 7, steam_id: BANNED, reason: "Cheating (wallhack)", scope: "all", created_at: now() - 3 * DAY, expires_at: 0, lifted_at: 0 }];
  appeals = [];
  tableMissing = false;
  accessAnswer = "banned";
  nextId = 1;
}
reset();

function noTable() {
  return Object.assign(new Error("Table 'ban_appeals' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
}

const fakePool = {
  query: async (sql, args = []) => {
    const flat = sql.replace(/\s+/g, " ");
    if (flat.includes("FROM player_bans")) {
      const [id, at] = args;
      assert.match(flat, /lifted_at = 0 AND \(expires_at = 0 OR expires_at > \?\)/);
      return [bans.filter((b) => b.steam_id === String(id) && b.lifted_at === 0 && (b.expires_at === 0 || b.expires_at > at))];
    }
    if (!flat.includes("ban_appeals")) throw new Error("unexpected query: " + flat);
    if (tableMissing) throw noTable();
    if (flat.startsWith("SELECT id, status, created_at, decided_at, staff_reply FROM ban_appeals WHERE steam_id")) {
      const mine = appeals.filter((a) => a.steam_id === String(args[0])).sort((a, b) => b.created_at - a.created_at || b.id - a.id);
      return [mine.slice(0, 1)];
    }
    if (flat.startsWith("INSERT INTO ban_appeals")) {
      const [steamId, banId, reason, discordName, answer, extra, createdAt, steamAgain] = args;
      assert.equal(steamId, steamAgain);
      if (appeals.some((a) => a.steam_id === steamId && ["new", "open"].includes(a.status))) return [{ affectedRows: 0 }];
      const id = nextId++;
      appeals.push({ id, steam_id: steamId, ban_id: banId, ban_reason: reason, discord_name: discordName, answer, extra, status: "new", created_at: createdAt, decided_at: 0, staff_reply: "", ticket_channel_id: null });
      return [{ affectedRows: 1, insertId: id }];
    }
    if (flat.includes("WHERE status = 'new' ORDER BY")) {
      return [appeals.filter((a) => a.status === "new").slice(0, args[0])];
    }
    if (flat.startsWith("SELECT status, COUNT(*)")) {
      const counts = {};
      for (const a of appeals.filter((x) => x.steam_id === args[0] && x.id < args[1])) counts[a.status] = (counts[a.status] || 0) + 1;
      return [Object.entries(counts).map(([status, n]) => ({ status, n }))];
    }
    if (flat.startsWith("UPDATE ban_appeals SET status = 'open'")) {
      const a = appeals.find((x) => x.id === args[2] && x.status === "new");
      if (a) Object.assign(a, { status: "open", ticket_channel_id: args[0], ticket_opened_at: args[1] });
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (flat.startsWith("UPDATE ban_appeals SET status = ?, decided_at")) {
      const [status, decidedAt, by, reply, id] = args;
      const a = appeals.find((x) => x.id === id && ["new", "open"].includes(x.status));
      if (a) Object.assign(a, { status, decided_at: decidedAt, decided_by: by, staff_reply: reply });
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (flat.startsWith("SELECT CAST(steam_id AS CHAR) AS steam_id, status FROM ban_appeals WHERE id")) {
      return [appeals.filter((a) => a.id === args[0])];
    }
    if (flat.startsWith("SELECT CAST(steam_id AS CHAR) AS steam_id, status, created_at FROM ban_appeals WHERE id")) {
      return [appeals.filter((a) => a.id === args[0])];
    }
    if (flat.startsWith("SELECT id FROM ban_appeals LIMIT 1")) return [[]];
    throw new Error("unexpected query: " + flat);
  }
};

function inject(rel, exportsObj) {
  const file = require.resolve(path.join("..", "server", "lib", rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
}
inject("db", { getPool: () => fakePool, isConfigured: () => true });
inject("writeDb", { getPool: () => fakePool, isConfigured: () => true });
inject("steamApi", {
  getPlayerSummary: async (id) => ({ steamId: id, personaName: "Appeal Tester" }),
  getPlayerSummaries: async (ids) => new Map(ids.map((id) => [id, { steamId: id, personaName: "Appeal Tester" }]))
});
const realOpenId = require("../server/lib/steamOpenId");
inject("steamOpenId", {
  generateState: realOpenId.generateState,
  buildAuthUrl: realOpenId.buildAuthUrl,
  verifyAssertion: async (query, expected) => (query.state && query.state === expected ? BANNED : null)
});
inject("whitelistDb", {
  getAccessStatus: async () => accessAnswer,
  isWhitelisted: async () => accessAnswer === "allowed",
  STATUS_ALLOWED: "allowed",
  STATUS_BANNED: "banned",
  STATUS_NO_ACCESS: "no_access"
});

const appealsDb = require("../server/lib/banAppealsDb");
const appealRouter = require("../server/routes/appeal");
const authRouter = require("../server/routes/auth");

const GOOD_ANSWER = "I was not cheating. My friend used my PC that evening and I have removed his account from it since.";

test.beforeEach(reset);

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

test("a banned player with no appeals can appeal; a clean one can't", async () => {
  const state = await appealsDb.getAppealState(BANNED);
  assert.equal(state.ready, true);
  assert.equal(state.bans.length, 1);
  assert.equal(state.bans[0].reason, "Cheating (wallhack)");
  assert.equal(state.canAppeal, true);

  const clean = await appealsDb.getAppealState(CLEAN);
  assert.equal(clean.canAppeal, false);
  assert.deepEqual(await appealsDb.submitAppeal(CLEAN, { answer: GOOD_ANSWER }), { ok: false, error: "not_banned" });
});

test("lifted and run-out bans don't count", async () => {
  bans.push({ ban_id: 8, steam_id: CLEAN, reason: "old", scope: "all", created_at: now() - 90 * DAY, expires_at: now() - DAY, lifted_at: 0 });
  bans.push({ ban_id: 9, steam_id: CLEAN, reason: "lifted", scope: "all", created_at: now() - 90 * DAY, expires_at: 0, lifted_at: now() - DAY });
  assert.equal((await appealsDb.getAppealState(CLEAN)).bans.length, 0);
});

test("an answer that is too thin is refused and nothing is saved", async () => {
  assert.deepEqual(await appealsDb.submitAppeal(BANNED, { answer: "unban me pls" }), { ok: false, error: "answer_short" });
  assert.deepEqual(await appealsDb.submitAppeal(BANNED, { answer: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), { ok: false, error: "answer_short" });
  assert.equal(appeals.length, 0);
});

test("one appeal waits at a time, and it keeps the ban it was about", async () => {
  const first = await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER, discordName: "  tester\n.name ", extra: "https://example.com/clip" });
  assert.equal(first.ok, true);
  assert.equal(appeals[0].ban_id, "7");
  assert.equal(appeals[0].ban_reason, "Cheating (wallhack)");
  assert.equal(appeals[0].discord_name, "tester .name");
  assert.deepEqual(await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER }), { ok: false, error: "waiting" });
  const state = await appealsDb.getAppealState(BANNED);
  assert.equal(state.waiting, true);
  assert.equal(state.canAppeal, false);
});

test("hidden and control characters are taken out of what is saved", async () => {
  await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER + "\u202e\u0007 end\n\n\n\nmore" });
  assert.ok(!appeals[0].answer.includes("\u202e") && !appeals[0].answer.includes("\u0007"));
  assert.ok(appeals[0].answer.endsWith(" end\n\nmore"));
});

test("after a denial the player waits 30 days; after an unacted acceptance, 7", async () => {
  appeals.push({ id: 50, steam_id: BANNED, status: "denied", created_at: now() - 12 * DAY, decided_at: now() - 10 * DAY, staff_reply: "No." });
  let state = await appealsDb.getAppealState(BANNED);
  assert.equal(state.canAppeal, false);
  assert.ok(state.nextAllowedAt > now());
  assert.deepEqual(await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER }), { ok: false, error: "too_soon" });

  appeals[0].decided_at = now() - 31 * DAY;
  state = await appealsDb.getAppealState(BANNED);
  assert.equal(state.canAppeal, true);

  appeals.length = 0;
  appeals.push({ id: 51, steam_id: BANNED, status: "accepted", created_at: now() - 3 * DAY, decided_at: now() - 2 * DAY, staff_reply: "OK" });
  assert.equal((await appealsDb.getAppealState(BANNED)).canAppeal, false);
  appeals[0].decided_at = now() - 8 * DAY;
  assert.equal((await appealsDb.getAppealState(BANNED)).canAppeal, true);
});

test("with no table yet the page says appeals are closed instead of failing", async () => {
  tableMissing = true;
  const warn = console.warn;
  console.warn = () => {};
  try {
    const state = await appealsDb.getAppealState(BANNED);
    assert.equal(state.ready, false);
    assert.equal(state.canAppeal, false);
    assert.deepEqual(await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER }), { ok: false, error: "closed" });
    await assert.rejects(appealsDb.listNewAppeals(5), (e) => e.code === "MIGRATION_NEEDED");
  } finally {
    console.warn = warn;
  }
});

test("a made-up Steam ID is refused", async () => {
  await assert.rejects(appealsDb.getAppealState("123"), (e) => e.status === 400);
  await assert.rejects(appealsDb.submitAppeal("76561198000000302 OR 1=1", { answer: GOOD_ANSWER }), (e) => e.status === 400);
});

// ---------------------------------------------------------------------------
// The bot's side
// ---------------------------------------------------------------------------

test("the bot lists new appeals, notes the ticket, and records staff's answer once", async () => {
  appeals.push({ id: 40, steam_id: BANNED, status: "denied", created_at: now() - 60 * DAY, decided_at: now() - 50 * DAY, staff_reply: "No." });
  nextId = 41;
  await appealsDb.submitAppeal(BANNED, { answer: GOOD_ANSWER, discordName: "tester" });

  const list = await appealsDb.listNewAppeals(10);
  assert.equal(list.length, 1);
  const a = list[0];
  assert.equal(a.id, 41);
  assert.equal(a.steamId, BANNED);
  assert.equal(a.steamName, "Appeal Tester");
  assert.equal(a.discordName, "tester");
  assert.equal(a.activeBans.length, 1);
  assert.deepEqual(a.earlierAppeals, { accepted: 0, denied: 1, other: 0 });

  assert.deepEqual(await appealsDb.markAppealTicket(41, "1234567890123"), { updated: true });
  assert.deepEqual(await appealsDb.markAppealTicket(41, "1234567890123"), { updated: false });
  assert.equal((await appealsDb.listNewAppeals(10)).length, 0, "no second ticket");
  await assert.rejects(appealsDb.markAppealTicket(41, "not a channel"), (e) => e.status === 400);

  const decided = await appealsDb.decideAppeal(41, { decision: "accepted", reply: "Fair enough, ban lifted.", staffName: "Mod Bob" });
  assert.deepEqual(decided, { updated: true, status: "accepted", steamId: BANNED });
  const again = await appealsDb.decideAppeal(41, { decision: "denied", reply: "changed my mind", staffName: "Mod Ann" });
  assert.deepEqual(again, { updated: false, status: "accepted", steamId: BANNED }, "the first answer stands");

  await assert.rejects(appealsDb.decideAppeal(41, { decision: "maybe", reply: "hmm hmm" }), (e) => e.status === 400);
  await assert.rejects(appealsDb.decideAppeal(41, { decision: "denied", reply: "" }), (e) => e.status === 400);

  const state = await appealsDb.getAppealState(BANNED);
  assert.equal(state.latest.status, "accepted");
  assert.equal(state.latest.staffReply, "Fair enough, ban lifted.");

  // 23 Dec 2026: the bot can read when the appeal was sent, for the newer ban check.
  const facts = await appealsDb.appealFacts(41);
  assert.equal(facts.steamId, BANNED);
  assert.equal(facts.status, "accepted");
  assert.ok(facts.createdAt > 0 && facts.createdAt <= now());
  await assert.rejects(appealsDb.appealFacts(999), (e) => e.status === 400);
  await assert.rejects(appealsDb.appealFacts("x"), (e) => e.status === 400);
});

// ---------------------------------------------------------------------------
// The page and the sign-in
// ---------------------------------------------------------------------------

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
  app.use(appealRouter);
  app.get("/api/me", (req, res) => res.json({ steamId: req.session.steamId || null, appeal: req.session.appealSteamId || null }));
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function cookieFrom(res, old) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : old;
}

async function signInBanned(base, redirect) {
  const start = await fetch(base + "/auth/steam" + (redirect ? "?redirect=" + encodeURIComponent(redirect) : ""), { redirect: "manual" });
  const cookie = cookieFrom(start);
  const state = new URL(new URL(start.headers.get("location")).searchParams.get("openid.return_to")).searchParams.get("state");
  const cb = await fetch(`${base}/auth/steam/callback?state=${state}&openid.mode=id_res`, { redirect: "manual", headers: { Cookie: cookie } });
  return { cb, cookie: cookieFrom(cb, cookie) };
}

function tokenIn(html) {
  const m = html.match(/name="token" value="([0-9a-f]+)"/);
  return m ? m[1] : null;
}

test("a banned sign-in only opens the appeal page, then the appeal is sent", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    // Not signed in: the page asks for Steam.
    const first = await (await fetch(base + "/appeal.html")).text();
    assert.match(first, /Sign In With Steam to Appeal/);
    assert.match(first, /redirect=%2Fappeal.html/);

    // Banned sign-in started from the appeal page comes back to it.
    const { cb, cookie } = await signInBanned(base, "/appeal.html");
    assert.equal(cb.headers.get("location"), "/appeal.html");
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.deepEqual(me, { steamId: null, appeal: BANNED }, "never signed in to the rest of the site");

    // The page shows the ban and the form.
    const page = await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text();
    assert.match(page, /Cheating \(wallhack\)/);
    assert.match(page, /Never \(permanent\)/);
    assert.match(page, /Appeal Tester/);
    assert.match(page, /Send appeal/);
    const token = tokenIn(page);
    assert.ok(token);

    const post = (fields) =>
      fetch(base + "/appeal.html", {
        method: "POST",
        redirect: "manual",
        headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString()
      });

    // Without the page's token nothing is sent (another site can't post it).
    let r = await post({ token: "0".repeat(48), answer: GOOD_ANSWER, truthful: "yes" });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /open for too long/);
    assert.equal(appeals.length, 0);

    // The truth box must be ticked, and what was typed is kept.
    r = await post({ token, answer: GOOD_ANSWER });
    assert.equal(r.status, 400);
    const kept = await r.text();
    assert.match(kept, /tick the box/);
    assert.ok(kept.includes("My friend used my PC that evening"));

    // Too thin.
    r = await post({ token, answer: "pls unban", truthful: "yes" });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /tell staff a bit more/);

    // Sent.
    r = await post({ token, answer: GOOD_ANSWER, extra: "", discordName: "tester", truthful: "yes" });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/appeal.html?sent=1");
    assert.equal(appeals.length, 1);

    const after = await (await fetch(base + "/appeal.html?sent=1", { headers: { Cookie: cookie } })).text();
    assert.match(after, /Your appeal has been sent to staff/);
    assert.match(after, /Waiting for staff/);
    assert.doesNotMatch(after, /Send appeal/);

    // The old token can't send a second one.
    r = await post({ token, answer: GOOD_ANSWER, truthful: "yes" });
    assert.equal(r.status, 400);
    assert.equal(appeals.length, 1);

    // Staff answer: the page shows it.
    await appealsDb.decideAppeal(appeals[0].id, { decision: "denied", reply: "The recording shows\nthe wallhack.", staffName: "Mod" });
    const decided = await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text();
    assert.match(decided, /Turned down/);
    assert.match(decided, /The recording shows/);
    assert.match(decided, /You can send a new appeal from/);

    // "Not you?" ends the appeal sign-in.
    const t2 = tokenIn(decided);
    const out = await fetch(base + "/appeal/sign-out", {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: "token=" + t2
    });
    assert.equal(out.status, 303);
    const gone = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.equal(gone.appeal, null);
  } finally {
    server.close();
  }
});

test("a banned sign-in from anywhere else still lands on the banned message", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    const { cb, cookie } = await signInBanned(base);
    assert.equal(cb.headers.get("location"), "/access-denied.html?reason=banned");
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.deepEqual(me, { steamId: null, appeal: BANNED });
  } finally {
    server.close();
  }
});

test("the page works without a database table and with a database outage", async () => {
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  const warn = console.warn;
  const err = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    const { cookie } = await signInBanned(base, "/appeal.html");
    tableMissing = true;
    assert.match(await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text(), /not open yet/);
    tableMissing = false;
    const realQuery = fakePool.query;
    fakePool.query = async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    };
    try {
      assert.match(await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text(), /couldn't load your ban/);
    } finally {
      fakePool.query = realQuery;
    }
  } finally {
    console.warn = warn;
    console.error = err;
    server.close();
  }
});

// 23 Dec 2026 review: an accepted appeal with a ban from AFTER it was sent
// must not tell the player their ban is about to be lifted. The line is in
// the visitor's language.
test("an accepted appeal says honestly when a newer ban is still on, in the visitor's language", async () => {
  appeals.push({ id: 50, steam_id: BANNED, status: "accepted", created_at: now() - 2 * DAY, decided_at: now() - DAY, staff_reply: "Fair enough." });
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    const { cookie } = await signInBanned(base, "/appeal.html");
    // Only the ban the appeal was about (from before it was sent): it is on its way off.
    let page = await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text();
    assert.match(page, /Staff will lift your ban soon/);
    assert.doesNotMatch(page, /you are still banned/);

    // A ban from after the appeal: staff did not lift that one.
    bans.push({ ban_id: 8, steam_id: BANNED, reason: "Cheating (aimbot)", scope: "all", created_at: now() - 3600, expires_at: 0, lifted_at: 0 });
    page = await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie } })).text();
    assert.match(page, /you have another ban from after you sent it, so you are still banned/);
    assert.doesNotMatch(page, /Staff will lift your ban soon/);

    // The same line in German for a visitor who picked German.
    page = await (await fetch(base + "/appeal.html", { headers: { Cookie: cookie + "; cs_lang=de" } })).text();
    assert.match(page, /lang="de"/);
    assert.match(page, /deshalb bist du noch gesperrt/);
  } finally {
    server.close();
  }
});
