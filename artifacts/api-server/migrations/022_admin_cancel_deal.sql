-- ─────────────────────────────────────────────────────────────────────────────
-- Admin "cancel any deal": an admin can cancel ANY deal from the admin panel,
-- from any non-terminal / non-completed state, with a required free-text reason.
-- This is a STATUS-ONLY cancel — it does NOT move escrow or refund money; refunds
-- stay a separate admin action (the "Refund Brand" flow).
--
-- Adds two columns to "Deal":
--   cancelReason        — the admin's free-text reason (also shown in-app to both parties)
--   cancelledByAdminId  — which admin performed the cancel (audited alongside AdminActionLog)
--
-- Run this against the live database BEFORE deploying the API. Idempotent —
-- re-running it is safe. The API also applies these via idempotent boot ALTERs
-- (initDealColumns in index.ts), so it degrades gracefully until this is applied.
--
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/022_admin_cancel_deal.sql
--
-- DO NOT run `prisma db push`. Managed by raw SQL + this migration.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "cancelReason"       TEXT;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "cancelledByAdminId" UUID;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "cancelReason";
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "cancelledByAdminId";
