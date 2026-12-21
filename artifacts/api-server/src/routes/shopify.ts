import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import crypto from "crypto";
import { requireBrand } from "../middleware/requireBrand";
import { logger } from "../lib/logger";
import { encryptToken, isTokenEncryptionConfigured } from "../lib/shopifyCrypto";
import {
  isShopifyConfigured,
  normalizeShopDomain,
  buildInstallUrl,
  exchangeCodeForToken,
  verifyOAuthHmac,
  verifyWebhookHmac,
  registerWebhooks,
  shopifyScopes,
} from "../lib/shopify";

/**
 * Shopify integration — OAuth install/connect, disconnect, and inbound webhooks
 * (operational + GDPR mandatory).
 *
 * - Brand-authenticated endpoints (/shopify/connect, /disconnect, /status) use
 *   requireBrand. The OAuth /shopify/callback is a top-level browser redirect
 *   from Shopify, so it carries NO auth header — the brand is recovered from the
 *   signed install state, not from a session.
 * - Webhooks are public and HMAC-verified against req.rawBody (same mechanism as
 *   the Razorpay webhook). None live under /admin, so adminGuard passes them.
 *
 * Discount-code creation on deal activation is a separate build step; this file
 * is OAuth + webhooks only.
 */
const router: IRouter = Router();

const FRONTEND_BASE = (process.env["APP_BASE_URL"] ?? "https://collabry.co").replace(/\/$/, "");
const SHOPIFY_PAGE = `${FRONTEND_BASE}/home-brand/shopify`;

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
      "updatedAt"      timestamptz   NOT NULL DEFAULT NOW()
    )`);
  // Backfill for tables created before discountPercent existed.
  await pool.query(`ALTER TABLE "ShopifyConnection" ADD COLUMN IF NOT EXISTS "discountPercent" numeric(5,2) NOT NULL DEFAULT 10`);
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
  // Shopify-initiated installs (merchant installs from the App listing before
  // linking a Collabry brand). The encrypted token is parked here until a
  // logged-in brand claims it, at which point the row moves into ShopifyConnection.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "ShopifyPendingInstall" (
      id               text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "shopDomain"     text        NOT NULL UNIQUE,
      "accessTokenEnc" text        NOT NULL,
      scope            text,
      "installedAt"    timestamptz NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifycode_brand_code" ON "ShopifyDiscountCode" ("brandId", code)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_creator" ON "ShopifyAttributedOrder" ("creatorId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_deal" ON "ShopifyAttributedOrder" ("dealId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_shopifyorder_brand" ON "ShopifyAttributedOrder" ("brandId")`);
}

// ── In-memory OAuth state store (state → { brandId, expiresAt }) ──────────────
// Mirrors routes/instagram.ts. The install state binds the OAuth round-trip to
// the brand that started it, so the cookieless callback knows whom to connect.
// brandId is null for a Shopify-initiated install (started from the App listing,
// before any brand is linked) — the callback parks it as a pending install.
// NOTE: in-memory, so it does not survive a restart or span multiple instances;
// an interrupted install simply retries. (Fine for a single pm2 process.)

const installStates = new Map<string, { brandId: string | null; discountPercent: number; expiresAt: number }>();
const STATE_TTL = 10 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of installStates) if (v.expiresAt < now) installStates.delete(k);
}, 60_000);

// ── DB helpers ────────────────────────────────────────────────────────────────

async function getConnectionByBrand(brandId: string): Promise<any | null> {
  const r = await pool.query(
    `SELECT id, "brandId", "shopDomain", scope, "discountPercent", status, "installedAt", "updatedAt"
       FROM "ShopifyConnection" WHERE "brandId"=$1`,
    [brandId],
  );
  return r.rows[0] ?? null;
}

/** Clamp a discount percent to a sane 0–90 range (0 = tracking-only code, no
 *  discount), or null if unusable. */
function sanitizeDiscountPercent(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 100) / 100;
  if (r < 0 || r > 90) return null;
  return r;
}

async function getBrandIdByShop(shopDomain: string): Promise<string | null> {
  const r = await pool.query(
    `SELECT "brandId" FROM "ShopifyConnection" WHERE "shopDomain"=$1 AND status='ACTIVE'`,
    [shopDomain],
  );
  return r.rows[0]?.brandId ?? null;
}

// ── OAuth: status / connect / callback / disconnect ───────────────────────────

router.get("/shopify/status", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const conn = await getConnectionByBrand(brandId);
  res.json({
    configured: isShopifyConfigured(),
    connected: !!conn && conn.status === "ACTIVE",
    shopDomain: conn?.status === "ACTIVE" ? conn.shopDomain : null,
    scope: conn?.scope ?? null,
    discountPercent: conn ? Number(conn.discountPercent) : 10,
    installedAt: conn?.installedAt ?? null,
  });
});

// Update the per-brand discount percentage used for newly generated codes.
// Existing codes already on Shopify are not retroactively changed.
router.patch("/shopify/discount-percent", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const pct = sanitizeDiscountPercent((req.body as any)?.discountPercent);
  if (pct === null) { res.status(400).json({ error: "Enter a discount between 0 and 90 percent." }); return; }
  const r = await pool.query(
    `UPDATE "ShopifyConnection" SET "discountPercent"=$1, "updatedAt"=NOW() WHERE "brandId"=$2 RETURNING "discountPercent"`,
    [pct, brandId],
  );
  if (r.rowCount === 0) { res.status(404).json({ error: "No Shopify store connected." }); return; }
  res.json({ ok: true, discountPercent: Number(r.rows[0].discountPercent) });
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

router.get("/shopify/connect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  if (!isShopifyConfigured() || !isTokenEncryptionConfigured()) {
    res.status(503).json({ error: "Shopify is not configured on this server." });
    return;
  }
  const shop = normalizeShopDomain((req.query["shop"] as string) ?? "");
  if (!shop) {
    res.status(400).json({ error: "Enter a valid Shopify store domain (e.g. your-store.myshopify.com)." });
    return;
  }
  // Optional discount % chosen on the connect form; defaults to 10 if absent.
  const discountPercent = sanitizeDiscountPercent(req.query["discountPercent"]) ?? 10;
  const state = crypto.randomBytes(24).toString("hex");
  installStates.set(state, { brandId, discountPercent, expiresAt: Date.now() + STATE_TTL });
  res.json({ url: buildInstallUrl(shop, state) });
});

// Shopify-initiated install entry point. This is the app's "App URL": when a
// merchant installs (or opens) the app, Shopify loads this with a signed query
// (shop, hmac, …). We must IMMEDIATELY start OAuth here (not render a page), so
// the App Store "immediately authenticates after install" check passes. There is
// no brand bound yet — the state carries brandId=null and the callback parks the
// token as a pending install for a logged-in brand to claim afterwards.
router.get("/shopify/install", async (req: Request, res: Response): Promise<void> => {
  if (!isShopifyConfigured() || !isTokenEncryptionConfigured()) {
    res.status(503).send("Shopify is not configured on this server.");
    return;
  }
  const q = req.query as Record<string, string>;
  // Verify Shopify's signature on the request query before trusting `shop`.
  if (!verifyOAuthHmac(q)) {
    logger.warn({ shop: q["shop"] }, "Shopify install: HMAC check failed");
    res.status(400).send("Invalid request signature.");
    return;
  }
  const shop = normalizeShopDomain(q["shop"]);
  if (!shop) {
    res.status(400).send("Invalid shop domain.");
    return;
  }
  const state = crypto.randomBytes(24).toString("hex");
  installStates.set(state, { brandId: null, discountPercent: 10, expiresAt: Date.now() + STATE_TTL });
  res.redirect(buildInstallUrl(shop, state));
});

router.get("/shopify/callback", async (req: Request, res: Response): Promise<void> => {
  const q = req.query as Record<string, string>;
  const fail = (reason: string) => res.redirect(`${SHOPIFY_PAGE}?shopify=error&reason=${reason}`);

  // 1. Validate state (binds the install to the brand that started it).
  const stateEntry = q["state"] ? installStates.get(q["state"]) : undefined;
  if (!stateEntry || stateEntry.expiresAt < Date.now()) { logger.warn({ state: q["state"] }, "Shopify OAuth: invalid/expired state"); fail("invalid_state"); return; }
  installStates.delete(q["state"]);

  // 2. Validate shop + OAuth HMAC.
  const shop = normalizeShopDomain(q["shop"]);
  if (!shop) { fail("bad_shop"); return; }
  if (!verifyOAuthHmac(q)) { logger.warn({ shop }, "Shopify OAuth: HMAC check failed"); fail("bad_hmac"); return; }
  if (!q["code"]) { fail("no_code"); return; }

  try {
    // 3. Exchange code → offline token, store encrypted (upsert per brand).
    const { accessToken, scope } = await exchangeCodeForToken(shop, q["code"]);
    const tokenEnc = encryptToken(accessToken);

    // 3a. Shopify-initiated install (no brand bound yet): park the connection as
    // a pending install for a logged-in brand to claim on the Shopify page.
    if (!stateEntry.brandId) {
      await pool.query(
        `INSERT INTO "ShopifyPendingInstall" ("shopDomain","accessTokenEnc",scope,"installedAt")
         VALUES ($1,$2,$3,NOW())
         ON CONFLICT ("shopDomain") DO UPDATE
           SET "accessTokenEnc"=EXCLUDED."accessTokenEnc",
               scope=EXCLUDED.scope,
               "installedAt"=NOW()`,
        [shop, tokenEnc, scope || shopifyScopes()],
      );
      await registerWebhooks(shop, accessToken);
      res.redirect(`${SHOPIFY_PAGE}?shopify=pending&shop=${encodeURIComponent(shop)}`);
      return;
    }

    try {
      await pool.query(
        `INSERT INTO "ShopifyConnection" ("brandId","shopDomain","accessTokenEnc",scope,"discountPercent",status,"installedAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,'ACTIVE',NOW(),NOW())
         ON CONFLICT ("brandId") DO UPDATE
           SET "shopDomain"=EXCLUDED."shopDomain",
               "accessTokenEnc"=EXCLUDED."accessTokenEnc",
               scope=EXCLUDED.scope,
               "discountPercent"=EXCLUDED."discountPercent",
               status='ACTIVE',
               "updatedAt"=NOW()`,
        [stateEntry.brandId, shop, tokenEnc, scope || shopifyScopes(), stateEntry.discountPercent],
      );
    } catch (err: any) {
      // shopDomain is UNIQUE — a store already linked to a different brand.
      if (err?.code === "23505") { logger.warn({ shop, brandId: stateEntry.brandId }, "Shopify shop already linked to another brand"); fail("shop_taken"); return; }
      throw err;
    }

    // 4. Register operational webhooks (best-effort — never blocks the redirect).
    await registerWebhooks(shop, accessToken);

    res.redirect(`${SHOPIFY_PAGE}?shopify=connected`);
  } catch (err) {
    logger.error({ err, shop }, "Shopify OAuth callback failed");
    fail("exchange_failed");
  }
});

router.post("/shopify/disconnect", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  await pool.query(
    `UPDATE "ShopifyConnection" SET status='UNINSTALLED', "updatedAt"=NOW() WHERE "brandId"=$1`,
    [brandId],
  );
  res.json({ ok: true });
});

// Claim a Shopify-initiated install: a logged-in brand links a store that was
// installed from the App listing (parked in ShopifyPendingInstall) to itself,
// moving the encrypted token into ShopifyConnection.
router.post("/shopify/claim", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  if (!isShopifyConfigured() || !isTokenEncryptionConfigured()) {
    res.status(503).json({ error: "Shopify is not configured on this server." });
    return;
  }
  const shop = normalizeShopDomain((req.body as any)?.shop ?? (req.query["shop"] as string) ?? "");
  if (!shop) { res.status(400).json({ error: "Invalid Shopify store domain." }); return; }

  const pending = await pool.query(
    `SELECT "accessTokenEnc", scope FROM "ShopifyPendingInstall" WHERE "shopDomain"=$1`,
    [shop],
  );
  if (pending.rows.length === 0) {
    res.status(404).json({ error: "No pending Shopify install found for that store." });
    return;
  }
  const { accessTokenEnc, scope } = pending.rows[0];

  try {
    await pool.query(
      `INSERT INTO "ShopifyConnection" ("brandId","shopDomain","accessTokenEnc",scope,"discountPercent",status,"installedAt","updatedAt")
       VALUES ($1,$2,$3,$4,10,'ACTIVE',NOW(),NOW())
       ON CONFLICT ("brandId") DO UPDATE
         SET "shopDomain"=EXCLUDED."shopDomain",
             "accessTokenEnc"=EXCLUDED."accessTokenEnc",
             scope=EXCLUDED.scope,
             status='ACTIVE',
             "updatedAt"=NOW()`,
      [brandId, shop, accessTokenEnc, scope || shopifyScopes()],
    );
  } catch (err: any) {
    // shopDomain is UNIQUE — the store is already linked to a different brand.
    if (err?.code === "23505") {
      logger.warn({ shop, brandId }, "Shopify claim: shop already linked to another brand");
      res.status(409).json({ error: "That Shopify store is already connected to another Collabry account." });
      return;
    }
    throw err;
  }

  await pool.query(`DELETE FROM "ShopifyPendingInstall" WHERE "shopDomain"=$1`, [shop]);
  logger.info({ shop, brandId }, "Shopify pending install claimed by brand");
  res.json({ ok: true, shopDomain: shop });
});

// ── Webhooks (public, HMAC-verified against raw body) ─────────────────────────

/** Verify the webhook HMAC and return the (normalized) shop domain, or null
 *  after sending a 401. Every webhook handler starts with this. */
function verifiedShop(req: Request, res: Response): string | null {
  const rawBody = (req as any).rawBody as Buffer | undefined;
  const hmac = req.headers["x-shopify-hmac-sha256"] as string | undefined;
  if (!verifyWebhookHmac(rawBody, hmac)) {
    res.status(401).json({ error: "Invalid HMAC" });
    return null;
  }
  const shop = normalizeShopDomain(req.headers["x-shopify-shop-domain"] as string | undefined);
  if (!shop) {
    res.status(400).json({ error: "Missing shop domain" });
    return null;
  }
  return shop;
}

// orders/paid → attribute to a creator if the order used one of our codes.
router.post("/webhooks/shopify/orders", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  try {
    const brandId = await getBrandIdByShop(shop);
    if (!brandId) { res.json({ ok: true, ignored: "no_connection" }); return; }

    const order = req.body ?? {};
    const orderId = order.id != null ? String(order.id) : null;
    const usedCodes: string[] = Array.isArray(order.discount_codes)
      ? order.discount_codes.map((d: any) => String(d?.code ?? "")).filter(Boolean)
      : [];
    if (!orderId || usedCodes.length === 0) { res.json({ ok: true, ignored: "no_code" }); return; }

    // Match any used code to one of this brand's discount codes (case-insensitive).
    const match = await pool.query(
      `SELECT "creatorId", "dealId", code FROM "ShopifyDiscountCode"
        WHERE "brandId"=$1 AND status='ACTIVE' AND LOWER(code) = ANY($2::text[]) LIMIT 1`,
      [brandId, usedCodes.map((c) => c.toLowerCase())],
    );
    if (match.rows.length === 0) { res.json({ ok: true, ignored: "unmatched_code" }); return; }
    const { creatorId, dealId, code } = match.rows[0];

    const amount = Number(order.current_total_price ?? order.total_price ?? 0) || 0;
    await pool.query(
      `INSERT INTO "ShopifyAttributedOrder"
         ("shopDomain","orderId","brandId","creatorId","dealId",code,amount,currency,status,"orderedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PAID',$9)
       ON CONFLICT ("shopDomain","orderId") DO UPDATE
         SET amount=EXCLUDED.amount, currency=EXCLUDED.currency, status='PAID'`,
      [shop, orderId, brandId, creatorId, dealId, code, amount, order.currency ?? null, order.created_at ?? null],
    );
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err, shop }, "Shopify orders webhook failed");
    // 500 so Shopify RETRIES — the UNIQUE(shopDomain,orderId) upsert makes retries
    // idempotent, so retrying is safe and avoids losing attribution on a DB blip.
    res.status(500).json({ ok: false });
  }
});

// refunds/create → mark the attributed order refunded.
router.post("/webhooks/shopify/refunds", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  try {
    const orderId = req.body?.order_id != null ? String(req.body.order_id) : null;
    if (orderId) {
      await pool.query(
        `UPDATE "ShopifyAttributedOrder" SET status='REFUNDED' WHERE "shopDomain"=$1 AND "orderId"=$2`,
        [shop, orderId],
      );
    }
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err, shop }, "Shopify refunds webhook failed");
    // 500 → Shopify retries; the refund UPDATE is idempotent (re-marking REFUNDED).
    res.status(500).json({ ok: false });
  }
});

// app/uninstalled → the store revoked us; mark the connection inactive.
router.post("/webhooks/shopify/uninstalled", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  try {
    await pool.query(
      `UPDATE "ShopifyConnection" SET status='UNINSTALLED', "updatedAt"=NOW() WHERE "shopDomain"=$1`,
      [shop],
    );
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err, shop }, "Shopify uninstalled webhook failed");
    // 500 → Shopify retries; the status UPDATE is idempotent. Retrying keeps our
    // connection state accurate after a DB blip.
    res.status(500).json({ ok: false });
  }
});

// ── GDPR mandatory webhooks ───────────────────────────────────────────────────
// We store NO customer PII (only order totals, codes, and our own deal/creator
// ids), so the customer topics are acknowledged with nothing to return/erase.
// shop/redact purges everything we hold for that store.

router.post("/webhooks/shopify/customers/data_request", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  logger.info({ shop }, "Shopify customers/data_request — no customer PII stored");
  res.json({ ok: true });
});

router.post("/webhooks/shopify/customers/redact", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  logger.info({ shop }, "Shopify customers/redact — no customer PII stored");
  res.json({ ok: true });
});

router.post("/webhooks/shopify/shop/redact", async (req: Request, res: Response): Promise<void> => {
  const shop = verifiedShop(req, res);
  if (!shop) return;
  try {
    const brandId = await getBrandIdByShop(shop);
    await pool.query(`DELETE FROM "ShopifyAttributedOrder" WHERE "shopDomain"=$1`, [shop]);
    if (brandId) {
      await pool.query(`DELETE FROM "ShopifyDiscountCode" WHERE "brandId"=$1`, [brandId]);
    }
    await pool.query(`DELETE FROM "ShopifyConnection" WHERE "shopDomain"=$1`, [shop]);
    logger.info({ shop }, "Shopify shop/redact — purged store data");
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err, shop }, "Shopify shop/redact failed");
    // 500 → Shopify retries; the DELETEs are idempotent. Retrying matters here
    // for GDPR compliance (the purge must actually complete).
    res.status(500).json({ ok: false });
  }
});

export default router;
