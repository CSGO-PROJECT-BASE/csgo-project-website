-- A proposal for the same rights on both names of the write login.

USE `csgo_project`;

-- PROPOSAL - review before running. Not a bugfix for a currently-broken
-- feature (donations_localhost_grant_fix.sql, write_pool_grant_fixes.sql and
-- admin_audit_log_grant.sql already covered every gap that had actually been
-- caught in production); this is the "stop this recurring" migration.
--
-- The pattern behind every one of those three fixes was the same: a GRANT
-- got added for 'cs_website_write'@'127.0.0.1' only, and the matching
-- 'localhost' grant - the account this server's db-api service actually
-- connects as (see write_pool_grant_fixes.sql's header) - was forgotten,
-- so the feature silently 500'd until someone hit it live and dug through
-- the db-api error log to find out why. Three separate incidents, three
-- separate follow-up migrations, over donators/donation_subscriptions,
-- admin_audit_log, website_player_profile and friends.DELETE.
--
-- Rather than wait for the next table to repeat this, this migration
-- re-issues the FULL, deliberate privilege set cs_website_write needs -
-- everything currently granted to 'cs_website_write'@'127.0.0.1' across
-- vps-setup.sql and every migration in this directory - onto
-- 'cs_website_write'@'localhost' in one place. GRANT is additive and
-- idempotent (re-granting a privilege the account already has is a no-op,
-- not an error), so this is safe to run even though some of these lines
-- duplicate a fix already applied - the point is having ONE file that is
-- guaranteed to leave @localhost matching @127.0.0.1 exactly, instead of
-- needing to cross-reference nine files to answer "does @localhost have
-- everything @127.0.0.1 has?".
--
-- Run once directly against the VPS's MySQL (e.g. via HeidiSQL), same as
-- every other file in this directory - not something the app or db-api
-- service applies itself.
-- 22 Dec 2026: the website reads players through the website_players view, which shows only
-- yes or no for the launcher sign-in (sql/migrations/website_players_view.sql). Never give the
-- website a right on the players table itself. Run website_players_view.sql before this file.
GRANT SELECT ON `csgo_project`.`website_players` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_chat_messages` TO 'cs_website_write'@'localhost';
-- website_sessions: NOT actually one of the three incidents this file exists
-- for - sql/vps-setup.sql already grants this to cs_website_write at BOTH
-- hosts deliberately (its own comment: "so an .env that still points
-- SESSION_DB_* at the write account keeps working"), so this line is a
-- harmless no-op if vps-setup.sql (or this line) already ran. Kept for
-- completeness/idempotency, not because it was ever found broken. Longer
-- term this grant is meant to go away entirely, not gain a @localhost
-- variant - see sql/migrations/session_db_dedicated_account.sql, which
-- moves session-store access to its own dedicated cs_website_session
-- account instead.
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_write'@'localhost';
GRANT SELECT, UPDATE ON `csgo_project`.`player_reports` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` TO 'cs_website_write'@'localhost';
-- 22 Dec 2026: the website's login must never change the admin list. Anyone who broke into the
-- website could add their own Steam account as an admin. No website code adds or removes admins,
-- so this right was taken away. Do not put it back.
-- (removed) GRANT SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` TO 'cs_website_write'@'localhost';
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donators` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donation_subscriptions` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;

-- Going forward: before merging any new GRANT for cs_website_write (or any
-- other app DB account), write it as a single statement covering BOTH
-- 'cs_website_write'@'127.0.0.1' AND 'cs_website_write'@'localhost' - the
-- way vps-setup.sql's own GRANTs already do it (comma-separated account
-- list on one GRANT line) - rather than adding it to one and trusting a
-- follow-up to cover the other. That's what actually broke each of the
-- three times before this.
--
-- To verify this migration actually closed the gap, compare the two
-- accounts' live grants after running it:
--   SHOW GRANTS FOR 'cs_website_write'@'127.0.0.1';
--   SHOW GRANTS FOR 'cs_website_write'@'localhost';
-- Every table-level line on the first should now also appear on the second.
