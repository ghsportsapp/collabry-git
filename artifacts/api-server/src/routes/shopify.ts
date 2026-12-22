import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { requireBrand } from "../middleware/requireBrand";
import { logger } from "../lib/logger";
import { encryptToken, isTokenEncryptionConfigured } from "../lib/shopifyCrypto";
import {
  isShopifyConfigured,
  normalizeShopDomain,
  shopifyScopes,
  validateAdminToken,
  fetchGrantedScopes,
  missingRequiredScopes,
} from "../lib/shopify";

/**
 * Shopify integration — custom-app (merchant Admin API token) model.
 *
 * Each brand creates a custom app in their own Shopify admin, grants
 * read_orders + write_discounts, and pastes the Admin API token + store domain
 * here. Collabry uses the token to create per-creator coupon codes (on deal
 * activation) and to poll orders for attribution (lib/jobs/shopifyOrderPoll.ts).
 * No OAuth, no webhooks, no App Store.
 *
 * All endpoints are brand-authenticated (requireBrand). The token is encrypted
 * at rest (AES-256-GCM, lib/shopifyCrypto.ts) and never logged or returned.
 */
const router: IRouter = Router();

// ── Boot-time table creation (idempotent — mirrors migration 025) ─────────────

export async function ensureShopifyTables(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "ShopifyConnection" (
      id               text          PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "brandId"        text          NOT NULL UNIQUE REFERENCES "Brand"(id),
      "shopDomain"     text          NOT NULL UNIQUE,
      "accessTokenEnc" text          NOT NULL,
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

// ── Status / connect-token / attribution / disconnect ─────────────────────────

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

// Connect a store by pasting its Admin API token (custom app). We validate the
// token with a live Admin API call before storing it encrypted.
router.post("/shopify/connect-token", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  if (!isShopifyConfigured() || !isTokenEncryptionConfigured()) {
    res.status(503).json({ error: "Shopify is not configured on this server." });
    return;
  }
  const shop = normalizeShopDomain((req.body as any)?.shopDomain ?? "");
  const accessToken = typeof (req.body as any)?.accessToken === "string" ? (req.body as any).accessToken.trim() : "";
  if (!shop) {
    res.status(400).json({ error: "Enter a valid Shopify store domain (e.g. your-store.myshopify.com)." });
    return;
  }
  if (!accessToken) {
    res.status(400).json({ error: "Paste your Admin API access token." });
    return;
  }

  // Validate the token against Shopify before trusting it.
  const shopName = await validateAdminToken(shop, accessToken);
  if (!shopName) {
    res.status(400).json({
      error: "Couldn't connect. Make sure the token is correct and the app has read_orders + write_discounts, then try again.",
    });
    return;
  }

  // Require the token actually carry the scopes we need (read_orders +
  // write_discounts). Don't save a connection that can't poll orders or mint codes.
  const granted = await fetchGrantedScopes(shop, accessToken);
  if (granted === null) {
    res.status(400).json({
      error: "Couldn't verify the token's permissions. Make sure the app has read_orders + write_discounts, then try again.",
    });
    return;
  }
  const missing = missingRequiredScopes(granted);
  if (missing.length > 0) {
    const names = missing.join(" and ");
    const noun = missing.length > 1 ? "permissions" : "permission";
    res.status(400).json({
      error: `This token is missing the ${names} ${noun}. In your Shopify custom app, add ${missing.length > 1 ? "them" : "it"} under Admin API scopes, reinstall, copy the new token, and reconnect.`,
    });
    return;
  }

  const tokenEnc = encryptToken(accessToken);
  try {
    await pool.query(
      `INSERT INTO "ShopifyConnection" ("brandId","shopDomain","accessTokenEnc",scope,status,"installedAt","updatedAt","lastPolledAt")
       VALUES ($1,$2,$3,$4,'ACTIVE',NOW(),NOW(),NOW())
       ON CONFLICT ("brandId") DO UPDATE
         SET "shopDomain"=EXCLUDED."shopDomain",
             "accessTokenEnc"=EXCLUDED."accessTokenEnc",
             scope=EXCLUDED.scope,
             status='ACTIVE',
             "updatedAt"=NOW(),
             "lastPolledAt"=NOW()`,
      [brandId, shop, tokenEnc, shopifyScopes()],
    );
  } catch (err: any) {
    // shopDomain is UNIQUE — the store is already linked to a different brand.
    if (err?.code === "23505") {
      res.status(409).json({ error: "That Shopify store is already connected to another Collabry account." });
      return;
    }
    throw err;
  }
  logger.info({ brandId, shop }, "Shopify store connected via Admin API token");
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
