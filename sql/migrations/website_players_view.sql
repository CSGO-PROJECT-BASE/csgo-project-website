-- 22 Dec 2026: the website never reads a launcher sign-in.
-- Run as the database root login, BEFORE the new website code goes live (the new code reads this view).
-- The view shows only the columns the website uses, and only yes or no (has_launcher) for the sign-in.
-- SQL SECURITY DEFINER: the view reads players with the root login's rights, so the website logins need
-- SELECT on the view only, never on the players table.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW `csgo_project`.`website_players` AS
  SELECT steam_id, persona_name, display_name, created_at, last_login_at, last_seen_at,
         (auth_token <> '') AS has_launcher
  FROM `csgo_project`.`players`;

GRANT SELECT ON `csgo_project`.`website_players` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`website_players` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';

-- The rights on players and on changing the admin list are taken away in a separate step, once the new
-- website code is live and checked: see "WEBSITE DATABASE LOGIN - what to take away (not done).md".
