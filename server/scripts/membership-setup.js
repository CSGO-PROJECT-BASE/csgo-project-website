"use strict";

// One-off setup for memberships, run ON THE VPS (5 Oct 2026).
//
// Started by "SET UP MEMBERSHIPS ON THIS VPS.bat" in the website folder. It
// does every database and settings job that memberships need, so nobody has
// to run SQL files by hand:
//
//   1. Adds the columns that record WHICH membership a payment was for
//      (the same changes as sql/migrations/supporter_roles.sql).
//   2. Makes the two tables behind the daily reward limit.
//   3. Lets the website's database accounts read and write what they need,
//      including the Wingman and league tables for the leaderboard
//      (the same as sql/migrations/leaderboard_modes_grants.sql).
//   4. Makes the two passwords ("tokens") the Discord bot and the game
//      servers use to ask this VPS about memberships, if they are not
//      already in .env.
//
// It is safe to run more than once: every step first checks whether it has
// already been done and skips it if so. It never deletes or changes a
// payment, apart from one thing the first time only - payments already in the
// table are marked as "already thanked", so the Discord bot does not post a
// thank-you for every old one.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");

const ROOT = path.join(__dirname, "..", "..");
const ENV_PATH = path.join(ROOT, ".env");
const READY_PATH = path.join(ROOT, "membership-tokens.env");
require("dotenv").config({ path: ENV_PATH });
const mysql = require("mysql2/promise");

const DB_NAME = process.env.WRITE_DB_NAME || process.env.WHITELIST_DB_NAME || "csgo_project";
const DB_HOST = process.env.WRITE_DB_HOST || process.env.WHITELIST_DB_HOST || "127.0.0.1";
const DB_PORT = Number(process.env.WRITE_DB_PORT || process.env.WHITELIST_DB_PORT) || 3306;

const done = [];
const skipped = [];
const problems = [];

// One reader for the whole run. Typed (or pasted) answers arrive a line at
// a time and are handed out in order.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
let hideTyping = false;
const writeOut = rl._writeToOutput.bind(rl);
rl._writeToOutput = (text) => {
  // While the password is being typed, show nothing.
  if (!hideTyping) writeOut(text);
};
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

function ask(question, { hidden = false } = {}) {
  process.stdout.write(question);
  hideTyping = hidden;
  return new Promise((resolve) => {
    const finish = (answer) => {
      hideTyping = false;
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    };
    if (waitingLines.length) finish(waitingLines.shift());
    else if (inputEnded) finish("");
    else waitingAsks.push(finish);
  });
}

async function columnExists(db, table, column) {
  const [rows] = await db.query(
    "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [DB_NAME, table, column]
  );
  return rows.length > 0;
}

async function tableExists(db, table) {
  const [rows] = await db.query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?", [DB_NAME, table]);
  return rows.length > 0;
}

async function indexExists(db, table, index) {
  const [rows] = await db.query(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1",
    [DB_NAME, table, index]
  );
  return rows.length > 0;
}

async function addColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) {
    skipped.push(`${table}.${column} is already there`);
    return false;
  }
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  done.push(`added ${table}.${column}`);
  return true;
}

async function addIndex(db, table, index, columns) {
  if (await indexExists(db, table, index)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD KEY \`${index}\` (${columns})`);
  done.push(`added the lookup ${index}`);
}

// 1. Which membership each payment was for.
async function roleColumns(db) {
  for (const table of ["donators", "donation_subscriptions"]) {
    if (!(await tableExists(db, table))) {
      problems.push(
        `The table "${table}" does not exist. Run sql\\migrations\\donations.sql and sql\\migrations\\donation_subscriptions.sql first, then run this again.`
      );
      return;
    }
  }
  const hadRole = await columnExists(db, "donators", "role");
  await addColumn(db, "donators", "role", "VARCHAR(20) DEFAULT NULL COMMENT 'donator | supporter, NULL for plain donations' AFTER currency");
  await addColumn(db, "donators", "plan", "VARCHAR(10) DEFAULT NULL COMMENT 'lifetime | upgrade | monthly' AFTER role");
  await addColumn(db, "donators", "subscription_id", "VARCHAR(64) DEFAULT NULL COMMENT 'Subscription id, monthly charges only' AFTER plan");
  await addIndex(db, "donators", "ix_donators_role", "steam_id, status, role");
  await addIndex(db, "donators", "ix_donators_subscription", "subscription_id, id");
  await addColumn(db, "donation_subscriptions", "role", "VARCHAR(20) DEFAULT NULL COMMENT 'donator | supporter' AFTER currency");

  // First time only: nothing already in the table gets a new thank-you.
  if (!hadRole) {
    const [result] = await db.query("UPDATE donators SET discord_notified_at = UNIX_TIMESTAMP() WHERE discord_notified_at IS NULL");
    done.push(`marked ${result.affectedRows} older payment(s) as already thanked, so the bot does not post about them`);
  }
}

// 2. The daily reward limit.
async function dropTables(db) {
  for (const [table, sql] of [
    [
      "drop_daily_usage",
      `CREATE TABLE IF NOT EXISTS drop_daily_usage (
         steam_id    BIGINT UNSIGNED NOT NULL,
         uk_date     CHAR(10)        NOT NULL COMMENT 'YYYY-MM-DD in UK time',
         drops_used  INT             NOT NULL DEFAULT 0,
         updated_at  BIGINT          NOT NULL,
         PRIMARY KEY (steam_id, uk_date)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    ],
    [
      "drop_claims",
      `CREATE TABLE IF NOT EXISTS drop_claims (
         id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
         claim_key   VARCHAR(96)     NOT NULL COMMENT 'Match id + server + end time, from the game plugin',
         steam_id    BIGINT UNSIGNED NOT NULL,
         uk_date     CHAR(10)        NOT NULL,
         role        VARCHAR(20)     NOT NULL DEFAULT 'player',
         result      VARCHAR(8)      NOT NULL COMMENT 'win | loss',
         requested   INT             NOT NULL COMMENT 'Counted drops the match rolled',
         allowed     INT             NOT NULL COMMENT 'Counted drops actually given after the daily limit',
         skins       INT             NOT NULL DEFAULT 0 COMMENT 'Skins given (never limited)',
         server      VARCHAR(64)     NOT NULL DEFAULT '',
         created_at  BIGINT          NOT NULL,
         PRIMARY KEY (id),
         UNIQUE KEY uq_drop_claims (claim_key, steam_id),
         KEY ix_drop_claims_player (steam_id, uk_date)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    ]
  ]) {
    if (await tableExists(db, table)) {
      skipped.push(`the table ${table} is already there`);
    } else {
      await db.query(sql);
      done.push(`made the table ${table}`);
    }
  }
}

// 3. What the website's database accounts are allowed to touch. Only given
// to accounts that actually exist here, and only on tables that exist.
// A sign-in that is not allowed to hand out permissions is not a failure:
// the check after it (stillMissing) says whether anything is really missing.
const WANTED = [
  ["cs_website_write", "SELECT, INSERT, UPDATE", ["donators", "donation_subscriptions", "drop_daily_usage", "drop_claims"]],
  ["cs_website_ro", "SELECT", ["player_elo_wingman", "teams", "team_seasons", "team_season_points"]]
];

// Gives the website's login the rights it needs.
async function grants(db) {
  let users;
  try {
    [users] = await db.query("SELECT User AS user, Host AS host FROM mysql.user WHERE User IN ('cs_website_ro', 'cs_website_write')");
  } catch (e) {
    if (isDenied(e)) return false;
    throw e;
  }
  let given = 0;
  for (const [user, rights, tables] of WANTED) {
    for (const account of users.filter((u) => u.user === user)) {
      for (const table of tables) {
        if (!(await tableExists(db, table))) continue;
        try {
          await db.query(`GRANT ${rights} ON \`${DB_NAME}\`.\`${table}\` TO ?@?`, [account.user, account.host]);
        } catch (e) {
          if (isDenied(e)) return false;
          throw e;
        }
        given++;
      }
    }
  }
  await db.query("FLUSH PRIVILEGES").catch(() => {});
  if (given) done.push(`gave the website's database accounts their permissions (${given} in all)`);
  return true;
}

// Signs in as the website's own two accounts and tries what each one has to
// be able to do. Nothing is written: the updates match no rows and the
// insert is undone. Returns the permissions that are really missing, as
// [{ user, rights, table }].
async function stillMissing() {
  const missing = [];
  const logins = {
    cs_website_write: [process.env.WRITE_DB_USER, process.env.WRITE_DB_PASSWORD],
    cs_website_ro: [process.env.WHITELIST_DB_USER, process.env.WHITELIST_DB_PASSWORD]
  };
  for (const [account, rights, tables] of WANTED) {
    const [user, password] = logins[account];
    if (!user) continue;
    let db;
    try {
      db = await connect(user, password);
    } catch (e) {
      skipped.push(`could not sign in as ${user} to double-check its permissions (${e.code || e.message})`);
      continue;
    }
    for (const table of tables) {
      try {
        if (!(await tableExists(db, table))) {
          // An account with no rights on a table cannot see that it exists.
          if (account === "cs_website_write") missing.push({ user, rights, table });
          continue;
        }
        await db.query(`SELECT 1 FROM \`${table}\` LIMIT 0`);
        if (rights !== "SELECT") {
          const [columns] = await db.query(`SHOW COLUMNS FROM \`${table}\``);
          const column = columns[columns.length - 1].Field;
          await db.query(`UPDATE \`${table}\` SET \`${column}\` = \`${column}\` WHERE 1 = 0`);
          if (table === "drop_daily_usage") {
            await db.query("START TRANSACTION");
            await db.query("INSERT INTO drop_daily_usage (steam_id, uk_date, drops_used, updated_at) VALUES (0, '0000-00-00', 0, 0)");
            await db.query("ROLLBACK");
          }
        }
      } catch (e) {
        await db.query("ROLLBACK").catch(() => {});
        if (isDenied(e)) missing.push({ user, rights, table });
        else skipped.push(`could not double-check ${user} on ${table} (${e.code || e.message})`);
      }
    }
    await db.end().catch(() => {});
  }
  return missing;
}

// 4. The two passwords the bot and the game servers use.
function tokens() {
  let text = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8") : null;
  if (text === null) {
    problems.push(`There is no .env file at ${ENV_PATH}, so the bot and game server passwords could not be saved.`);
    return {};
  }
  const out = {};
  for (const key of ["BOT_API_TOKEN", "GAME_API_TOKEN"]) {
    const match = new RegExp(`^${key}=(.*)$`, "m").exec(text);
    const current = match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
    if (current.length >= 32) {
      out[key] = current;
      skipped.push(`${key} is already in .env`);
      continue;
    }
    // Passwords made ahead of time (membership-tokens.env beside .env) are
    // used when there are any, so files already filled in with them match.
    const ready = fs.existsSync(READY_PATH) ? new RegExp(`^${key}=([0-9a-f]{64})\\s*$`, "m").exec(fs.readFileSync(READY_PATH, "utf8")) : null;
    const value = ready ? ready[1] : crypto.randomBytes(32).toString("hex");
    if (match) text = text.replace(new RegExp(`^${key}=.*$`, "m"), `${key}=${value}`);
    else text = text.replace(/\s*$/, "") + `\r\n${key}=${value}\r\n`;
    out[key] = value;
    done.push(`made ${key} and saved it in .env`);
  }
  fs.writeFileSync(ENV_PATH, text);
  return out;
}

// The database saying "this sign-in is not allowed to do that" (or the
// sign-in itself being wrong), as opposed to anything else going wrong.
const DENIED = new Set([1044, 1045, 1142, 1143, 1227, 1370, 1698]);
function isDenied(e) {
  return Boolean(e) && DENIED.has(e.errno);
}

function connect(user, password) {
  return mysql.createConnection({ host: DB_HOST, port: DB_PORT, user, password, database: DB_NAME, connectTimeout: 8000 });
}

// The columns and tables, with one sign-in. "ok", "denied" (this sign-in may
// not change tables - try another) or "problem" (see problems).
async function structure(db) {
  try {
    await roleColumns(db);
    if (problems.length) return "problem";
    await dropTables(db);
    return "ok";
  } catch (e) {
    if (isDenied(e)) return "denied";
    problems.push(`The database refused a step: ${e.message}`);
    return "problem";
  }
}

(async () => {
  console.log("");
  console.log(" CS:GO Project - membership setup");
  console.log(" ===================================");
  console.log(` Database: ${DB_NAME} on ${DB_HOST}:${DB_PORT}`);
  console.log("");

  // First with the sign-in already saved in this folder's .env, so that
  // nobody has to know a database password if that one is enough.
  let db = null;
  let state = "denied";
  if (process.env.WRITE_DB_USER) {
    try {
      db = await connect(process.env.WRITE_DB_USER, process.env.WRITE_DB_PASSWORD);
      state = await structure(db);
    } catch (e) {
      if (!isDenied(e)) {
        console.log(` Could not reach the database: ${e.message}`);
        console.log(" Nothing was changed. Is the database running on this machine?");
        process.exit(2);
      }
    }
    if (state === "denied") {
      if (db) await db.end().catch(() => {});
      db = null;
      console.log(" The website's own database sign-in is not allowed to change tables,");
      console.log(" so a stronger one is needed for this one run. It is not saved anywhere.");
      console.log("");
      console.log(" If you do not know the database's root password, use the HOST's:");
      console.log(" open csgo_project_db.cfg in the host's folder with Notepad and");
      console.log(" copy the user= and password= values from it.");
      console.log("");
    }
  }
  for (let tries = 0; state === "denied" && tries < 3 && !(inputEnded && waitingLines.length === 0); tries++) {
    const user = (await ask(" Database user [csgo_project]: ")).trim() || "csgo_project";
    const password = await ask(" Database password (typing is hidden): ", { hidden: true });
    try {
      db = await connect(user, password);
    } catch (e) {
      console.log(` That sign-in did not work: ${e.message}`);
      console.log("");
      continue;
    }
    state = await structure(db);
    if (state === "denied") {
      await db.end().catch(() => {});
      db = null;
      console.log(` ${user} signed in but is not allowed to change tables either. Try another.`);
      console.log("");
    }
  }
  rl.close();
  if (state === "denied") {
    console.log("");
    console.log(" No sign-in that is allowed to change tables was given, so the database");
    console.log(" was left as it is. Whoever set the database up has the root password;");
    console.log(" with it, run this again and type root as the user.");
    process.exit(2);
  }

  let missing = [];
  if (state === "ok") {
    try {
      await grants(db);
      missing = await stillMissing();
    } catch (e) {
      problems.push(`The database refused a step: ${e.message}`);
    }
  }
  if (db) await db.end().catch(() => {});
  const made = problems.length ? {} : tokens();

  console.log("");
  if (done.length) {
    console.log(" Done:");
    for (const line of done) console.log(`   - ${line}`);
  }
  if (skipped.length) {
    console.log(" Already in place, left alone:");
    for (const line of new Set(skipped)) console.log(`   - ${line}`);
  }
  if (problems.length) {
    console.log("");
    console.log(" PROBLEMS - send a screenshot of this window:");
    for (const line of problems) console.log(`   ! ${line}`);
    process.exit(1);
  }

  if (missing.length) {
    console.log("");
    console.log(" ONE THING LEFT that this sign-in was not allowed to do. Memberships are");
    console.log(" saved, but the parts below will not work until somebody with the");
    console.log(" database's root password runs these lines (or runs this again as root):");
    console.log("");
    for (const { user, rights, table } of missing) {
      console.log(`   GRANT ${rights} ON \`${DB_NAME}\`.\`${table}\` TO '${user}'@'localhost';`);
    }
    console.log("");
    console.log("   drop_ tables: the daily reward limit on the game servers.");
    console.log("   wingman and team tables: the Wingman and League leaderboards on the website.");
  }

  console.log("");
  console.log(" Three things to copy. Keep them private.");
  console.log("");
  console.log(" 1. For the Discord bot. In the bot's .env on your bot host set:");
  console.log(`      SUPPORTER_API_TOKEN=${made.BOT_API_TOKEN}`);
  console.log("");
  console.log(" 2. For the game servers. plugin\\Turn-On-Role-Drops.bat asks for this:");
  console.log(`      ${made.GAME_API_TOKEN}`);
  console.log("");
  console.log(" 3. For the host (the launcher's backend), so it knows who is a member");
  console.log("    and unlocks the clip feature. In the host's folder, open");
  console.log("    csgo_project_roles.cfg in Notepad and set these two lines,");
  console.log("    then restart the host:");
  console.log(`      api_url=http://127.0.0.1:${Number(process.env.DB_API_PORT) || 3001}`);
  console.log(`      api_token=${made.GAME_API_TOKEN}`);
  console.log("    (That address is right when the host runs on this same VPS. If it");
  console.log("    runs somewhere else, use the database API's public address, the");
  console.log("    one cPanel has as DB_API_URL.)");
  console.log("");
  console.log(" The values are also saved in this folder's .env as BOT_API_TOKEN and");
  console.log(" GAME_API_TOKEN, so you can find them again later.");
  process.exit(0);
})();
