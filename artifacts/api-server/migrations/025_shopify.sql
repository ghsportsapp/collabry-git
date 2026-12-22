-- 025_shopify.sql — Shopify integration: per-brand store connection, per-deal
-- discount codes, and attributed orders.
--
-- Mirrored idempotently at boot by ensureShopifyTables() in routes/shopify.ts,
-- so this file documents the schema; the boot step is what actually runs on
-- deploy (same pattern as 024_brand_logos.sql / ensureBrandLogoTable).

BEGIN;

-- One connected Shopify store per brand. The access token is stored ENCRYPTED
-- (AES-256-GCM via lib/shopifyCrypto.ts) — never plaintext.
-- Custom-app CLIENT CREDENTIALS model: the brand pastes their custom app's
-- Client ID + Client secret. We mint short-lived (~24h) Admin API tokens via the
-- client_credentials grant and cache them here. The Client secret and the cached
-- token are stored ENCRYPTED (AES-256-GCM) — never plaintext. clientId is as-is.
CREATE TABLE IF NOT EXISTS "ShopifyConnection" (
  id               text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "brandId"        text        NOT NULL UNIQUE REFERENCES "Brand"(id),
  "shopDomain"     text        NOT NULL UNIQUE,            -- e.g. acme.myshopify.com
  "clientId"       text,                                  -- custom app Client ID (stored as-is)
  "clientSecretEnc" text,                                 -- iv:authTag:ciphertext (base64url parts)
  "accessTokenEnc" text,                                  -- cached minted Admin API token (encrypted)
  "tokenExpiresAt" timestamptz,                           -- cached token expiry (now + expires_in - 5m)
  scope            text,
  "discountPercent" numeric(5,2) NOT NULL DEFAULT 10,       -- legacy per-brand default (unused; coupon % is now per-collab)
  status           text        NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE | UNINSTALLED
  "installedAt"    timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt"      timestamptz NOT NULL DEFAULT NOW(),
  "lastPolledAt"   timestamptz                             -- order-poll cursor (updated_at_min)
);

-- Client-credentials columns (idempotent for stores created under the earlier
-- static-token model). accessTokenEnc becomes nullable (minted on demand).
ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "clientId" text;
ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "clientSecretEnc" text;
ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "tokenExpiresAt" timestamptz;
ALTER TABLE "ShopifyConnection" ALTER COLUMN "accessTokenEnc" DROP NOT NULL;

-- One discount code per deal, mapping the code a creator shares back to the
-- creator + brand for attribution.
CREATE TABLE IF NOT EXISTS "ShopifyDiscountCode" (
  id                  text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "brandId"           text        NOT NULL REFERENCES "Brand"(id),
  "dealId"            text        NOT NULL UNIQUE REFERENCES "Deal"(id),
  "creatorId"         text        NOT NULL REFERENCES "Creator"(id),
  code                text        NOT NULL,
  "shopifyDiscountId" text,                                -- Shopify GID, to edit/delete later
  status              text        NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | DISABLED | FAILED
  "createdAt"         timestamptz NOT NULL DEFAULT NOW(),
  UNIQUE ("brandId", code)
);

-- Orders attributed to a creator via their discount code. UNIQUE(shopDomain,
-- orderId) makes the order webhook idempotent against Shopify's retries.
CREATE TABLE IF NOT EXISTS "ShopifyAttributedOrder" (
  id            text          PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "shopDomain"  text          NOT NULL,
  "orderId"     text          NOT NULL,
  "brandId"     text          NOT NULL,
  "creatorId"   text,
  "dealId"      text,
  code          text,
  amount        numeric(12,2) NOT NULL,
  currency      text,
  status        text          NOT NULL DEFAULT 'PAID',     -- PAID | REFUNDED | PARTIALLY_REFUNDED
  "orderedAt"   timestamptz,
  "createdAt"   timestamptz   NOT NULL DEFAULT NOW(),
  UNIQUE ("shopDomain", "orderId")
);

-- Per-collab coupon percent. NULL = no coupon / untracked collab (video-only).
-- This is the Shopify coupon % and is DISTINCT from Deal."discountPercent", which
-- is the deal-pricing discount. Set on creation of the direct deal (snapshotted on
-- the round-1 DealRequest root), paid campaign, or barter campaign, and copied onto
-- each Deal so generateDiscountForDeal() can mint the creator's code on activation.
ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2);
ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2);
ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2);
ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2);

-- The OAuth/public-app model was abandoned (App Store policy 1.1.14); drop the
-- Shopify-initiated install staging table if an earlier build created it.
DROP TABLE IF EXISTS "ShopifyPendingInstall";

CREATE INDEX IF NOT EXISTS "idx_shopifycode_brand_code" ON "ShopifyDiscountCode" ("brandId", code);
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_creator"   ON "ShopifyAttributedOrder" ("creatorId");
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_deal"      ON "ShopifyAttributedOrder" ("dealId");
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_brand"     ON "ShopifyAttributedOrder" ("brandId");

COMMIT;
