-- ─────────────────────────────────────────────────────────────────────────────
-- Deal Results → WhatsApp.
--
-- Admin enters a completed deal's verified views + amount spent; 7 days after
-- completion a background job WhatsApps the brand those numbers via AiSensy
-- (campaign "brand_after7days"). resultSent/resultSentAt are the once-only
-- send marker — values stay editable until resultSent flips true.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/017_deal_campaign_results.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "verifiedViews" integer;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "amountSpent"   integer;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "resultSent"    boolean NOT NULL DEFAULT false;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "resultSentAt"  timestamptz;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "verifiedViews";
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "amountSpent";
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "resultSent";
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "resultSentAt";
