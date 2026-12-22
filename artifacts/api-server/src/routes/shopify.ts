import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { requireBrand } from "../middleware/requireBrand";
import { logger } from "../lib/logger";
import { encryptToken, isTokenEncryptionConfigured } from "../lib/shopifyCrypto";
import {
  isShopifyConfigured,
  normalizeShopDomain,
  shopifyScopes,
  validateConnection,
  ShopifyConnectError,
} from "../lib/shopify";

/**
 * Shopify integration — custom-app CLIENT CREDENTIALS model.
 *
 * Each brand creates a custom app in their own Shopify org and pastes its
 * Client ID + Client secret here. Collabry mints short-lived Admin API tokens
 * server-side (client_credentials grant) to create per-creator coupon codes (on
 * deal activation) and poll orders for attribution (lib/jobs/shopifyOrderPoll.ts).
 * No OAuth redirect/callback, no webhooks, no App Store.
 *
 * All endpoints are brand-authenticated (requireBrand). The Client secret and
 * minted tokens are encrypted at rest (AES-256-GCM) and never logged or returned.
 */
const router: IRouter = Router();

// ── Boot-time table creation (idempotent — mirrors migration 025) ─────────────

export async function ensureShopifyTables(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "ShopifyConnection" (
      id               text          PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "brandId"        text          NOT NULL UNIQUE REFERENCES "Brand"(id),
      "shopDomain"     text          NOT NULL UNIQUE,
      "clientId"       text,
      "clientSecretEnc" text,
      "accessTokenEnc" text,
      "tokenExpiresAt" timestamptz,
      scope            text,
      "discountPercent" numeric(5,2) NOT NULL DEFAULT 10,
      status           text          NOT NULL DEFAULT 'ACTIVE',
      "installedAt"    timestamptz   NOT NULL DEFAULT NOW(),
      "updatedAt"      timestamptz   NOT NULL DEFAULT NOW(),
      "lastPolledAt"   timestamptz
    )`);
  // Columns added after the table first shipped.
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "discountPercent" numeric(5,2) NOT NULL DEFAULT 10`);
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "lastPolledAt" timestamptz`);
  // Client-credentials model: app Client ID + encrypted Client secret, plus the
  // cached minted Admin API token and its expiry. accessTokenEnc is now nullable
  // (minted on demand) — drop the legacy NOT NULL from the static-token model.
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "clientId" text`);
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "clientSecretEnc" text`);
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "tokenExpiresAt" timestamptz`);
  await pool.query(`ALTER TABLE "ShopifyConnection" ALTER COLUMN "accessTokenEnc" DROP NOT NULL`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "ShopifyDiscountCode" (
      id                  text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "brandId"           text        NOT NULL REFERENCES "Brand"(id),
      "dealId"            text        NOT NULL UNIQUE REFERENCES "Deal"(id),
      "creatorId"         text        NOT NULL REFERENCES "Creator"(id),
      code                text        NOT NULL,
      "shopifyDiscountId" text,
      status              text        NOT NULL DEFAULT 'ACTIVE',
      "createdAt"         timestamptz NOT NULL DEFAULT NOW(),
      UNIQUE ("brandId", code)
    )`);
  await pool.query(`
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
      status        text          NOT NULL DEFAULT 'PAID',
      "orderedAt"   timestamptz,
      "createdAt"   timestamptz   NOT NULL DEFAULT NOW(),
      UNIQUE ("shopDomain", "orderId")
    )`);
  // Per-collab coupon percent. NULL = no coupon / untracked collab. This is the
  // Shopify coupon % and is distinct from Deal."discountPercent" (deal pricing).
  await pool.query(`ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "shopifyDiscountPercent" numeric(5,2)`);
  // OAuth/public-app model abandoned — drop the Shopify-initiated install table.
  await pool.query(`DROP TABLE IF EXISTS "ShopifyPendingInstall"`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifycode_brand_code" ON "ShopifyDiscountCode" ("brandId", code)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_creator" ON "ShopifyAttributedOrder" ("creatorId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_deal" ON "ShopifyAttributedOrder" ("dealId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_brand" ON "ShopifyAttributedOrder" ("brandId")`);
}

// ── DB helpers ────────────────────────────────────────────────────────────────

async function getConnectionByBrand(brandId: string): Promise<any | null> {
  const r = await pool.query(
    `SELECT id, "brandId", "shopDomain", scope, status, "installedAt", "updatedAt"
       FROM "ShopifyConnection" WHERE "brandId"=$1`,
    [brandId],
  );
  return r.rows[0] ?? null;
}

// ── Status / connect / attribution / disconnect ──────────────────────────────

router.get("/shopify/status", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const conn = await getConnectionByBrand(brandId);
  res.json({
    configured: isShopifyConfigured(),
    connected: !!conn && conn.status === "ACTIVE",
    shopDomain: conn?.status === "ACTIVE" ? conn.shopDomain : null,
    scope: conn?.scope ?? null,
    installedAt: conn?.installedAt ?? null,
  });
});

// Connect a store with its custom app's Client ID + Client secret. We validate
// the credentials by minting a token, checking Protected Customer Data access and
// the required Admin API scopes, then store the (encrypted) secret + cached token.
router.post("/shopify/connect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  if (!isShopifyConfigured() || !isTokenEncryptionConfigured()) {
    res.status(503).json({ error: "Shopify is not configured on this server." });
    return;
  }
  const shop = normalizeShopDomain((req.body as any)?.shopDomain ?? "");
  const clientId = typeof (req.body as any)?.clientId === "string" ? (req.body as any).clientId.trim() : "";
  const clientSecret = typeof (req.body as any)?.clientSecret === "string" ? (req.body as any).clientSecret.trim() : "";
  if (!shop) {
    res.status(400).json({ error: "Enter a valid Shopify store domain (e.g. your-store.myshopify.com)." });
    return;
  }
  if (!clientId || !clientSecret) {
    res.status(400).json({ error: "Enter your Shopify app's Client ID and Client secret." });
    return;
  }

  // Validate: mint a token, check PCD access + required scopes.
  let minted: { token: string; expiresAt: Date; scope: string };
  try {
    minted = await validateConnection(shop, clientId, clientSecret);
  } catch (err: any) {
    if (err instanceof ShopifyConnectError) {
      if (err.code === "PCD_NOT_ENABLED") {
        res.status(400).json({ error: "Enable Protected customer data access (Level 1) in your Shopify Dev Dashboard → Settings → Access requests, then reconnect." });
        return;
      }
      if (err.code === "MISSING_SCOPES") {
        const names = err.missing.join(" and ");
        const noun = err.missing.length > 1 ? "scopes" : "scope";
        res.status(400).json({ error: `Your app is missing the ${names} Admin API ${noun}. Add ${err.missing.length > 1 ? "them" : "it"} to the app version, Release, reinstall, then reconnect.` });
        return;
      }
      // SCOPES_UNKNOWN
      res.status(400).json({ error: "Couldn't verify the app's Admin API scopes. Please try again." });
      return;
    }
    // Mint failure (invalid_client, shop_not_permitted, wrong domain, etc.).
    logger.warn({ brandId, shop, reason: String(err?.message ?? err) }, "Shopify connect validation failed");
    res.status(400).json({ error: "Couldn't connect to Shopify. Check your Client ID, Client secret and store domain, then try again." });
    return;
  }

  const clientSecretEnc = encryptToken(clientSecret);
  const tokenEnc = encryptToken(minted.token);
  try {
    await pool.query(
      `INSERT INTO "ShopifyConnection"
         ("brandId","shopDomain","clientId","clientSecretEnc","accessTokenEnc","tokenExpiresAt",scope,status,"installedAt","updatedAt","lastPolledAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',NOW(),NOW(),NOW())
       ON CONFLICT ("brandId") DO UPDATE
         SET "shopDomain"=EXCLUDED."shopDomain",
             "clientId"=EXCLUDED."clientId",
             "clientSecretEnc"=EXCLUDED."clientSecretEnc",
             "accessTokenEnc"=EXCLUDED."accessTokenEnc",
             "tokenExpiresAt"=EXCLUDED."tokenExpiresAt",
             scope=EXCLUDED.scope,
             status='ACTIVE',
             "updatedAt"=NOW(),
             "lastPolledAt"=NOW()`,
      [brandId, shop, clientId, clientSecretEnc, tokenEnc, minted.expiresAt, minted.scope || shopifyScopes()],
    );
  } catch (err: any) {
    // shopDomain is UNIQUE — the store is already linked to a different brand.
    if (err?.code === "23505") {
      res.status(409).json({ error: "That Shopify store is already connected to another Collabry account." });
      return;
    }
    throw err;
  }
  logger.info({ brandId, shop }, "Shopify store connected via client credentials");
  res.json({ ok: true, shopDomain: shop });
});

// Per-deal/creator sales attribution for the brand dashboard. Lists every
// generated code (so codes with zero sales still show) with its order count and
// revenue; refunded orders are counted separately, not in revenue.
router.get("/shopify/attribution", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const r = await pool.query(
    `SELECT dc."dealId", dc.code, dc."creatorId", dc.status AS "codeStatus",
            c."instagramHandle", c."fullName",
            COUNT(o.id) FILTER (WHERE o.status='PAID')                 AS orders,
            COALESCE(SUM(o.amount) FILTER (WHERE o.status='PAID'), 0)  AS revenue,
            COUNT(o.id) FILTER (WHERE o.status='REFUNDED')             AS "refundedOrders"
       FROM "ShopifyDiscountCode" dc
       LEFT JOIN "Creator" c ON c.id = dc."creatorId"
       LEFT JOIN "ShopifyAttributedOrder" o ON o."dealId"=dc."dealId" AND o."brandId"=dc."brandId"
      WHERE dc."brandId"=$1
      GROUP BY dc."dealId", dc.code, dc."creatorId", dc.status, c."instagramHandle", c."fullName"
      ORDER BY revenue DESC`,
    [brandId],
  );
  const rows = r.rows.map((row: any) => ({
    dealId: row.dealId,
    code: row.code,
    creatorId: row.creatorId,
    instagramHandle: row.instagramHandle ?? null,
    fullName: row.fullName ?? null,
    codeStatus: row.codeStatus,
    orders: Number(row.orders) || 0,
    revenue: Number(row.revenue) || 0,
    refundedOrders: Number(row.refundedOrders) || 0,
  }));
  const summary = {
    totalRevenue: rows.reduce((s, x) => s + x.revenue, 0),
    totalOrders: rows.reduce((s, x) => s + x.orders, 0),
    codeCount: rows.length,
  };
  res.json({ rows, summary });
});

router.post("/shopify/disconnect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  await pool.query(
    `UPDATE "ShopifyConnection" SET status='UNINSTALLED', "updatedAt"=NOW() WHERE "brandId"=$1`,
    [brandId],
  );
  res.json({ ok: true });
});

export default router;
