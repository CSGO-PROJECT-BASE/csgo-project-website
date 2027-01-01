-- Own login for sign-ins only.

USE `csgo_project`;

-- Standalone extraction of the cs_website_session account + grant that
-- sql/vps-setup.sql ALREADY specifies (PART 0's CREATE USER lines and the
-- GRANT right after website_sessions' CREATE TABLE in PART 1) - this file
-- does not design anything new. It exists because vps-setup.sql is a
-- consolidated FROM-SCRATCH setup script (accounts + every table + every
-- grant, meant for provisioning a brand-new VPS in one pass - see its own
-- header), and re-running the whole thing against the EXISTING production
-- database - while technically safe (CREATE USER IF NOT EXISTS / GRANT are
-- both idempotent) - is a bigger, less reviewable action than just the two
-- statements this specific fix actually needs. This file is those two
-- statements on their own, for exactly that situation.
--
-- Why this account doesn't already exist in production despite being in
-- vps-setup.sql: README.md's own note ("a known, open security gap...
-- since the ideal narrowly-scoped grant needs admin MySQL access that
-- wasn't available when this was set up") describes the constraint that's
-- kept this from being run - not a gap in the design itself. vps-setup.sql
-- deliberately ALSO keeps cs_website_write's own historical grant on
-- website_sessions (its own comment: "so an .env that still points
-- SESSION_DB_* at the write account keeps working") specifically so the
-- site keeps working exactly as it does today until someone with the
-- right access runs this.
--
-- Before running this, confirm what's actually already true on the live
-- database (read-only, safe to run any time):
--   SELECT user, host FROM mysql.user WHERE user = 'cs_website_session';
--   SHOW GRANTS FOR 'cs_website_write'@'127.0.0.1';
--   SHOW GRANTS FOR 'cs_website_write'@'localhost';
-- If cs_website_session already exists with this grant, this file has
-- nothing left to do (both statements below are no-ops) - go straight to
-- the .env cutover in STEP 2.
--
-- Has to be run by an account with CREATE USER + GRANT privilege (same
-- constraint as every other file in this directory).

-- ---------------------------------------------------------------------
-- STEP 1 of 2 - safe to run at any time; does not affect the live site
-- until .env is actually switched over in STEP 2 below. Existing sessions
-- (read/written by cs_website_write today) keep working unchanged.
-- ---------------------------------------------------------------------
--
-- Grants EXACTLY what express-mysql-session (server/lib/sessionStore.js)
-- needs on website_sessions and nothing else:
--   SELECT  - reading a session on every authenticated request (store.get)
--   INSERT  - a brand-new session's first save (store.set)
--   UPDATE  - every subsequent save/touch of an existing session
--             (store.set/store.touch)
--   DELETE  - logout (store.destroy), and express-mysql-session's periodic
--             expired-session sweep (clearExpired, on by default)
-- No CREATE/ALTER/DROP/INDEX, and no access to any other table.
--
-- Both host variants, matching vps-setup.sql exactly - MySQL treats
-- 'user'@'127.0.0.1' and 'user'@'localhost' as different accounts, and
-- which one a given connection matches depends on whether the client
-- connects over TCP or a local socket/named pipe. See
-- cs_website_write_localhost_sync.sql's header for the three separate
-- production incidents this exact distinction caused for OTHER accounts
-- when only one host variant was granted.
--
-- CHANGE THE PASSWORD BELOW BEFORE RUNNING. The placeholder here is not a
-- real secret and must never be used as one - generate a real one the same
-- way SESSION_SECRET/INTERNAL_API_TOKEN already are, e.g.:
--   node -e "console.log(require('crypto').randomBytes(24).toString('base64'))"
-- IF NOT EXISTS makes this safe to re-run without error if the account (or
-- one of its two host variants) already exists - it will NOT reset an
-- existing account's password.
CREATE USER IF NOT EXISTS 'cs_website_session'@'127.0.0.1' IDENTIFIED BY 'REPLACE_WITH_A_STRONG_RANDOM_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_session'@'localhost' IDENTIFIED BY 'REPLACE_WITH_A_STRONG_RANDOM_PASSWORD';

GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_session'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_session'@'localhost';
FLUSH PRIVILEGES;

-- ---------------------------------------------------------------------
-- STEP 2 of 2 - a deployment step, not SQL. Do this only once STEP 1 has
-- actually been run/confirmed and the real password set.
-- ---------------------------------------------------------------------
--   1. Update SESSION_DB_USER/SESSION_DB_PASSWORD in .env to the new
--      cs_website_session account - on whichever host actually runs
--      SESSION_STORE=mysql (the main app directly, and/or the db-api
--      service on the VPS if this deployment uses DB_MODE=remote - see
--      deploy/DB-API-DEPLOY.md; both read SESSION_DB_* independently, each
--      from their own .env).
--   2. Restart the affected process(es) (`pm2 restart ...`). Existing rows
--      in website_sessions are unaffected - only which account reads/
--      writes them changes, so no one is silently logged out by this.
--   3. Confirm logins still work, then check the server log for the
--      "SESSION STORE IS NOT USABLE" startup banner (server/lib/
--      sessionStore.js's runStartupCheck) - its ABSENCE confirms the new
--      account actually has everything it needs.

-- ---------------------------------------------------------------------
-- OPTIONAL CLEANUP - only after STEP 2 above is confirmed working in
-- production for a while. Left commented out deliberately, same as
-- vps-setup.sql leaves this grant in place on purpose: running this before
-- .env has actually been switched over (and stayed switched over) would
-- break every login immediately for any deployment still pointed at
-- cs_website_write for sessions. This is the one step that actually
-- narrows cs_website_write's privileges - everything above only adds the
-- new account alongside the old grant, exactly like vps-setup.sql itself
-- already does.
-- ---------------------------------------------------------------------
--
-- REVOKE SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` FROM 'cs_website_write'@'127.0.0.1';
-- REVOKE SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` FROM 'cs_website_write'@'localhost';
-- FLUSH PRIVILEGES;
