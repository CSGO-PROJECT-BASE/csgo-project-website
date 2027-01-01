-- Makes the staff lists faster.

USE `csgo_project`;

-- Found during a broader index/query review beyond the item_instances issue
-- (sql/skins_database_indexes.sql, sql/exchange_database_indexes.sql) -
-- verified with EXPLAIN against the live DB (read-only, no schema touched)
-- on 2026-08-24, same methodology as those two files.
--
-- Both of the Admin page's two "browse everything, most recently first"
-- views load with no WHERE clause at all - server/lib/adminDb.js's
-- getAuditLog(status="all") and getTrades() both do:
--
--   SELECT ... FROM admin_audit_log a ... ORDER BY a.created_at DESC, a.audit_id DESC LIMIT 100;
--   -> table a: type=ALL, key=NULL, rows=2980, Extra="Using filesort"
--
--   SELECT ... FROM trade_history t ... ORDER BY t.created_at DESC LIMIT 100;
--   -> table t: type=ALL, key=NULL, rows=107, Extra="Using filesort"
--
-- i.e. both tables are fully scanned and sorted in memory on every default
-- page load of their respective tab, for the same reason item_instances was:
-- neither table has an index that starts with the column each query orders
-- by. Both tables are append-only logs (every admin action, every trade,
-- forever) with currently modest row counts (3053 / 107 at the time of
-- writing) - not an urgent problem today, admin-only traffic, but the same
-- shape of problem that will get slower every month rather than staying
-- fixed, same as the item_instances issue.
--
-- Note admin_audit_log ALREADY has ix_admin_audit_actor(actor_steam_id,
-- created_at) and ix_admin_audit_target(target_steam_id, created_at) - both
-- correctly used when the Audit Log tab's search box is filtering by actor/
-- target, just not for the unfiltered default view (created_at isn't the
-- leading column of either). This file adds one more index specifically for
-- that unfiltered case rather than replacing either existing one.
--
-- Same permission constraint as the other two index files in this
-- directory: requires an account with index-creation privilege. Verified
-- directly (SHOW GRANTS FOR CURRENT_USER()) that neither cs_website_ro nor
-- cs_website_write has it - cs_website_write's grants on these two tables
-- specifically are INSERT-only on admin_audit_log (write, but not
-- read-structure-altering) and no grant at all on trade_history.
CREATE INDEX `ix_admin_audit_log_created` ON `admin_audit_log` (`created_at`);
CREATE INDEX `ix_trade_history_created` ON `trade_history` (`created_at`);

-- To confirm afterward: re-run the two EXPLAINs above - both should show
-- type=range/index with the new key, `rows` close to the LIMIT (100) rather
-- than the full table, and ideally no "Using filesort" (DESC on an indexed
-- column can often be satisfied by reading the index backwards).
--
-- STATUS as of 2026-08-24: APPLIED, both indexes confirmed via SHOW INDEX.
-- admin_audit_log's default view now shows type=index,
-- key=ix_admin_audit_log_created, rows=100, no filesort - fully fixed, the
-- ~2980-row full scan is gone. trade_history's default view still shows
-- type=ALL - this is correct, expected MySQL behavior, not a problem: the
-- table only has 107 rows, and MySQL's optimizer reasonably prefers a full
-- scan over any index below a certain row-count threshold (index lookups
-- have their own overhead that isn't worth it yet at this size). The index
-- exists and MySQL will start using it automatically once the table grows
-- large enough for the cost calculation to favor it - nothing further to
-- do here, this is the database working as intended.
