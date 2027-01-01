-- Lets the website write in the staff log.

USE `csgo_project`;

-- Closes the gap noted in sql/admin_panel_extensions.sql's header: that file
-- deliberately did NOT grant cs_website_write any access to admin_audit_log,
-- so bans/unbans/staff changes/invite codes/report resolutions performed
-- through the website were never recorded in the Admin page's own Audit Log
-- tab (server/lib/adminDb.js's new logAction() writes them now that this
-- GRANT exists).
--
-- Has to be run by an account with GRANT privilege (none of the website's
-- own DB accounts have it - see admin_panel_extensions.sql's header for the
-- same constraint).
--
-- Minimum privilege: INSERT only, not SELECT/UPDATE/DELETE.
--   - No SELECT: the website never reads this table through
--     cs_website_write - reads already go through cs_website_ro (see the
--     GRANT SELECT ... TO 'cs_website_ro' lines in admin_panel_extensions.sql),
--     which this file does not change.
--   - No UPDATE/DELETE: an audit log that can be edited or deleted by the
--     same account that writes to it isn't a meaningful audit trail. Rows
--     should only ever be appended, never modified - if a correction is
--     ever needed, that's a manual DBA action, not something the app can do.
--
-- Both host patterns are granted, matching every other GRANT in this repo's
-- SQL files - error messages from this server have shown accounts resolving
-- as 'user'@'localhost' even when .env connects via host 127.0.0.1.
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'127.0.0.1';
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'localhost';

FLUSH PRIVILEGES;
