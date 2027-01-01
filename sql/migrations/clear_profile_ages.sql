-- 22 Dec 2026: the website profile no longer asks for an age (it was shown
-- publicly and nothing used it). This clears the ages already stored.
-- DELETES DATA: run only after the owner says yes, as the database root login,
-- after the new website code is live. First look at how many there are:
--   SELECT COUNT(*) FROM csgo_project.website_player_profile WHERE age IS NOT NULL;
UPDATE `csgo_project`.`website_player_profile` SET `age` = NULL WHERE `age` IS NOT NULL;
