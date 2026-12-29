import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { requireBrand } from "../middleware/requireBrand";
import { logger } from "../lib/logger";
import { encryptToken } from "../lib/shopifyCrypto";
import { isWooConfigured, normalizeStoreUrl, validateConnection, WooConnectError } from "../lib/woocommerce";

/**
 * WooCommerce integration (mirrors routes/shopify.ts).
 *
 * The brand pastes a REST API Consumer Key + Secret. Collabry uses them to create
 * per-creator coupons on deal activation and to poll orders for attribution
 * (lib/jobs/wooOrderPoll.ts). All endpoints are brand-authenticated. The keys are
 * encrypted at rest (AES-256-GCM) and never logged or returned.
 */
const router: IRouter = Router();

// ── Boot-time table creation (idempotent — mirrors migration 028) ─────────────

export async function ensureWooTables(): Promise<void> {
  // Columns first: deal and campaign inserts depend on them.
  await pool.query(`ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "wooDiscountPercent" numeric(5,2)`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "wooCode" text`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "wooCouponId" bigint`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "WooConnection" (
      id                  text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "brandId"           text        NOT NULL UNIQUE REFERENCES "Brand"(id),
      "storeUrl"          text        NOT NULL UNIQUE,
      "consumerKeyEnc"    text,
      "consumerSecretEnc" text,
      status              text        NOT NULL DEFAULT 'ACTIVE',
      "lastPolledAt"      timestamptz,
      "createdAt"         timestamptz NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "WooOrder" (
      id          text          PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "storeUrl"  text          NOT NULL,
      "orderId"   text          NOT NULL,
      code        text,
      "creatorId" text,
      "dealId"    text,
      amount      numeric(12,2) NOT NULL,
      status      text          NOT NULL DEFAULT 'PAID',
      "createdAt" timestamptz   NOT NULL DEFAULT NOW(),
      UNIQUE ("storeUrl", "orderId")
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_deal_woocode" ON "Deal" ("brandId") WHERE "wooCode" IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_wooorder_code" ON "WooOrder" (code)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_wooorder_creator" ON "WooOrder" ("creatorId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_wooorder_deal" ON "WooOrder" ("dealId")`);
}

// ── Status / connect / attribution / disconnect ──────────────────────────────

router.get("/woo/status", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const r = await pool.query(
    `SELECT "storeUrl", "createdAt" FROM "WooConnection" WHERE "brandId"=$1 AND status='ACTIVE'`,
    [brandId],
  );
  const conn = r.rows[0];
  res.json({
    configured: isWooConfigured(),
    connected: !!conn,
    storeUrl: conn?.storeUrl ?? null,
    createdAt: conn?.createdAt ?? null,
  });
});

router.post("/woo/connect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  if (!isWooConfigured()) {
    res.status(503).json({ error: "WooCommerce is not configured on this server." });
    return;
  }
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const storeUrl = normalizeStoreUrl(text(req.body?.storeUrl));
  const consumerKey = text(req.body?.consumerKey);
  const consumerSecret = text(req.body?.consumerSecret);
  if (!storeUrl) {
    res.status(400).json({ error: "Enter a valid store URL (e.g. https://your-store.com)." });
    return;
  }
  if (!consumerKey || !consumerSecret) {
    res.status(400).json({ error: "Enter your WooCommerce Consumer Key and Consumer Secret." });
    return;
  }

  try {
    await validateConnection(storeUrl, consumerKey, consumerSecret);
  } catch (err) {
    if (err instanceof WooConnectError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }

  try {
    await pool.query(
      `INSERT INTO "WooConnection" ("brandId","storeUrl","consumerKeyEnc","consumerSecretEnc",status,"lastPolledAt")
       VALUES ($1,$2,$3,$4,'ACTIVE',NOW())
       ON CONFLICT ("brandId") DO UPDATE
         SET "storeUrl"=EXCLUDED."storeUrl",
             "consumerKeyEnc"=EXCLUDED."consumerKeyEnc",
             "consumerSecretEnc"=EXCLUDED."consumerSecretEnc",
             status='ACTIVE',
             "lastPolledAt"=NOW()`,
      [brandId, storeUrl, encryptToken(consumerKey), encryptToken(consumerSecret)],
    );
  } catch (err: any) {
    // storeUrl is UNIQUE — the store is already linked to a different brand.
    if (err?.code === "23505") {
      res.status(409).json({ error: "That WooCommerce store is already connected to another Collabry account." });
      return;
    }
    throw err;
  }
  logger.info({ brandId, storeUrl }, "WooCommerce store connected");
  res.json({ ok: true, storeUrl });
});

// Sales per creator coupon. Codes with no sales still show. Only PAID orders count
// as revenue; refunded ones are counted separately, unpaid/cancelled not at all.
router.get("/woo/attribution", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const r = await pool.query(
    `SELECT d.id AS "dealId", d."wooCode" AS code, d."creatorId", c."instagramHandle", c."fullName",
            COUNT(o.id) FILTER (WHERE o.status='PAID')                AS orders,
            COALESCE(SUM(o.amount) FILTER (WHERE o.status='PAID'), 0) AS revenue,
            COUNT(o.id) FILTER (WHERE o.status='REFUNDED')            AS "refundedOrders"
       FROM "Deal" d
       LEFT JOIN "Creator" c ON c.id = d."creatorId"
       LEFT JOIN "WooOrder" o ON o."dealId" = d.id
      WHERE d."brandId"=$1 AND d."wooCode" IS NOT NULL
      GROUP BY d.id, d."wooCode", d."creatorId", c."instagramHandle", c."fullName"
      ORDER BY revenue DESC`,
    [brandId],
  );
  const rows = r.rows.map((row: any) => ({
    dealId: row.dealId as string,
    code: row.code as string,
    creatorId: row.creatorId as string,
    instagramHandle: (row.instagramHandle ?? null) as string | null,
    fullName: (row.fullName ?? null) as string | null,
    orders: Number(row.orders) || 0,
    revenue: Number(row.revenue) || 0,
    refundedOrders: Number(row.refundedOrders) || 0,
  }));
  res.json({
    rows,
    summary: {
      totalRevenue: rows.reduce((s, x) => s + x.revenue, 0),
      totalOrders: rows.reduce((s, x) => s + x.orders, 0),
      codeCount: rows.length,
      refundedOrders: rows.reduce((s, x) => s + x.refundedOrders, 0),
    },
  });
});

// The keys are cleared, not just deactivated: they never expire, so there is no
// reason to keep a working credential for a store the brand has disconnected.
router.post("/woo/disconnect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  await pool.query(
    `UPDATE "WooConnection" SET status='DISCONNECTED', "consumerKeyEnc"=NULL, "consumerSecretEnc"=NULL WHERE "brandId"=$1`,
    [brandId],
  );
  res.json({ ok: true });
});

export default router;
