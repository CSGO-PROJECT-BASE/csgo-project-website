-- Table for appeals.

USE `csgo_project`;

-- Ban appeals (11 December 2026).
--
-- A banned player signs in with Steam on example.com/appeal.html and
-- says why their ban should be lifted. The website saves the appeal in this
-- table. Every minute the Discord bot asks the internal database API for new
-- appeals, opens a staff ticket for each one, and writes the ticket's channel
-- id back here. Staff press Accept or Deny in the ticket and type a message
-- for the player, which the player sees on the appeal page.
--
-- Run this ONCE on the database host (the VPS). "Make the ban appeals table -
-- run on the host VPS.bat" does it for you. Running it twice does no harm.
--
-- status:
--   new       sent from the website, the bot has not opened a ticket yet
--   open      the bot opened a ticket (ticket_channel_id)
--   accepted  staff accepted it (they still lift the ban in the admin launcher)
--   denied    staff turned it down

CREATE TABLE IF NOT EXISTS ban_appeals (
    id                INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    steam_id          BIGINT UNSIGNED  NOT NULL,
    ban_id            BIGINT UNSIGNED  NOT NULL DEFAULT 0 COMMENT 'The newest active ban when the appeal was sent',
    ban_reason        VARCHAR(255)     NOT NULL DEFAULT '' COMMENT 'Copy of that ban''s reason at the time',
    discord_name      VARCHAR(40)      NOT NULL DEFAULT '' COMMENT 'Typed by the player, so it is never proof of who they are',
    answer            VARCHAR(2000)    NOT NULL COMMENT 'Why the ban should be lifted',
    extra             VARCHAR(1000)    NOT NULL DEFAULT '' COMMENT 'Anything else, such as links to clips',
    status            VARCHAR(12)      NOT NULL DEFAULT 'new',
    created_at        BIGINT           NOT NULL,
    ticket_channel_id BIGINT UNSIGNED  DEFAULT NULL,
    ticket_opened_at  BIGINT           NOT NULL DEFAULT 0,
    decided_at        BIGINT           NOT NULL DEFAULT 0,
    decided_by        VARCHAR(64)      NOT NULL DEFAULT '' COMMENT 'Discord name of the staff member',
    staff_reply       VARCHAR(1000)    NOT NULL DEFAULT '' COMMENT 'Shown to the player on the appeal page',
    PRIMARY KEY (id),
    KEY ix_ban_appeals_steam (steam_id, created_at),
    KEY ix_ban_appeals_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The website's write account saves and reads appeals. Both hosts on one
-- line, as the README asks (MySQL treats them as two separate accounts).
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`ban_appeals` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
