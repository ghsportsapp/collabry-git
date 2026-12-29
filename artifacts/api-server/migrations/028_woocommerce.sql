-- 028_woocommerce.sql — WooCommerce integration: per-brand store connection,
-- per-deal coupon codes, and attributed orders.
--
-- Mirrors the Shopify feature (025_shopify.sql) with simpler auth: a static
-- Consumer Key + Secret instead of minted tokens. Applied idempotently at boot by
-- ensureWooTables() in routes/woocommerce.ts, so this file documents the schema;
-- the boot step is what actually runs on deploy.

BEGIN;

-- Per-collab WooCommerce coupon percent. NULL = no coupon / untracked collab. Set
-- on creation of the direct deal (snapshotted on the round-1 DealRequest root),
-- paid campaign, or barter campaign, and copied onto each Deal so
-- generateWooCouponForDeal() can create the creator's coupon on activation.
ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2);
ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2);
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2);
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2);

-- The creator's coupon for this deal. Only set once WooCommerce has accepted the
-- coupon, so a non-null wooCode is always a live code.
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "wooCode" text;
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "wooCouponId" bigint;

-- One connected WooCommerce store per brand. Both keys are stored ENCRYPTED
-- (AES-256-GCM via lib/shopifyCrypto.ts) and cleared on disconnect.
CREATE TABLE IF NOT EXISTS "WooConnection" (
  id                  text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "brandId"           text        NOT NULL UNIQUE REFERENCES "Brand"(id),
  "storeUrl"          text        NOT NULL UNIQUE,           -- e.g. https://acme.com
  "consumerKeyEnc"    text,                                  -- iv:authTag:ciphertext
  "consumerSecretEnc" text,
  status              text        NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | DISCONNECTED
  "lastPolledAt"      timestamptz,                           -- order-poll cursor
  "createdAt"         timestamptz NOT NULL DEFAULT NOW()
);

-- Orders attributed to a creator via their coupon. UNIQUE(storeUrl, orderId)
-- makes re-polling idempotent. Only PAID counts as revenue.
CREATE TABLE IF NOT EXISTS "WooOrder" (
  id          text          PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "storeUrl"  text          NOT NULL,
  "orderId"   text          NOT NULL,
  code        text,
  "creatorId" text,
  "dealId"    text,
  amount      numeric(12,2) NOT NULL,
  status      text          NOT NULL DEFAULT 'PAID', -- PAID | REFUNDED | PENDING | CANCELLED
  "createdAt" timestamptz   NOT NULL DEFAULT NOW(),
  UNIQUE ("storeUrl", "orderId")
);

CREATE INDEX IF NOT EXISTS "idx_deal_woocode"     ON "Deal" ("brandId") WHERE "wooCode" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_wooorder_code"    ON "WooOrder" (code);
CREATE INDEX IF NOT EXISTS "idx_wooorder_creator" ON "WooOrder" ("creatorId");
CREATE INDEX IF NOT EXISTS "idx_wooorder_deal"    ON "WooOrder" ("dealId");

COMMIT;
