-- ─────────────────────────────────────────────────────────────────────────────
-- Brand landing lead capture: logged-out visitors on the public /brand page drop
-- their WhatsApp number in an exit-intent popup. Leads flow into the admin
-- "Leads" section; a fire-and-forget AiSensy campaign messages the number.
--
-- Run this against the live database BEFORE deploying the API. Idempotent —
-- re-running it is safe.
--
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/021_brand_landing_leads.sql
--
-- DO NOT run `prisma db push`. Managed by raw SQL + this migration, like
-- AdLead (003), White Glove and Advertisement. The API degrades gracefully
-- until this is applied (lead reads return empty, submit returns a clean 503).
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

CREATE TABLE IF NOT EXISTS "Lead" (
  id                text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  phone             text        NOT NULL,                 -- normalized Indian mobile (10-digit)
  source            text        NOT NULL DEFAULT 'brand-landing-exit-intent',
  referrer          text,                                 -- document.referrer (truncated)
  utm               jsonb,                                -- {source,medium,campaign} when present
  status            text        NOT NULL DEFAULT 'NEW',   -- NEW | CONTACTED
  "whatsappSentAt"  timestamptz,                          -- set when the AiSensy send succeeds
  "submitCount"     integer     NOT NULL DEFAULT 1,       -- bumped on duplicate re-submit
  "createdAt"       timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt"       timestamptz NOT NULL DEFAULT NOW()
);

-- One row per phone — re-submits upsert (see leads.ts ON CONFLICT).
CREATE UNIQUE INDEX IF NOT EXISTS "Lead_phone_uniq" ON "Lead" (phone);
-- Admin lists newest-first.
CREATE INDEX IF NOT EXISTS "Lead_createdAt_idx" ON "Lead" ("createdAt" DESC);

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- DROP TABLE IF EXISTS "Lead";
