-- Rights to read the live numbers.

USE `csgo_project`;

-- Live player numbers on the website's home page (2 November 2026).
--
-- The launcher's host already saves how many players are online, searching
-- and in a match every minute, in the stats_minute table. This only lets the
-- website's read-only account read that table. It changes no data and is safe
-- to run twice. Run it once on the database host (the VPS), signed in as root.
--
-- Until it is run, the home page shows only the total number of players.

GRANT SELECT ON `csgo_project`.`stats_minute` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
FLUSH PRIVILEGES;
