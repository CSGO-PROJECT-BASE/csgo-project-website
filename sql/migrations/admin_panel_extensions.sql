-- Rights for the staff page.

USE `csgo_project`;

-- Grants needed for the website's new Admin page (server/lib/adminDb.js).
-- None of the website's existing DB accounts (cs_website_ro, cs_website_write,
-- the session-store account) have GRANT privilege themselves - checked live,
-- confirmed by trying (same as the website_sessions GRANT below this one in
-- the repo's history). This file has to be run by an account that does
-- (root, or whatever elevated account HeidiSQL is connected as).
--
-- admin_whitelist and invite_redemptions are already readable by
-- cs_website_ro (used for the existing beta-whitelist bypass check and
-- invite-redemption lookup) - only the tables below are new.

-- Both 127.0.0.1 and localhost host patterns are granted for each account -
-- error messages from this server have shown accounts resolving as
-- 'user'@'localhost' even when .env connects via host 127.0.0.1, so both
-- are covered to avoid a host-matching gap.

-- Read access for the Admin page's Audit Log, Reports, Bans, and Invite
-- Codes tabs.
GRANT SELECT ON `csgo_project`.`admin_audit_log` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`player_reports` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`player_bans` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`invite_codes` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`admin_audit_log` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`player_reports` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`player_bans` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`invite_codes` TO 'cs_website_ro'@'localhost';

-- Write access for the admin actions the website itself performs: resolving
-- a report, creating an invite code, toggling one between active/used up,
-- banning/unbanning a player (Admin page's Bans tab and the Player Lookup
-- dossier), and now adding/removing staff (Staff tab). This file originally
-- deliberately withheld INSERT on admin_audit_log too - a follow-up audit
-- found that left every one of the actions above invisible to the page's
-- own Audit Log tab, so that INSERT is now granted separately in
-- sql/admin_audit_log_grant.sql (run that file too, not just this one).
GRANT SELECT, UPDATE ON `csgo_project`.`player_reports` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, UPDATE ON `csgo_project`.`player_reports` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` TO 'cs_website_write'@'localhost';
-- Read own permission flags (can_manage_invites/can_moderate_reports/
-- can_manage_staff) at write time, so a write can be denied server-side
-- even if a stale page/session briefly thought otherwise. INSERT/DELETE
-- (not UPDATE - this page never edits an existing staff member's
-- permissions, only adds or fully removes one) power addStaff/removeStaff.
-- 22 Dec 2026: the website's login must never change the admin list. Anyone who broke into the
-- website could add their own Steam account as an admin. No website code adds or removes admins,
-- so this right was taken away. Do not put it back.
-- (removed) GRANT SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` TO 'cs_website_write'@'127.0.0.1';
-- (removed) GRANT SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` TO 'cs_website_write'@'localhost';

FLUSH PRIVILEGES;
