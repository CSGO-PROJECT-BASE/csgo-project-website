-- Table for the About card.

USE `csgo_project`;

CREATE TABLE IF NOT EXISTS website_player_profile (
    steam_id      BIGINT UNSIGNED NOT NULL,
    country       VARCHAR(64)  NOT NULL DEFAULT '',
    age           TINYINT UNSIGNED DEFAULT NULL,
    favorite_map  VARCHAR(32)  NOT NULL DEFAULT '',
    play_style    VARCHAR(32)  NOT NULL DEFAULT '',
    updated_at    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (steam_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS website_chat_messages (
    message_id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    sender_steam_id     BIGINT UNSIGNED NOT NULL,
    recipient_steam_id  BIGINT UNSIGNED NOT NULL,
    body                VARCHAR(2000) NOT NULL,
    sent_at             BIGINT NOT NULL DEFAULT 0,
    read_at             BIGINT DEFAULT NULL,
    PRIMARY KEY (message_id),
    KEY ix_chat_thread (sender_steam_id, recipient_steam_id, sent_at),
    KEY ix_chat_thread_r (recipient_steam_id, sender_steam_id, sent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- cs_website_write can already read/write website_chat_messages but has never
-- been granted access to website_player_profile (checked live - SHOW GRANTS
-- only lists players/friends/website_chat_messages). The "About" card on the
-- profile page (server/lib/profileDb.js) needs this to let players set their
-- own age / favorite map / play style. Run this once on the DB host:
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'127.0.0.1';
FLUSH PRIVILEGES;

-- MySQL-backed session store (server/lib/sessionStore.js), replacing
-- express-session's default in-memory store, which leaks memory and can't
-- be shared across multiple app processes. Schema matches what
-- express-mysql-session expects (see its README's "Custom database table
-- schema" section) - createDatabaseTable is off in sessionStore.js, so this
-- must be created here rather than at runtime.
CREATE TABLE IF NOT EXISTS website_sessions (
    session_id  VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    expires     INT UNSIGNED NOT NULL,
    data        MEDIUMTEXT COLLATE utf8mb4_bin,
    PRIMARY KEY (session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_write'@'127.0.0.1';
FLUSH PRIVILEGES;
