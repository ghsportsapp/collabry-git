-- 026_amazon.sql — Amazon link/click tracking: per-collab destination URL,
-- per-deal short link codes, and logged clicks.
--
-- Mirrors the Shopify feature (025_shopify.sql) but with redirect links + click
-- logging instead of coupons + order polling. Applied idempotently at boot by
-- ensureAmazonTables() in routes/amazon.ts, so this file documents the schema;
-- the boot step is what actually runs on deploy.

BEGIN;

-- Per-collab Amazon destination URL. NULL = no link / untracked collab. Set on
-- creation of the direct deal (snapshotted on the round-1 DealRequest root),
-- paid campaign, or barter campaign, and copied onto each Deal so
-- generateAmazonLinkForDeal() can mint the creator's short code on activation.
-- amazonLinkCode is the per-creator short code (unique), shared as /go/<code>.
ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "amazonUrl" text;
ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "amazonLinkCode" text;
ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "amazonUrl" text;
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "amazonUrl" text;
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "amazonUrl" text;

-- Unique per-deal link code (partial — most deals have no code / NULL).
CREATE UNIQUE INDEX IF NOT EXISTS "idx_deal_amazonlinkcode"
  ON "Deal" ("amazonLinkCode") WHERE "amazonLinkCode" IS NOT NULL;

-- One row per tracked click. dealId/creatorId are denormalised (no FK) so the
-- redirect-time insert stays fast and side-effect-safe. ipHash is a salted
-- one-way hash (never the raw IP), used for unique-click counting.
CREATE TABLE IF NOT EXISTS "AmazonClick" (
  id          text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "linkCode"  text        NOT NULL,
  "dealId"    text,
  "creatorId" text,
  "clickedAt" timestamptz NOT NULL DEFAULT NOW(),
  "ipHash"    text,
  "userAgent" text,
  referrer    text,
  country     text
);

CREATE INDEX IF NOT EXISTS "idx_amazonclick_linkcode" ON "AmazonClick" ("linkCode");
CREATE INDEX IF NOT EXISTS "idx_amazonclick_deal"     ON "AmazonClick" ("dealId");
CREATE INDEX IF NOT EXISTS "idx_amazonclick_creator"  ON "AmazonClick" ("creatorId");

COMMIT;
