-- 025_shopify.sql — Shopify integration: per-brand store connection, per-deal
-- discount codes, and attributed orders.
--
-- Mirrored idempotently at boot by ensureShopifyTables() in routes/shopify.ts,
-- so this file documents the schema; the boot step is what actually runs on
-- deploy (same pattern as 024_brand_logos.sql / ensureBrandLogoTable).

BEGIN;

-- One connected Shopify store per brand. The access token is stored ENCRYPTED
-- (AES-256-GCM via lib/shopifyCrypto.ts) — never plaintext.
CREATE TABLE IF NOT EXISTS "ShopifyConnection" (
  id               text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "brandId"        text        NOT NULL UNIQUE REFERENCES "Brand"(id),
  "shopDomain"     text        NOT NULL UNIQUE,            -- e.g. acme.myshopify.com
  "accessTokenEnc" text         NOT NULL,                  -- iv:authTag:ciphertext (base64url parts)
  scope            text,
  "discountPercent" numeric(5,2) NOT NULL DEFAULT 10,       -- % off the generated codes grant
  status           text        NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE | UNINSTALLED
  "installedAt"    timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt"      timestamptz NOT NULL DEFAULT NOW()
);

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

-- Shopify-initiated installs: a merchant who installs from the App listing before
-- linking a Collabry brand. The encrypted offline token is parked here until a
-- logged-in brand claims it, at which point the row is moved into ShopifyConnection.
CREATE TABLE IF NOT EXISTS "ShopifyPendingInstall" (
  id               text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "shopDomain"     text        NOT NULL UNIQUE,            -- e.g. acme.myshopify.com
  "accessTokenEnc" text        NOT NULL,                  -- iv:authTag:ciphertext (base64url parts)
  scope            text,
  "installedAt"    timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "idx_shopifycode_brand_code" ON "ShopifyDiscountCode" ("brandId", code);
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_creator"   ON "ShopifyAttributedOrder" ("creatorId");
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_deal"      ON "ShopifyAttributedOrder" ("dealId");
CREATE INDEX IF NOT EXISTS "idx_shopifyorder_brand"     ON "ShopifyAttributedOrder" ("brandId");

COMMIT;
