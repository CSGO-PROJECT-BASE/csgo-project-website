-- 23 Dec 2026: the website may read the Steam picture addresses the host saves.
-- Run as the database root login, AFTER the new host has started once (it adds the column
-- players.steam_avatar_url) and after website_players_view.sql. Run too early it stops with
-- "Unknown column" and changes nothing. Safe to run twice.
-- The same view as before plus one column. CREATE OR REPLACE keeps the rights already given on
-- the view, so no login needs a new right. The website works without this, only slower for pictures.
-- If website_players_view.sql is ever run again, run this one again after it.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW `csgo_project`.`website_players` AS
  SELECT steam_id, persona_name, display_name, created_at, last_login_at, last_seen_at,
         (auth_token <> '') AS has_launcher, steam_avatar_url
  FROM `csgo_project`.`players`;
