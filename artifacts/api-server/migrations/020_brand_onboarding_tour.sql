-- ─────────────────────────────────────────────────────────────────────────────
-- Brand first-time onboarding tour — show-once flag.
--
-- Brand."onboardingTourSeenAt": NULL = the brand has not yet seen (or skipped)
-- the onboarding product tour. The brand-home tour runs only while it is NULL,
-- and POST /api/brand/onboarding-tour/seen stamps it on finish OR skip.
--
-- BACKFILL: every brand that exists at deploy time is marked NOW() so the tour
-- only ever shows to brands who sign up AFTER this deploy (audience = new
-- signups only). Run this migration at deploy, BEFORE new signups accrue.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/020_brand_onboarding_tour.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "onboardingTourSeenAt" timestamptz;

-- One-time backfill: existing brands never see the tour.
UPDATE "Brand" SET "onboardingTourSeenAt" = NOW() WHERE "onboardingTourSeenAt" IS NULL;

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- ALTER TABLE "Brand" DROP COLUMN IF EXISTS "onboardingTourSeenAt";
