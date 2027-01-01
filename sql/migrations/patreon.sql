-- Patreon memberships (18 Nov 2026).
-- Run once on the VPS database, signed in as root. Safe to run twice.
--
-- patreon_members: what Patreon last told us about each patron.
-- patreon_links:   which Patreon account belongs to which Steam account.
-- patreon_settings: the creator's keys after Patreon renews them (it swaps
--                   them about once a month), so the member list can still be
--                   pulled after the website restarts.
--
-- A linked patron with a tier gets a row in donation_subscriptions (the id
-- starts "patreon:"), so everything that already reads memberships - the
-- Discord roles, the launcher, the game servers - works without changes.
USE `csgo_project`;

CREATE TABLE IF NOT EXISTS patreon_members (
    patreon_user_id     VARCHAR(32)  NOT NULL,
    member_id           VARCHAR(64)  DEFAULT NULL,
    full_name           VARCHAR(128) DEFAULT NULL,
    role                VARCHAR(20)  DEFAULT NULL COMMENT 'donator (Supporter) | supporter (Supporter+), NULL when not entitled',
    patron_status       VARCHAR(32)  DEFAULT NULL,
    last_charge_status  VARCHAR(32)  DEFAULT NULL,
    next_charge_date    CHAR(10)     DEFAULT NULL,
    amount_cents        INT          NOT NULL DEFAULT 0,
    updated_at          BIGINT       NOT NULL,
    last_seen_sync      BIGINT       NOT NULL DEFAULT 0 COMMENT 'marks the last pull of the member list that saw this patron',
    PRIMARY KEY (patreon_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS patreon_links (
    steam_id         BIGINT UNSIGNED NOT NULL,
    patreon_user_id  VARCHAR(32)     NOT NULL,
    linked_at        BIGINT          NOT NULL,
    PRIMARY KEY (steam_id),
    UNIQUE KEY uq_patreon_links_user (patreon_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS patreon_settings (
    name        VARCHAR(64) NOT NULL,
    value       TEXT        NOT NULL,
    updated_at  BIGINT      NOT NULL,
    PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`patreon_settings` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`patreon_settings` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`patreon_members` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`patreon_members` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`patreon_links` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`patreon_links` TO 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
