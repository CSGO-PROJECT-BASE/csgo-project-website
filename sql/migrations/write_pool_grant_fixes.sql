-- Repairs rights of the write login.

USE `csgo_project`;

-- Fixes found by a live audit of cs_website_ro / cs_website_write's actual
-- SHOW GRANTS output (2026-08-24), cross-checked against what
-- server/lib/*.js currently queries through each pool. Has to be run by an
-- account with GRANT privilege (none of the website's own DB accounts have
-- it - same constraint as every other file in this directory). Both host
-- patterns are granted although only @localhost has ever actually taken
-- effect on this server (see admin_panel_extensions.sql's header) - kept
-- for consistency with the rest of this directory in case that ever
-- changes.

-- ----------------------------------------------------------------------
-- PART 1 — missing grants (currently broken features, safe/required to add)
-- ----------------------------------------------------------------------

-- server/lib/adminDb.js's logAction() INSERTs into admin_audit_log on every
-- report resolution. sql/admin_audit_log_grant.sql already describes this
-- GRANT, but live SHOW GRANTS for cs_website_write has no admin_audit_log
-- entry at all - it was never actually applied. Until this runs, every
-- report resolution done through the website silently fails to log itself
-- (caught in logAction, logged loudly to the server console, but the
-- Audit Log tab never shows it).
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'127.0.0.1';
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'localhost';

-- server/lib/profileDb.js's upsertAbout() reads and writes
-- website_player_profile (the profile page's "About" card - country/age/
-- favorite map/play style). sql/website_extensions.sql already describes
-- this GRANT (127.0.0.1 only, no localhost line), but live SHOW GRANTS for
-- cs_website_write has no website_player_profile entry at all - it was
-- never actually applied either. Until this runs, saving the About card
-- throws a DB permission error.
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'localhost';

-- server/lib/friendsDb.js's removeFriendLink() (Remove Friend, and
-- declining a pending request) runs DELETE FROM friends on the write pool.
-- cs_website_write has only ever had SELECT/INSERT/UPDATE on friends - no
-- SQL file in this repo has ever granted DELETE. Until this runs, removing
-- a friend or declining a request throws a DB permission error.
GRANT DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'127.0.0.1';
GRANT DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'localhost';

FLUSH PRIVILEGES;

-- ----------------------------------------------------------------------
-- PART 2 — stale grants (optional cleanup, review before running)
-- Nothing in the current codebase uses these any more. Safe to leave in
-- place (a permission nobody exercises isn't a functional bug), but listed
-- here in case you want the live grants to match the code exactly.
-- ----------------------------------------------------------------------

-- invite_codes / admin_whitelist / player_bans write access powered the
-- Admin page's Bans, Invite Codes and Staff tabs, which were removed
-- (server/lib/adminDb.js no longer has banPlayer/unbanPlayer/addStaff/
-- removeStaff/createInviteCode/toggleInviteCode/revokeInviteCode). Nothing
-- writes to these three tables through cs_website_write any more; reads
-- against them (Player Lookup, Audit Log) already go through cs_website_ro,
-- which has a blanket SELECT ON csgo_project.* and doesn't need this.
-- REVOKE SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` FROM 'cs_website_write'@'127.0.0.1';
-- REVOKE SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` FROM 'cs_website_write'@'localhost';
-- REVOKE SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` FROM 'cs_website_write'@'127.0.0.1';
-- REVOKE SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` FROM 'cs_website_write'@'localhost';
-- REVOKE SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` FROM 'cs_website_write'@'127.0.0.1';
-- REVOKE SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` FROM 'cs_website_write'@'localhost';

-- INSERT/UPDATE on players for cs_website_write: nothing in server/lib
-- ever writes to players (it's the game server's table - the website only
-- reads it, via profileDb.js's getJoinedAt). Only SELECT is actually used.
-- REVOKE INSERT, UPDATE ON `csgo_project`.`players` FROM 'cs_website_write'@'127.0.0.1';
-- REVOKE INSERT, UPDATE ON `csgo_project`.`players` FROM 'cs_website_write'@'localhost';

-- These four per-table SELECT grants on cs_website_ro predate the blanket
-- `GRANT SELECT ON csgo_project.*` it now also has, and are fully
-- redundant under it.
-- REVOKE SELECT ON `csgo_project`.`player_bans` FROM 'cs_website_ro'@'localhost';
-- REVOKE SELECT ON `csgo_project`.`admin_audit_log` FROM 'cs_website_ro'@'localhost';
-- REVOKE SELECT ON `csgo_project`.`player_reports` FROM 'cs_website_ro'@'localhost';
-- REVOKE SELECT ON `csgo_project`.`invite_codes` FROM 'cs_website_ro'@'localhost';

-- FLUSH PRIVILEGES;
