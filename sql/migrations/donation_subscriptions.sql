-- Table for memberships.

USE `csgo_project`;

-- Monthly supporter subscriptions for the Donations page (views/pages/
-- donations.ejs, server/routes/donations.js, server/lib/donationsDb.js). One
-- row per Square Subscription a signed-in player started from the site.
--
-- Companion to `donators` (sql/migrations/donations.sql), which is NOT
-- altered: each month's actual charge still lands in `donators` as its own
-- row (written from the invoice.payment_made webhook, keyed on the invoice ID
-- in square_payment_id), so the monthly progress total already counts
-- recurring money without any schema change to that table.
--
-- steam_id is read server-side from the logged-in player's session, never
-- from the request - same rule as donators.
--
-- status mirrors Square's own Subscription.status, lowercased:
--   'pending' | 'active' | 'canceled' | 'deactivated' | 'paused'
-- canceled_date is set (YYYY-MM-DD) as soon as the player clicks Cancel -
-- Square keeps the subscription ACTIVE until the end of the period they've
-- already paid for, then flips it to CANCELED (synced via webhook).
CREATE TABLE IF NOT EXISTS donation_subscriptions (
    id                      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    steam_id                BIGINT UNSIGNED NOT NULL,
    square_subscription_id  VARCHAR(64) NOT NULL,
    square_customer_id      VARCHAR(64) DEFAULT NULL,
    square_card_id          VARCHAR(64) DEFAULT NULL,
    card_brand              VARCHAR(32) DEFAULT NULL,
    card_last4              CHAR(4) DEFAULT NULL,
    amount                  DECIMAL(10,2) NOT NULL,
    currency                CHAR(3) NOT NULL DEFAULT 'GBP',
    status                  VARCHAR(20) NOT NULL DEFAULT 'pending',
    start_date              CHAR(10) DEFAULT NULL,
    canceled_date           CHAR(10) DEFAULT NULL,
    charged_through_date    CHAR(10) DEFAULT NULL,
    is_anonymous            TINYINT(1) NOT NULL DEFAULT 0,
    show_amount             TINYINT(1) NOT NULL DEFAULT 1,
    created_at              BIGINT NOT NULL,
    updated_at              BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_donation_subscriptions_square (square_subscription_id),
    KEY ix_donation_subscriptions_steam (steam_id, created_at),
    KEY ix_donation_subscriptions_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Same account and same grant shape as donators (see donations.sql). Run
-- once on the DB host, same as every other file in sql/migrations/.
GRANT SELECT, INSERT, UPDATE ON `csgo_project`.`donation_subscriptions` TO 'cs_website_write'@'127.0.0.1';
FLUSH PRIVILEGES;
