-- Table for reviews.

USE `csgo_project`;

-- Player reviews (2 November 2026).
--
-- Players leave a review (1 to 5 stars and a few words) from the
-- leave-feedback channel in our Discord. The Discord bot sends it to the
-- internal database API, which saves it in this table. The website shows the
-- reviews on /reviews.html and the average on the home page, together with
-- our Trustpilot score.
--
-- Run this ONCE on the database host (the VPS), the same way as every other
-- file in sql/migrations/. Running it twice does no harm.
--
-- One row per Discord account: a player who leaves another review replaces
-- their old one.
--
-- hidden:
--   0 = shown on the website
--   1 = hidden by staff with the "Hide from website" button in Discord
--   2 = held back because it had a word from the bot's banned word list
-- Hidden reviews are left out of the list and the average.

CREATE TABLE IF NOT EXISTS website_reviews (
    id            INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    discord_id    BIGINT UNSIGNED  NOT NULL,
    steam_id      BIGINT UNSIGNED  DEFAULT NULL COMMENT 'Only when their Steam is linked in Discord',
    display_name  VARCHAR(40)      NOT NULL COMMENT 'The name they picked to show on the website',
    stars         TINYINT UNSIGNED NOT NULL COMMENT '1 to 5',
    body          VARCHAR(1000)    NOT NULL DEFAULT '',
    hidden        TINYINT UNSIGNED NOT NULL DEFAULT 0,
    created_at    BIGINT           NOT NULL,
    updated_at    BIGINT           NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_website_reviews_discord (discord_id),
    KEY ix_website_reviews_shown (hidden, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The same account every other website-owned table uses. Both hosts on one
-- line, as the README asks (MySQL treats them as two separate accounts).
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_reviews` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
