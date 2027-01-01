-- Tables for messages.

USE `csgo_project`;

-- Messages and tickets for players with no Discord (22 December 2026).
--
-- Players who got in through the website's join check may never have Discord.
-- They open a ticket on example.com/messages.html and read staff's
-- answers there. Every minute the Discord bot asks the internal database API
-- for new tickets and new player messages, opens a staff ticket channel
-- (web-0042) and copies the player's words in. Staff answer with a Reply
-- button; the answer shows on the player's page. The launcher only shows a
-- button to the page and a count of unread messages (the bot tells the host
-- the count, never the words).
--
-- Run this ONCE on the database host (the VPS) as the root login. Running it
-- twice does no harm.
--
-- player_threads.status:
--   new     sent from the website, the bot has not opened a ticket yet
--   open    the bot opened a ticket (ticket_channel_id)
--   closed  staff closed it; the player can read it but not answer
-- kind: ticket (the player asked), notice (staff told them something)

CREATE TABLE IF NOT EXISTS player_threads (
    id                INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    steam_id          BIGINT UNSIGNED  NOT NULL,
    kind              VARCHAR(10)      NOT NULL DEFAULT 'ticket',
    topic             VARCHAR(80)      NOT NULL DEFAULT '',
    status            VARCHAR(10)      NOT NULL DEFAULT 'new',
    created_at        BIGINT           NOT NULL,
    updated_at        BIGINT           NOT NULL,
    ticket_channel_id BIGINT UNSIGNED  DEFAULT NULL,
    player_read_at    BIGINT           NOT NULL DEFAULT 0 COMMENT 'The newest staff message the player has seen',
    open_slot         BIGINT UNSIGNED  DEFAULT NULL COMMENT 'The steam id while a ticket is not closed, else NULL: one open ticket per player',
    player_seen_at    BIGINT           NOT NULL DEFAULT 0 COMMENT 'When the player last read new staff messages',
    opened_from       CHAR(32)         DEFAULT NULL COMMENT 'A scramble of the connection that opened it (never the address)',
    PRIMARY KEY (id),
    UNIQUE KEY ux_player_threads_open_slot (open_slot),
    KEY ix_player_threads_from (opened_from, created_at),
    KEY ix_player_threads_steam (steam_id, updated_at),
    KEY ix_player_threads_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Round 3 (23 Dec 2026): for a table made by an earlier copy of this file.
ALTER TABLE player_threads ADD COLUMN IF NOT EXISTS player_seen_at BIGINT NOT NULL DEFAULT 0 COMMENT 'When the player last read new staff messages';
ALTER TABLE player_threads ADD COLUMN IF NOT EXISTS opened_from CHAR(32) DEFAULT NULL COMMENT 'A scramble of the connection that opened it (never the address)';
ALTER TABLE player_threads ADD INDEX IF NOT EXISTS ix_player_threads_from (opened_from, created_at);

CREATE TABLE IF NOT EXISTS player_thread_posts (
    id          INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    thread_id   INT UNSIGNED     NOT NULL,
    from_staff  TINYINT(1)       NOT NULL DEFAULT 0,
    staff_name  VARCHAR(64)      NOT NULL DEFAULT '' COMMENT 'Kept for staff; the player only ever sees "Staff"',
    body        VARCHAR(2000)    NOT NULL,
    created_at  BIGINT           NOT NULL,
    relayed     TINYINT(1)       NOT NULL DEFAULT 0 COMMENT 'A player message the bot has copied into the ticket',
    PRIMARY KEY (id),
    KEY ix_player_thread_posts_thread (thread_id, id),
    KEY ix_player_thread_posts_relay (relayed, from_staff, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_threads` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_thread_posts` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;
