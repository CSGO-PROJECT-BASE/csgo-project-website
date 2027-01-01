-- Repairs rights for the two tables above.

USE `csgo_project`;

-- Fixes the same class of bug already documented in
-- write_pool_grant_fixes.sql: donations.sql and donation_subscriptions.sql
-- only ever granted 'cs_website_write'@'127.0.0.1', never the matching
-- 'localhost' variant - MySQL treats these as two entirely separate
-- accounts for privilege purposes (a `localhost` connection typically goes
-- over a named pipe/socket, not TCP), so whichever one the live db-api
-- service actually connects as was silently missing every grant here.
-- Confirmed live via the db-api error log: "SELECT command denied to user
-- 'cs_website_write'@'localhost' for table
-- `csgo_project`.`donation_subscriptions`" (2026-09-04).
--
-- Run once directly against the VPS's MySQL (e.g. via HeidiSQL) - not
-- something the app or db-api service applies itself.
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donators` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donation_subscriptions` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
