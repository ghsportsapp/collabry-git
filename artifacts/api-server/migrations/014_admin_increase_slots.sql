-- ─────────────────────────────────────────────────────────────────────────────
-- Admin "Increase Campaign Slots".
--
-- Lets an admin raise a campaign's slotCount (paid + barter) on PENDING_APPROVAL,
-- CREDIT_HOLD, LIVE, HIDDEN or PAUSED campaigns. Increase-only, credit-neutral.
--
--   • creditSlotBasis — freezes the slot count the posting credits were committed
--     at. The three charge sites (paid approve, barter approve, credit-hold
--     activation) charge perSlot × COALESCE(creditSlotBasis, slotCount), so a
--     not-yet-charged campaign still charges its ORIGINAL committed slots and the
--     admin-added slots are free. NULL = never increased (charge uses live
--     slotCount, i.e. unchanged behaviour). LIVE campaigns are never re-charged.
--   • slotIncreasedBy / slotIncreasedAt — audit of the last admin increase.
--
-- Additive + idempotent. Run BEFORE deploying the API. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/014_admin_increase_slots.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "creditSlotBasis" integer;
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "slotIncreasedBy" text;
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "slotIncreasedAt" timestamptz;

ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "creditSlotBasis" integer;
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "slotIncreasedBy" text;
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "slotIncreasedAt" timestamptz;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Campaign"       DROP COLUMN IF EXISTS "creditSlotBasis";
-- ALTER TABLE "Campaign"       DROP COLUMN IF EXISTS "slotIncreasedBy";
-- ALTER TABLE "Campaign"       DROP COLUMN IF EXISTS "slotIncreasedAt";
-- ALTER TABLE "BarterCampaign" DROP COLUMN IF EXISTS "creditSlotBasis";
-- ALTER TABLE "BarterCampaign" DROP COLUMN IF EXISTS "slotIncreasedBy";
-- ALTER TABLE "BarterCampaign" DROP COLUMN IF EXISTS "slotIncreasedAt";
