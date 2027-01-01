"use strict";

// Verify on the website (22 Dec 2026): server/routes/verify.js,
// server/lib/verifyBot.js and the not-yet-member sign-in in
// server/routes/auth.js. The Discord bot is replaced by a stand-in that keeps
// one application in memory, and Steam's sign-in by one that says who signed in.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");
const session = require("express-session");

process.env.NODE_ENV = "test";
process.env.SITE_URL = "http://placeholder.test";
delete process.env.DB_MODE;

const NEWCOMER = "76561198000000401";
let access;
let botState;
let botCalls;
let botDown;

function reset() {
  access = "no_access";
  botState = { ok: true, status: "not_applied" };
  botCalls = [];
  botDown = false;
  process.env.VERIFY_BOT_URL = "http://bot.invalid";
  process.env.VERIFY_BOT_TOKEN = "test-token";
}
reset();

function inject(rel, exportsObj) {
  const file = require.resolve(path.join("..", "server", "lib", rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj };
}
inject("steamApi", {
  getPlayerSummary: async (id) => ({ steamId: id, personaName: "New Player" }),
  getPlayerSummaries: async (ids) => new Map(ids.map((id) => [id, { steamId: id, personaName: "New Player" }]))
});
const realOpenId = require("../server/lib/steamOpenId");
inject("steamOpenId", {
  generateState: realOpenId.generateState,
  buildAuthUrl: realOpenId.buildAuthUrl,
  verifyAssertion: async (query, expected) => (query.state && query.state === expected ? NEWCOMER : null)
});
inject("whitelistDb", {
  getAccessStatus: async () => access,
  isWhitelisted: async () => access === "allowed",
  STATUS_ALLOWED: "allowed",
  STATUS_BANNED: "banned",
  STATUS_NO_ACCESS: "no_access"
});
const realBot = require("../server/lib/verifyBot");
inject("verifyBot", {
  isConfigured: realBot.isConfigured,
  getState: async (steamId) => {
    botCalls.push(["state", steamId]);
    if (botDown) throw Object.assign(new Error("bot_502"), { code: "bot_502" });
    return botState;
  },
  apply: async (steamId, steamName, answers, ip) => {
    botCalls.push(["apply", steamId, steamName, answers, ip]);
    botState = { ok: true, status: "checking" };
    return botState;
  },
  answer: async (steamId, text) => {
    botCalls.push(["answer", steamId, text]);
    if (!botState.question) throw Object.assign(new Error("no_question"), { code: "no_question" });
    botState = { ...botState, answered: true };
    return botState;
  }
});

const verifyRouter = require("../server/routes/verify");
const authRouter = require("../server/routes/auth");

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
  app.use(verifyRouter);
  app.get("/api/me", (req, res) => res.json({ steamId: req.session.steamId || null, verify: req.session.verifySteamId || null }));
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function cookieFrom(res, old) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : old;
}

async function signIn(base, redirect) {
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

async function withApp(fn) {
  reset();
  const server = await startApp();
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SITE_URL = base;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const page = (base, cookie) => fetch(base + "/verify.html", { headers: cookie ? { Cookie: cookie } : {} }).then((r) => r.text());

function post(base, cookie, where, fields) {
  return fetch(base + where, {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString()
  });
}

test("someone not in yet signs in, sends the form, and the bot gets the proven Steam account", async () => {
  await withApp(async (base) => {
    assert.match(await page(base), /Sign In With Steam/);
    const { cb, cookie } = await signIn(base, "/verify.html");
    assert.equal(cb.headers.get("location"), "/verify.html");
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.deepEqual(me, { steamId: null, verify: NEWCOMER }, "never signed in to the rest of the site");

    const form = await page(base, cookie);
    assert.match(form, /How did you find us\?/);
    const token = tokenIn(form);
    const missing = await post(base, cookie, "/verify.html", { token, found: "", hopes: "" });
    assert.equal(missing.status, 400);
    assert.equal(botCalls.filter((c) => c[0] === "apply").length, 0);

    const sent = await post(base, cookie, "/verify.html", { token, found: "A video", hopes: "Good matches", faceit: "", fastcup: "" });
    assert.equal(sent.status, 303);
    const call = botCalls.find((c) => c[0] === "apply");
    assert.equal(call[1], NEWCOMER, "the Steam account comes from the sign-in, never the form");
    assert.equal(call[2], "New Player");
    assert.equal(call[3].found, "A video");
    assert.ok(call[4], "the address goes to the bot for its daily limit");

    const checking = await fetch(base + "/verify.html", { headers: { Cookie: cookie } });
    assert.equal(checking.headers.get("refresh"), "8");
    assert.match(await checking.text(), /Checking your Steam account/);

    // An old token (the form sent again) is refused.
    const twice = await post(base, cookie, "/verify.html", { token, found: "A video", hopes: "Good matches" });
    assert.equal(twice.status, 400);
  });
});

test("a pass shows the code, Copy and the launcher link; a bad code shape is never shown", async () => {
  await withApp(async (base) => {
    const { cookie } = await signIn(base, "/verify.html");
    botState = { ok: true, status: "approved", via: "website", code: "ABCD-EFGH-JKLM" };
    const html = await page(base, cookie);
    assert.match(html, /<code id="invite-code">ABCD-EFGH-JKLM<\/code>/);
    assert.match(html, /href="csgoproject:\/\/invite\/ABCD-EFGH-JKLM"/);
    assert.match(html, /data-copy-target="invite-code"/);
    botState = { ok: true, status: "approved", via: "website", code: "<script>x</script>" };
    const bad = await page(base, cookie);
    assert.doesNotMatch(bad, /csgoproject:\/\//);
    assert.doesNotMatch(bad, /<script>x<\/script>/);
    assert.match(bad, /on its way/);
  });
});

test("a review shows staff's question, and the answer goes to the bot", async () => {
  await withApp(async (base) => {
    const { cookie } = await signIn(base, "/verify.html");
    botState = { ok: true, status: "review", question: { text: "Which FACEIT name is yours?", at: 1 }, answered: false };
    const html = await page(base, cookie);
    assert.match(html, /Which FACEIT name is yours\?/);
    const sent = await post(base, cookie, "/verify/answer", { token: tokenIn(html), answer: "tester1" });
    assert.equal(sent.status, 303);
    assert.deepEqual(botCalls.find((c) => c[0] === "answer"), ["answer", NEWCOMER, "tester1"]);
    assert.match(await page(base, cookie), /your answer has been sent/);
  });
});

test("a denial shows why and when, and a member or a closed check is told plainly", async () => {
  await withApp(async (base) => {
    const { cookie } = await signIn(base, "/verify.html");
    botState = { ok: true, status: "denied", reasons: ["Under 50 hours."], retryAt: Math.floor(Date.now() / 1000) + 3600 };
    const html = await page(base, cookie);
    assert.match(html, /Under 50 hours\./);
    assert.doesNotMatch(html, /Check my account/);
    botDown = true;
    assert.match(await page(base, cookie), /couldn't reach the join check/);
    delete process.env.VERIFY_BOT_URL;
    assert.match(await page(base, cookie), /isn't open yet/);
  });
  await withApp(async (base) => {
    access = "allowed";
    const { cb, cookie } = await signIn(base, "/verify.html");
    assert.equal(cb.headers.get("location"), "/verify.html");
    assert.match(await page(base, cookie), /You already have access/);
  });
});

test("a banned account never reaches the verify page", async () => {
  await withApp(async (base) => {
    access = "banned";
    const { cb, cookie } = await signIn(base, "/verify.html");
    assert.match(cb.headers.get("location"), /access-denied\.html\?reason=banned/);
    const me = await (await fetch(base + "/api/me", { headers: { Cookie: cookie } })).json();
    assert.equal(me.verify, null);
  });
});


test("the website only talks to the bot over https in production", () => {
  const before = { url: process.env.VERIFY_BOT_URL, env: process.env.NODE_ENV };
  try {
    process.env.VERIFY_BOT_TOKEN = "t";
    process.env.NODE_ENV = "production";
    process.env.VERIFY_BOT_URL = "http://bot.example.com:3100";
    assert.equal(realBot.isConfigured(), false);
    process.env.VERIFY_BOT_URL = "https://bot.example.com";
    assert.equal(realBot.isConfigured(), true);
    process.env.VERIFY_BOT_URL = "javascript:alert(1)";
    assert.equal(realBot.isConfigured(), false);
  } finally {
    process.env.VERIFY_BOT_URL = before.url;
    process.env.NODE_ENV = before.env;
  }
});

test("the 7 days: the end shows with the code, and a code that ran out opens the form again", async () => {
  await withApp(async (base) => {
    const { cookie } = await signIn(base, "/verify.html");
    botState = { ok: true, status: "approved", via: "website", code: "ABCD-EFGH-JKLM", codeUntil: 1800000000 };
    assert.match(await page(base, cookie), /works for 7 days, until 15 January/);
    botState = { ok: true, status: "approved", via: "website", codeCheck: true };
    const unsure = await page(base, cookie);
    assert.match(unsure, /look here again in a few minutes/);
    assert.doesNotMatch(unsure, /invite-code|on its way/);
    botState = { ok: true, status: "not_applied", codeRanOut: true, nextTryAt: 0 };
    const again = await page(base, cookie);
    assert.match(again, /Your invite code ran out/);
    assert.match(again, /name="hopes"/);
  });
});
