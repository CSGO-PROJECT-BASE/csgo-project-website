-- Social post reward (18 Nov 2026).
-- Run once on the VPS database, signed in as root. Safe to run twice.
--
-- social_post_days: one row for each day of Supporter a player got by posting
-- about CS:GO Project with #csgoproject (claimed in the Discord, given
-- by the bot through the database API's /bot/rpc). An active row
-- (revoked_at = 0 and expires_at in the future) counts as a running Supporter
-- membership everywhere: Discord roles, the launcher and the game servers.
--
-- One row per player per UK day. The UNIQUE key is what stops a second claim
-- on the same day.
USE `csgo_project`;

CREATE TABLE IF NOT EXISTS social_post_days (
    steam_id    BIGINT UNSIGNED NOT NULL,
    uk_day      CHAR(10)        NOT NULL COMMENT 'YYYY-MM-DD, UK time',
    post_ref    VARCHAR(120)    NOT NULL COMMENT 'which post was claimed, from the bot',
    granted_at  BIGINT          NOT NULL,
    expires_at  BIGINT          NOT NULL,
    revoked_at  BIGINT          NOT NULL DEFAULT 0 COMMENT 'set when staff took the reward back',
    PRIMARY KEY (steam_id, uk_day),
    KEY ix_social_post_days_active (expires_at, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`social_post_days` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`social_post_days` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
