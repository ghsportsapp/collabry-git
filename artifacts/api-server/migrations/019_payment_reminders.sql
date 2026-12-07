-- ─────────────────────────────────────────────────────────────────────────────
-- Brand payment-window reminders → WhatsApp.
--
-- While a deal is still PENDING_PAYMENT (brand hasn't paid), two one-off nudges
-- fire during the payment window, anchored to Deal."createdAt" (window start):
--   • Day 3 → campaign 3day_reminder_pending_payment → marker paymentReminder3SentAt
--   • Day 5 → campaign 5day_reminder_pending_payment → marker paymentReminder5SentAt
--
-- One marker per reminder per deal. A marker is stamped only on a confirmed
-- AiSensy success, so a failed/undialable/disabled send leaves it NULL and the
-- next hourly sweep retries (while still in window). Covers BOTH direct and
-- campaign deals; barter never enters PENDING_PAYMENT.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/019_payment_reminders.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "paymentReminder3SentAt" timestamptz;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "paymentReminder5SentAt" timestamptz;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "paymentReminder3SentAt";
-- ALTER TABLE "Deal" DROP COLUMN IF EXISTS "paymentReminder5SentAt";
