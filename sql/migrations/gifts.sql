-- Memberships given as a prize (24 Dec 2026): the 5v5 cup, the 2v2 cup, the
-- Major and Discord giveaways. Run once, on the live database.
--
-- A gift is a row in donation_subscriptions whose id starts "gift:", see
-- server/lib/giftsDb.js. Only new, empty columns are added. No row changes.

ALTER TABLE donation_subscriptions
    ADD COLUMN IF NOT EXISTS gift_days_left INT DEFAULT NULL
        COMMENT 'gifts only: days still to come for a gift that has no dates yet';

ALTER TABLE patreon_members
    ADD COLUMN IF NOT EXISTS pledge_start BIGINT DEFAULT NULL
        COMMENT 'when Patreon says the present unbroken membership started',
    ADD COLUMN IF NOT EXISTS not_paying TINYINT(1) DEFAULT NULL
        COMMENT '1 = Patreon says it is a gifted membership or a free trial',
    ADD COLUMN IF NOT EXISTS ended_by_patreon TINYINT(1) DEFAULT NULL
        COMMENT '1 = Patreon itself said former_patron, 0 = our own guess or not ended';
