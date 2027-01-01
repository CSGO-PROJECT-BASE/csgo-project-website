-- 19 Nov 2026: the database API signs in as cs_website_write@localhost, but a
-- few older files only gave rights to cs_website_write@127.0.0.1. MariaDB
-- treats those as two different accounts, so every "is this player a
-- Supporter?" question and every game server drop claim was refused:
--   SELECT command denied to user 'cs_website_write'@'localhost' for table drop_daily_usage
-- This gives the localhost account the same rights the 127.0.0.1 one already
-- has. Nothing new is allowed. Run it once in HeidiSQL, signed in as root.
-- Safe to run twice. No restart needed.
USE `csgo_project`;

GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_daily_usage` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_claims` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_reviews` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_chat_messages` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'localhost';
-- 22 Dec 2026: the website reads players through the website_players view, which shows only
-- yes or no for the launcher sign-in (sql/migrations/website_players_view.sql). Never give the
-- website a right on the players table itself. Run website_players_view.sql before this file.
GRANT SELECT ON `csgo_project`.`website_players` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
