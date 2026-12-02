-- ─────────────────────────────────────────────────────────────────────────────
-- Campaign deal-flow fixes.
--
--   • Seed campaign_confirmation_hours = 72 — the creator's window to confirm a
--     campaign/barter selection (was a hardcoded 48h). Read via getCfg with a 72
--     fallback, so this seed only makes it visible/editable; it never overwrites a
--     value an admin has already set (ON CONFLICT DO NOTHING).
--   • Bump the direct-deal response window max_deal_finalize_days to 3 days (72h).
--     The stored value wins over code defaults, so this UPDATE is what actually
--     changes live behaviour for existing installs.
--
-- Additive + idempotent. Run anytime. DO NOT run `prisma db push`.
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/015_campaign_deal_flow.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

-- Campaign/barter confirmation window (hours). Keep an admin-set value if present.
INSERT INTO "PlatformConfig" (id, key, value, description, "updatedAt")
VALUES (gen_random_uuid(), 'campaign_confirmation_hours', '72',
        'Hours a creator has to confirm a campaign/barter selection before it expires and the slot re-opens', NOW())
ON CONFLICT (key) DO NOTHING;

-- Direct-deal response/negotiation-round window: 2 days (48h) → 3 days (72h).
-- Upsert so a missing row is created and an existing "2" is overwritten — the
-- stored value wins over the code default, so this is what changes live behaviour.
INSERT INTO "PlatformConfig" (id, key, value, description, "updatedAt")
VALUES (gen_random_uuid(), 'max_deal_finalize_days', '3', '', NOW())
ON CONFLICT (key) DO UPDATE SET value='3', "updatedAt"=NOW();

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- DELETE FROM "PlatformConfig" WHERE key='campaign_confirmation_hours';
-- UPDATE "PlatformConfig" SET value='2', "updatedAt"=NOW() WHERE key='max_deal_finalize_days';
