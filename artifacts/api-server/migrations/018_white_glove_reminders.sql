-- ─────────────────────────────────────────────────────────────────────────────
-- White Glove expiry reminders → WhatsApp.
--
-- Two automations, both keyed to a brand's CURRENT term (the max-expiry
-- WhiteGlovePurchase row; expiry is derived = createdAt + months):
--   A) "3 days before expiry" heads-up   → marker reminderSentAt
--   B) "on expiry" renew nudge            → marker expiredNoticeSentAt
--
-- One marker per automation per term. A renewal is a NEW purchase row with a
-- later expiry and both markers NULL, so it becomes newly eligible for its own
-- term — exactly one of each message per term.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/018_white_glove_reminders.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "WhiteGlovePurchase" ADD COLUMN IF NOT EXISTS "reminderSentAt"      timestamptz;
ALTER TABLE "WhiteGlovePurchase" ADD COLUMN IF NOT EXISTS "expiredNoticeSentAt" timestamptz;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "WhiteGlovePurchase" DROP COLUMN IF EXISTS "reminderSentAt";
-- ALTER TABLE "WhiteGlovePurchase" DROP COLUMN IF EXISTS "expiredNoticeSentAt";
