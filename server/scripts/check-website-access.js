"use strict";

// Website sign-in check, run ON THE VPS (10 Nov 2026).
//
// Started by "CHECK WHY A PLAYER CANT SIGN IN TO THE WEBSITE.bat" in the
// website folder. You type a Steam ID, a Steam profile link or part of a
// player's name, and it shows, in plain words, whether the website will let
// that Steam account in and why. It only reads the database - it never
// changes anything.
//
// The website lets an account in when ANY of these is true (the same rule as
// server/lib/whitelistDb.js):
//   - it has signed in with the launcher (players.auth_token is filled in)
//   - it used an invite code (a row in invite_redemptions)
//   - it is an admin (a row in admin_whitelist)
// and it has NO active ban (10 Nov 2026: any ban, whatever its reason or
// scope, keeps the account out, admins included).

const path = require("path");
const readline = require("readline");

const ROOT = path.join(__dirname, "..", "..");
require("dotenv").config({ path: path.join(ROOT, ".env"), quiet: true });
const mysql = require("mysql2/promise");

// One reader for the whole run, so pasted lines are never lost between
// questions. Typed lines wait in a queue until a question asks for them.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
const waitingLines = [];
const waitingAsks = [];
let inputEnded = false;
rl.on("line", (line) => {
  if (waitingAsks.length) waitingAsks.shift()(line);
  else waitingLines.push(line);
});
rl.on("close", () => {
  inputEnded = true;
  while (waitingAsks.length) waitingAsks.shift()("");
});

function ask(question) {
  process.stdout.write(question);
  return new Promise((resolve) => {
    const done = (answer) => resolve(String(answer || "").trim());
    if (waitingLines.length) done(waitingLines.shift());
    else if (inputEnded) done("");
    else waitingAsks.push(done);
  });
}

function when(epochSeconds) {
  const n = Number(epochSeconds) || 0;
  if (!n) return "never";
  return new Date(n * 1000).toLocaleString("en-GB", { timeZone: "Europe/London" });
}

// A custom profile link (steamcommunity.com/id/name) has to be turned into the
// 17 digit Steam ID with Steam's own lookup, which needs the website's Steam
// API key from .env.
async function resolveCustomLink(name) {
  const key = process.env.STEAM_API_KEY;
  if (!key) return null;
  try {
    const url =
      "https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=" +
      encodeURIComponent(key) +
      "&vanityurl=" +
      encodeURIComponent(name);
    const res = await fetch(url);
    const body = await res.json();
    if (body && body.response && body.response.success === 1) return String(body.response.steamid);
  } catch (e) {
    // Fall through to "could not find it".
  }
  return null;
}

async function steamIdsFor(pool, typed) {
  const digits = typed.match(/(\d{17})/);
  if (digits) return { ids: [digits[1]], how: "Steam ID" };

  const custom = typed.match(/steamcommunity\.com\/id\/([^/?#\s]+)/i);
  if (custom) {
    const id = await resolveCustomLink(custom[1]);
    return { ids: id ? [id] : [], how: "custom profile link" };
  }

  // Anything else is treated as part of a name.
  const like = "%" + typed.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const [rows] = await pool.query(
    "SELECT CAST(steam_id AS CHAR) AS steam_id FROM website_players " +
      "WHERE persona_name LIKE ? OR display_name LIKE ? ORDER BY last_seen_at DESC LIMIT 10",
    [like, like]
  );
  return { ids: rows.map((r) => r.steam_id), how: "name" };
}

async function one(pool, sql, args) {
  try {
    const [rows] = await pool.query(sql, args);
    return { ok: true, row: rows[0] || null };
  } catch (e) {
    return { ok: false, error: e.message, row: null };
  }
}

// Says why a player can or can't get in.
async function report(pool, steamId) {
  const player = await one(
    pool,
    "SELECT COALESCE(NULLIF(display_name, ''), persona_name) AS name, created_at, last_login_at, last_seen_at, " +
      "has_launcher FROM website_players WHERE steam_id = ?",
    [steamId]
  );
  const invite = await one(pool, "SELECT code, redeemed_at FROM invite_redemptions WHERE steam_id = ? LIMIT 1", [steamId]);
  const admin = await one(pool, "SELECT 1 AS ok FROM admin_whitelist WHERE steam_id = ? LIMIT 1", [steamId]);
  const now = Math.floor(Date.now() / 1000);
  const ban = await one(
    pool,
    "SELECT reason, scope, expires_at FROM player_bans WHERE steam_id = ? AND lifted_at = 0 " +
      "AND (expires_at = 0 OR expires_at > ?) ORDER BY created_at DESC LIMIT 1",
    [steamId, now]
  );

  const p = player.row;
  const hasLauncher = Boolean(p && Number(p.has_launcher));
  const hasInvite = Boolean(invite.row);
  const isAdmin = Boolean(admin.row);
  const isBanned = Boolean(ban.ok && ban.row);

  console.log("");
  console.log("  Steam ID:      " + steamId + "   (steamcommunity.com/profiles/" + steamId + ")");
  if (!player.ok) {
    console.log("  Could not read the players table: " + player.error);
  } else if (!p) {
    console.log("  Player:        NOT FOUND - this Steam account has never signed in with the launcher.");
  } else {
    console.log("  Player:        " + (p.name || "(no name)"));
    console.log("  Joined:        " + when(p.created_at));
    console.log("  Last launcher sign-in: " + when(p.last_login_at) + "     Last seen: " + when(p.last_seen_at));
  }
  console.log("  Signed in with the launcher: " + (hasLauncher ? "YES" : "no"));
  console.log("  Used an invite code:         " + (invite.ok ? (hasInvite ? "YES (" + invite.row.code + ", " + when(invite.row.redeemed_at) + ")" : "no") : "could not check: " + invite.error));
  console.log("  Admin:                       " + (admin.ok ? (isAdmin ? "YES" : "no") : "could not check: " + admin.error));
  if (!ban.ok) {
    console.log("  Banned:                      could not check: " + ban.error);
  } else if (isBanned) {
    console.log("  Banned:                      YES (" + (ban.row.reason || "no reason given") + ", " + (Number(ban.row.expires_at) ? "until " + when(ban.row.expires_at) : "permanent") + ")");
  } else {
    console.log("  Banned:                      no");
  }
  console.log("");
  if (isBanned) {
    console.log("  RESULT: the website will NOT let this account in, because it is banned.");
    console.log("  They see \"This Steam Account Is Banned\" when they try to sign in. If they were");
    console.log("  already signed in, they are signed out within about a minute. Lift the ban in the");
    console.log("  admin launcher if it was a mistake; the website follows within a minute.");
  } else if (hasLauncher || hasInvite || isAdmin) {
    console.log("  RESULT: the website WILL let this account in.");
    console.log("  If they still see \"This Steam account doesn't have access yet\", check that the");
    console.log("  new server\\lib\\whitelistDb.js is on the VPS and cs-db-api was restarted, then");
    console.log("  have them wait a minute and try again.");
  } else if (p) {
    console.log("  RESULT: the website will NOT let this account in. It has a player record but has");
    console.log("  never actually signed in with the launcher (the record was made by a gift, an");
    console.log("  admin grant or similar). They need to sign in with the launcher once.");
  } else {
    console.log("  RESULT: the website will NOT let this account in. If the player says they play,");
    console.log("  they are signed in to Steam on the website with a different account from the");
    console.log("  one they use in the launcher. Ask them to press \"Try Another Steam Account\".");
  }
  console.log("  ------------------------------------------------------------------------------");
}

// Reads the options and checks each player.
async function main() {
  if (!process.env.WHITELIST_DB_HOST || !process.env.WHITELIST_DB_USER || !process.env.WHITELIST_DB_NAME) {
    console.log("");
    console.log("  [X] The database settings are missing from .env in this folder.");
    console.log("      Run this from the website folder on the VPS (the one with .env in it).");
    process.exitCode = 1;
    return;
  }

  const pool = mysql.createPool({
    host: process.env.WHITELIST_DB_HOST,
    port: Number(process.env.WHITELIST_DB_PORT) || 3306,
    user: process.env.WHITELIST_DB_USER,
    password: process.env.WHITELIST_DB_PASSWORD || "",
    database: process.env.WHITELIST_DB_NAME,
    connectionLimit: 2,
    connectTimeout: 4000
  });

  try {
    for (;;) {
      console.log("");
      const typed = await ask("  Paste their Steam ID, Steam profile link or part of their name (Enter to finish): ");
      if (!typed) break;
      const { ids, how } = await steamIdsFor(pool, typed);
      if (!ids.length) {
        if (how === "custom profile link") {
          console.log("  Could not turn that link into a Steam ID. Ask the player for their 17 digit Steam ID");
          console.log("  (it is shown at steamid.io when you paste their profile link there).");
        } else {
          console.log("  No player found for that " + how + ". It searches the names players had in the launcher.");
        }
        continue;
      }
      if (ids.length > 1) console.log("  " + ids.length + " players match that name:");
      for (const id of ids) await report(pool, id);
    }
  } catch (e) {
    console.log("");
    console.log("  [X] Could not reach the database: " + e.message);
    process.exitCode = 1;
  } finally {
    rl.close();
    await pool.end().catch(() => {});
  }
}

main();
