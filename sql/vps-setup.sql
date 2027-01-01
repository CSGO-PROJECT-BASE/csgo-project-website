-- Consolidated one-time setup for the VPS's production database -
-- everything the website needs on top of the game server's own schema, in
-- the order it has to happen. Consolidates sql/migrations/*.sql so it
-- doesn't have to be pieced together by hand.
--
-- Connect in HeidiSQL as your ROOT/ADMIN account (NOT cs_website_ro or
-- cs_website_write - neither has GRANT privilege), pointed at the VPS's
-- MySQL/MariaDB server, then run this against the `csgo_project`
-- database. deploy/DEPLOYMENT-MANUAL.md step A2 walks through it.
--
-- PART 0 creates the three website accounts WITH PASSWORDS - fill in the
-- three CHANGE_ME_* placeholders before running. The GRANT statements in
-- Part 1 assume the accounts exist: MySQL 8 errors on a GRANT to an unknown
-- account, and MariaDB silently CREATES it with an EMPTY password (unless
-- sql_mode has NO_AUTO_CREATE_USER) - which is exactly the accident Part 0
-- exists to prevent.
--
-- Part 1 is idempotent. Parts 2 and 3 have checks to run first - read
-- their comments.

USE `csgo_project`;

-- ============================================================================
-- PART 0 - Accounts. Replace the three CHANGE_ME_* placeholders with strong,
-- DIFFERENT passwords (e.g. 32+ random characters - a password manager's
-- generator is fine; avoid a literal quote character). These are the values
-- that go into the API's .env on the VPS (manual step A5 / bootstrap-vps.ps1):
--   cs_website_ro      -> WHITELIST_DB_PASSWORD   (read-only pool, server/lib/db.js)
--   cs_website_write   -> WRITE_DB_PASSWORD       (write pool, server/lib/writeDb.js)
--   cs_website_session -> SESSION_DB_PASSWORD     (session store, server/lib/sessionDb.js)
--
-- Both '127.0.0.1' and 'localhost' hosts are created for each: MySQL treats
-- them as different accounts, and which one a connection matches depends on
-- whether the driver connects over TCP (127.0.0.1 - what the API does) or a
-- named pipe/socket (localhost - what a local HeidiSQL might do).
--
-- CREATE USER IF NOT EXISTS leaves an account that ALREADY exists untouched,
-- password included. If the accounts pre-date this script and you don't
-- know their passwords, uncomment the ALTER USER block underneath instead.
-- ============================================================================

CREATE USER IF NOT EXISTS 'cs_website_ro'@'127.0.0.1'      IDENTIFIED BY 'CHANGE_ME_RO_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_ro'@'localhost'      IDENTIFIED BY 'CHANGE_ME_RO_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_write'@'127.0.0.1'   IDENTIFIED BY 'CHANGE_ME_WRITE_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_write'@'localhost'   IDENTIFIED BY 'CHANGE_ME_WRITE_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_session'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME_SESSION_PASSWORD';
CREATE USER IF NOT EXISTS 'cs_website_session'@'localhost' IDENTIFIED BY 'CHANGE_ME_SESSION_PASSWORD';

-- Only if the accounts already existed with unknown passwords:
-- ALTER USER 'cs_website_ro'@'127.0.0.1'      IDENTIFIED BY 'CHANGE_ME_RO_PASSWORD';
-- ALTER USER 'cs_website_ro'@'localhost'      IDENTIFIED BY 'CHANGE_ME_RO_PASSWORD';
-- ALTER USER 'cs_website_write'@'127.0.0.1'   IDENTIFIED BY 'CHANGE_ME_WRITE_PASSWORD';
-- ALTER USER 'cs_website_write'@'localhost'   IDENTIFIED BY 'CHANGE_ME_WRITE_PASSWORD';
-- ALTER USER 'cs_website_session'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME_SESSION_PASSWORD';
-- ALTER USER 'cs_website_session'@'localhost' IDENTIFIED BY 'CHANGE_ME_SESSION_PASSWORD';

-- --- Base grants: the game-schema tables the website reads and writes.
-- Derived from every query in server/lib/*.js (grep FROM/JOIN/INSERT/UPDATE/
-- DELETE there if a new feature touches a new table - add it here too).
-- Everything the game server itself owns (auth tokens, wallets, ...) that
-- the website never reads is deliberately NOT granted, even read-only.

-- cs_website_ro: SELECT only, on exactly the tables the read pool queries
-- (whitelist check, leaderboard/ELO, inventory, Skins Database, Exchange,
-- friends lists, Admin page lookups).
-- The view the website reads players through (22 Dec 2026, see migrations/website_players_view.sql).
-- Once the host has added players.steam_avatar_url, run migrations/website_players_view_pictures.sql too.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW `csgo_project`.`website_players` AS
  SELECT steam_id, persona_name, display_name, created_at, last_login_at, last_seen_at,
         (auth_token <> '') AS has_launcher
  FROM `csgo_project`.`players`;
-- 22 Dec 2026: the website reads players through the website_players view, which shows only
-- yes or no for the launcher sign-in (sql/migrations/website_players_view.sql). Never give the
-- website a right on the players table itself.
GRANT SELECT ON `csgo_project`.`website_players`            TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`player_elo`         TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`elo_history`        TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`item_definitions`   TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`item_instances`     TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`item_stickers`      TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`ownership_history`  TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`friends`            TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`invite_redemptions` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`admin_whitelist`    TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
-- (admin_audit_log / player_reports / player_bans / invite_codes /
-- trade_history / trade_items / market_sales / market_listings for
-- cs_website_ro are granted in Parts 1 and 3 below.)

-- cs_website_write: the write pool. Also needs SELECT on players/friends
-- because chat and friend requests read them on the same connection
-- (transactions with FOR UPDATE in server/lib/friendsDb.js).
GRANT SELECT                          ON `csgo_project`.`website_players`               TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE  ON `csgo_project`.`friends`               TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE          ON `csgo_project`.`website_chat_messages` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
-- (website_player_profile / admin_audit_log / player_reports / invite_codes /
-- player_bans / admin_whitelist / website_sessions for cs_website_write are
-- granted in Part 1 below, right after their tables are created.)

-- cs_website_session: nothing but the session table (granted in Part 1,
-- after CREATE TABLE website_sessions).

FLUSH PRIVILEGES;

-- Confirm all six account rows exist before continuing:
SELECT user, host FROM mysql.user WHERE user LIKE 'cs_website_%' ORDER BY user, host;

-- ============================================================================
-- PART 1 - Tables + grants (idempotent - safe to run even if some/all of
-- this was already applied before; CREATE TABLE IF NOT EXISTS and GRANT are
-- both no-ops when already in place).
-- ============================================================================

-- --- from website_extensions.sql ---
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

CREATE TABLE IF NOT EXISTS website_sessions (
    session_id  VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    expires     INT UNSIGNED NOT NULL,
    data        MEDIUMTEXT COLLATE utf8mb4_bin,
    PRIMARY KEY (session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_session'@'127.0.0.1', 'cs_website_session'@'localhost';
-- cs_website_write kept its historical grant on this table too, so an .env
-- that still points SESSION_DB_* at the write account keeps working:
GRANT SELECT, INSERT, UPDATE, DELETE ON `csgo_project`.`website_sessions` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';

-- --- from admin_panel_extensions.sql ---
GRANT SELECT ON `csgo_project`.`admin_audit_log` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`player_reports` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`player_bans` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`invite_codes` TO 'cs_website_ro'@'127.0.0.1';
GRANT SELECT ON `csgo_project`.`admin_audit_log` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`player_reports` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`player_bans` TO 'cs_website_ro'@'localhost';
GRANT SELECT ON `csgo_project`.`invite_codes` TO 'cs_website_ro'@'localhost';

GRANT SELECT, UPDATE ON `csgo_project`.`player_reports` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, UPDATE ON `csgo_project`.`player_reports` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`invite_codes` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`player_bans` TO 'cs_website_write'@'localhost';
-- 22 Dec 2026: the website's login must never change the admin list. Anyone who broke into the
-- website could add their own Steam account as an admin. No website code adds or removes admins,
-- so this right was taken away. Do not put it back.
-- (removed) GRANT SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` TO 'cs_website_write'@'127.0.0.1';
-- (removed) GRANT SELECT, INSERT, DELETE ON `csgo_project`.`admin_whitelist` TO 'cs_website_write'@'localhost';

-- --- from write_pool_grant_fixes.sql PART 1 (a live audit on 2026-08-24
-- found these three specifically had NOT actually taken effect despite
-- being described in earlier files above - repeating them here covers
-- both "never applied" and "applied on 127.0.0.1 but not localhost") ---
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'127.0.0.1';
GRANT INSERT ON `csgo_project`.`admin_audit_log` TO 'cs_website_write'@'localhost';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_player_profile` TO 'cs_website_write'@'localhost';
GRANT DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'127.0.0.1';
GRANT DELETE ON `csgo_project`.`friends` TO 'cs_website_write'@'localhost';

FLUSH PRIVILEGES;

-- ============================================================================
-- PART 2 - Indexes. NOT idempotent - CREATE INDEX errors ("Duplicate key
-- name") if the index already exists. Each source file was marked APPLIED
-- as of 2026-08-24, so these are very likely already present on whichever
-- database that audit ran against. Run the three SELECT checks below FIRST;
-- only run a CREATE INDEX line if its check returns zero rows.
-- ============================================================================

SHOW INDEX FROM `item_instances` WHERE Key_name = 'ix_item_instances_deleted_origin';
SHOW INDEX FROM `admin_audit_log` WHERE Key_name = 'ix_admin_audit_log_created';
SHOW INDEX FROM `trade_history` WHERE Key_name = 'ix_trade_history_created';

-- Only run whichever of these three had a zero-row check above:
-- CREATE INDEX `ix_item_instances_deleted_origin` ON `item_instances` (`deleted`, `origin`);
-- CREATE INDEX `ix_admin_audit_log_created` ON `admin_audit_log` (`created_at`);
-- CREATE INDEX `ix_trade_history_created` ON `trade_history` (`created_at`);

-- exchange_database_indexes.sql has nothing to run - it's a verification
-- note confirming ix_item_instances_deleted_origin (above) also fixes
-- Exchange's own query, not a second index.

-- ============================================================================
-- PART 3 - cs_website_ro's access to the Admin page's Trades/Market Sales
-- tabs (adminDb.js's getTrades/getTradeItems/getMarketSales). Found missing
-- on the LOCAL dev database while setting that up - not described anywhere
-- in sql/migrations/, so it was presumably part of the game server's own
-- original base DB setup on the VPS, done outside this repo. Check first
-- (GRANT is idempotent/harmless to re-run if already present, but worth
-- confirming this gap actually exists here before assuming it does):
-- ============================================================================

SELECT TABLE_NAME, PRIVILEGE_TYPE
FROM information_schema.TABLE_PRIVILEGES
WHERE TABLE_SCHEMA = 'csgo_project'
  AND GRANTEE LIKE '%cs_website_ro%'
  AND TABLE_NAME IN ('trade_history', 'trade_items', 'market_sales', 'market_listings');

-- If that came back empty (no rows), run this:
-- GRANT SELECT ON `csgo_project`.`trade_history` TO 'cs_website_ro'@'127.0.0.1';
-- GRANT SELECT ON `csgo_project`.`trade_items` TO 'cs_website_ro'@'127.0.0.1';
-- GRANT SELECT ON `csgo_project`.`market_sales` TO 'cs_website_ro'@'127.0.0.1';
-- GRANT SELECT ON `csgo_project`.`market_listings` TO 'cs_website_ro'@'127.0.0.1';
-- GRANT SELECT ON `csgo_project`.`trade_history` TO 'cs_website_ro'@'localhost';
-- GRANT SELECT ON `csgo_project`.`trade_items` TO 'cs_website_ro'@'localhost';
-- GRANT SELECT ON `csgo_project`.`market_sales` TO 'cs_website_ro'@'localhost';
-- GRANT SELECT ON `csgo_project`.`market_listings` TO 'cs_website_ro'@'localhost';
-- FLUSH PRIVILEGES;

-- ============================================================================
-- PART 4 - Player reviews (2 Nov 2026). Same as sql/migrations/reviews.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `csgo_project`.website_reviews (
    id            INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    discord_id    BIGINT UNSIGNED  NOT NULL,
    steam_id      BIGINT UNSIGNED  DEFAULT NULL,
    display_name  VARCHAR(40)      NOT NULL,
    stars         TINYINT UNSIGNED NOT NULL,
    body          VARCHAR(1000)    NOT NULL DEFAULT '',
    hidden        TINYINT UNSIGNED NOT NULL DEFAULT 0,
    created_at    BIGINT           NOT NULL,
    updated_at    BIGINT           NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_website_reviews_discord (discord_id),
    KEY ix_website_reviews_shown (hidden, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`website_reviews` TO 'cs_website_write'@'127.0.0.1', 'cs_website_write'@'localhost';
FLUSH PRIVILEGES;

-- ============================================================================
-- PART 5 - Live player numbers on the home page (2 Nov 2026). Same as
-- sql/migrations/live_numbers.sql.
-- ============================================================================
GRANT SELECT ON `csgo_project`.`stats_minute` TO 'cs_website_ro'@'127.0.0.1', 'cs_website_ro'@'localhost';
FLUSH PRIVILEGES;
