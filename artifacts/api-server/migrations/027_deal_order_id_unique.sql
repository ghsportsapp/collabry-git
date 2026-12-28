-- 027_deal_order_id_unique.sql — enforce uniqueness of Deal."orderId" (the
-- CLBdeal###### serial) at the database level, as a safety net behind the
-- pg_advisory_xact_lock('deal_order_seq') that now serializes allocation in
-- activateDirectDeal (dealsNegotiation.ts) and activateDealEscrow (campaigns.ts).
--
-- ⚠️ NOT wrapped in BEGIN/COMMIT: CREATE INDEX CONCURRENTLY cannot run inside a
-- transaction block. Run each statement directly (psql: do NOT use -1/--single-
-- transaction for this file).
--
-- ⚠️ RUN THE DUP-CHECK FIRST (below). If it returns ANY rows, prod already has
-- duplicate orderIds — SKIP the CREATE UNIQUE INDEX and rely on the advisory
-- lock alone (the app does not fail without this index; it is defense-in-depth).
-- Resolve the duplicates first, then apply the index in a later maintenance step.

-- ── STEP 1: dup-check (run on prod BEFORE creating the index) ──
-- Expect ZERO rows. Any row = an existing collision; do not create the index yet.
--   SELECT "orderId", COUNT(*) AS n
--     FROM "Deal"
--    WHERE "orderId" IS NOT NULL
--    GROUP BY "orderId"
--   HAVING COUNT(*) > 1
--    ORDER BY n DESC;

-- ── STEP 2: create the partial unique index (only if STEP 1 returned no rows) ──
-- CONCURRENTLY so it does not lock the Deal table against writes while building.
-- Partial (WHERE "orderId" IS NOT NULL) because PENDING_PAYMENT deals have no
-- orderId yet and must be allowed to share NULL.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "Deal_orderId_key"
  ON "Deal" ("orderId") WHERE "orderId" IS NOT NULL;
