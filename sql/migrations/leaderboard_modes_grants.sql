-- Leaderboard game modes (5 October 2026)
-- ---------------------------------------------------------------------------
-- The website leaderboard now has Competitive, Wingman and League
-- tabs, the same as the launcher. The website's read-only database account
-- could only read the competitive rating table, so it needs to be allowed to
-- read four more tables. This only ADDS read access; it changes no data.
--
-- Run once on the VPS as the database admin (root), the same way as the other
-- files in this folder. Safe to run again. Until it is run, the Wingman and
-- League tabs simply say there is nothing to show yet.
-- ---------------------------------------------------------------------------

GRANT SELECT ON `csgo_project`.`player_elo_wingman` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`teams`              TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`team_seasons`       TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`team_season_points` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
FLUSH PRIVILEGES;
