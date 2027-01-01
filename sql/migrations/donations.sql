-- Table for payments.

USE `csgo_project`;

-- Backs the Donations page (views/pages/donations.ejs, server/routes/donations.js,
-- server/lib/donationsDb.js). One row per Square payment attempt that Square
-- actually returned a Payment object for (server/lib/donationsDb.js never
-- writes a row just because the browser said a payment went through - only
-- after Square's own API response, or a signed webhook, says so).
--
-- steam_id is never taken from the request - it's read server-side from the
-- logged-in player's session (req.session.steamId, set by Steam OpenID login -
-- see server/routes/auth.js) before this table is ever touched. See
-- server/routes/donations.js.
--
-- square_payment_id is nullable (a request Square rejected before creating any
-- Payment object at all - e.g. a malformed source_id - never gets a row, so
-- there's nothing to key here) but unique whenever it IS set, which is also
-- what makes the webhook handler's upsert idempotent: the same Square webhook
-- delivered twice updates the same row instead of creating a second one.
CREATE TABLE IF NOT EXISTS donators (
    id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    steam_id              BIGINT UNSIGNED NOT NULL,
    amount                DECIMAL(10,2) NOT NULL,
    currency              CHAR(3) NOT NULL DEFAULT 'GBP',
    square_payment_id     VARCHAR(64) DEFAULT NULL,
    internal_reference    VARCHAR(40) NOT NULL,
    -- 'pending' | 'paid' | 'failed' | 'refunded' | 'disputed' | 'cancelled'.
    -- Set from Square's own payment.status on creation, then kept in sync by
    -- the Square webhook (refunds/disputes/chargebacks update this in place -
    -- see server/routes/donations.js's webhook handler - they never insert a
    -- second row for the same payment).
    status                VARCHAR(20) NOT NULL DEFAULT 'pending',
    is_anonymous          TINYINT(1) NOT NULL DEFAULT 0,
    -- Whether the donor allowed the amount to be named in the Discord
    -- thank-you message - independent of is_anonymous (a non-anonymous donor
    -- can still ask for the amount to stay private).
    show_amount           TINYINT(1) NOT NULL DEFAULT 1,
    -- Set once the Discord thank-you message has actually been posted, so a
    -- retry (server/lib/discordDonationNotifier.js) doesn't re-post after a
    -- delayed success. NULL = not yet posted.
    discord_notified_at   BIGINT DEFAULT NULL,
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_donators_reference (internal_reference),
    UNIQUE KEY uq_donators_payment (square_payment_id),
    KEY ix_donators_steam (steam_id, created_at),
    KEY ix_donators_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- cs_website_write is the same account every other website-owned table
-- (website_player_profile, website_chat_messages, website_sessions) grants to -
-- see sql/migrations/website_extensions.sql. Donations reads (e.g. a future
-- Admin tab) go through this same pool too, same convention chatDb.js/
-- profileDb.js already use for their own website-owned tables, rather than the
-- separate read-only pool (which is scoped to the game's own schema). Run this
-- once on the DB host, same as every other file in sql/migrations/:
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donators` TO 'cs_website_write'@'127.0.0.1';
FLUSH PRIVILEGES;
