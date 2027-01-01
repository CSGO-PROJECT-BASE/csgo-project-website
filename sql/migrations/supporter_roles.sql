-- Roles and the daily drop limit.

USE `csgo_project`;

-- Supporter roles (Donator / Supporter) and the daily drop limit.
-- Written 23 September 2026. Run this ONCE on the database host, BEFORE
-- uploading the website, database API, Discord bot and game plugin changes
-- that go with it. Same way as every other file in sql/migrations/.
--
-- If the website is uploaded first it still takes payments (it notices these
-- columns are missing and leaves them out), but the role is not saved, the
-- Discord bot cannot hand roles out and the game servers cannot apply the
-- daily limit until this has been run.
--
-- What it does:
--   1. Saves which role each payment was for, and whether it was a lifetime
--      payment, an upgrade (lifetime Donator paying the difference to become a
--      lifetime Supporter) or a monthly charge. Before this, the role could
--      only be guessed from the amount paid.
--   2. Saves which subscription each monthly charge belongs to, so the Discord
--      bot thanks someone once when they start a monthly role, not every month.
--   3. Marks every payment already in the table as thanked, so the Discord bot
--      does not suddenly post a thank-you for every old donation.
--   4. Adds the two tables behind the daily drop limit (20 drops per player
--      per UK day, counted across every game server).
--
-- Older donations from before roles existed are left without a role on
-- purpose - they were donations, not role purchases. To give someone a role
-- for one, set role and plan on that row by hand, for example:
--   UPDATE donators SET role = 'donator', plan = 'lifetime' WHERE internal_reference = 'CS-DON-XXXXXXXXXXXX';

-- 1 and 2. Role, plan and subscription on each payment.
ALTER TABLE donators
    ADD COLUMN role            VARCHAR(20) DEFAULT NULL COMMENT 'donator | supporter, NULL for plain donations' AFTER currency,
    ADD COLUMN plan            VARCHAR(10) DEFAULT NULL COMMENT 'lifetime | upgrade | monthly' AFTER role,
    ADD COLUMN subscription_id VARCHAR(64) DEFAULT NULL COMMENT 'Square subscription id, monthly charges only' AFTER plan,
    ADD KEY ix_donators_role (steam_id, status, role),
    ADD KEY ix_donators_subscription (subscription_id, id);

ALTER TABLE donation_subscriptions
    ADD COLUMN role VARCHAR(20) DEFAULT NULL COMMENT 'donator | supporter, NULL for plain monthly donations' AFTER currency;

-- 3. Nothing already in the table gets a new thank-you.
UPDATE donators SET discord_notified_at = UNIX_TIMESTAMP() WHERE discord_notified_at IS NULL;

-- 4. Daily drop limit.
--
-- drop_daily_usage: one row per player per UK day with the running total of
-- counted drops (cases, souvenir packages and sticker capsules - skins are
-- not counted). Read when a player connects, increased when a match pays out.
CREATE TABLE IF NOT EXISTS drop_daily_usage (
    steam_id    BIGINT UNSIGNED NOT NULL,
    uk_date     CHAR(10)        NOT NULL COMMENT 'YYYY-MM-DD in UK time',
    drops_used  INT             NOT NULL DEFAULT 0,
    updated_at  BIGINT          NOT NULL,
    PRIMARY KEY (steam_id, uk_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- drop_claims: one row per player per finished match - the record of what
-- each match paid out, and what stops the same match paying twice if a game
-- server retries (unique on claim_key + steam_id).
CREATE TABLE IF NOT EXISTS drop_claims (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    claim_key   VARCHAR(96)     NOT NULL COMMENT 'Match id + server + end time, from the game plugin',
    steam_id    BIGINT UNSIGNED NOT NULL,
    uk_date     CHAR(10)        NOT NULL,
    role        VARCHAR(20)     NOT NULL DEFAULT 'player',
    result      VARCHAR(8)      NOT NULL COMMENT 'win | loss',
    requested   INT             NOT NULL COMMENT 'Counted drops the match rolled',
    allowed     INT             NOT NULL COMMENT 'Counted drops actually given after the daily limit',
    skins       INT             NOT NULL DEFAULT 0 COMMENT 'Skins given (never limited)',
    server      VARCHAR(64)     NOT NULL DEFAULT '',
    created_at  BIGINT          NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_drop_claims (claim_key, steam_id),
    KEY ix_drop_claims_player (steam_id, uk_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Same account every other website-owned table uses (see donations.sql).
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_daily_usage` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_claims` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_daily_usage` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`drop_claims` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
