-- ─────────────────────────────────────────────────────────────────────────────
-- Creator invite log: records every admin bulk-invite WhatsApp send. Admins pick
-- ACTIVE creators, type a brand name + campaign name once, and fire an AiSensy
-- WhatsApp to each selected creator. One row per creator per send attempt.
--
-- creatorId is intentionally NOT foreign-keyed/cascaded — the log is history and
-- must survive creator deletion, so creatorName + instagramHandle are snapshotted
-- at send time. Grows unbounded (no retention policy).
--
-- Run this against the live database BEFORE deploying the API. Idempotent —
-- re-running it is safe. The API also creates it via a boot CREATE TABLE
-- IF NOT EXISTS (ensureCreatorInviteLogTable in index.ts), so it degrades
-- gracefully until this is applied.
--
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/023_creator_invite_log.sql
--
-- DO NOT run `prisma db push`. Managed by raw SQL + this migration.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

CREATE TABLE IF NOT EXISTS "CreatorInviteLog" (
  id                text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "creatorId"       text        NOT NULL,                 -- not FK-cascaded; history survives creator deletion
  "creatorName"     text,                                 -- snapshot at send time
  "instagramHandle" text,                                 -- snapshot, for readable history
  "brandName"       text        NOT NULL,                 -- free text, admin-typed
  "campaignName"    text        NOT NULL,                 -- free text, admin-typed
  "adminId"         text        NOT NULL,                 -- which admin sent
  status            text        NOT NULL,                 -- SENT | FAILED | SKIPPED_NO_PHONE
  "messageId"       text,                                 -- AiSensy submitted_message_id (SENT only)
  "errorText"       text,                                 -- FAILED only
  "createdAt"       timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "CreatorInviteLog_createdAt_idx" ON "CreatorInviteLog" ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "CreatorInviteLog_creatorId_idx" ON "CreatorInviteLog" ("creatorId");

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- DROP TABLE IF EXISTS "CreatorInviteLog";
