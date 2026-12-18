-- ─────────────────────────────────────────────────────────────────────────────
-- Brand-logo ticker.
--
-- A scrolling brand-logo marquee shown on the 3 public landing pages (main,
-- creator, brand). Logos are uploaded and reordered from the admin panel. Images
-- live in Linode object storage (public bucket, via POST /api/uploads/image) —
-- this table only holds the stored URLs + ordering, so it stays tiny.
--
-- Additive + idempotent. Run BEFORE deploying the API. DO NOT run `prisma db push`
-- — the live schema is managed by raw SQL + these migrations (schema.prisma is
-- stale).
--   psql "$DATABASE_URL" -f artifacts/api-server/migrations/024_brand_logos.sql
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

CREATE TABLE IF NOT EXISTS "BrandLogo" (
  id          text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "imageUrl"  text        NOT NULL,
  position    integer     NOT NULL DEFAULT 0,
  "altText"   text,
  "isActive"  boolean     NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt" timestamptz NOT NULL DEFAULT NOW()
);

-- Both the public ticker and the admin list read in admin-fixed order.
CREATE INDEX IF NOT EXISTS "idx_brandlogo_position" ON "BrandLogo" ("position");

COMMIT;

-- ── Rollback, if ever needed ────────────────────────────────────────────────
-- DROP TABLE IF EXISTS "BrandLogo";
