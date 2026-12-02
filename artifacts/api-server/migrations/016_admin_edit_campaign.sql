-- ─────────────────────────────────────────────────────────────────────────────
-- Admin "Edit Campaign Details" — audit columns.
--
-- Records who last edited a campaign/barter campaign via the admin edit endpoint
-- and when. Purely additive audit; no behaviour depends on these columns.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/016_admin_edit_campaign.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "lastEditedBy" text;
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "lastEditedAt" timestamptz;

ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "lastEditedBy" text;
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "lastEditedAt" timestamptz;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Campaign"       DROP COLUMN IF EXISTS "lastEditedBy";
-- ALTER TABLE "Campaign"       DROP COLUMN IF EXISTS "lastEditedAt";
-- ALTER TABLE "BarterCampaign" DROP COLUMN IF EXISTS "lastEditedBy";
-- ALTER TABLE "BarterCampaign" DROP COLUMN IF EXISTS "lastEditedAt";
