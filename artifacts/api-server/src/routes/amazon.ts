import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { requireBrand } from "../middleware/requireBrand";
import { logger } from "../lib/logger";
import { amazonShortUrl, hashIp, isBotUserAgent } from "../lib/amazon";

/**
 * Amazon link/click tracking — the redirect + traffic surface.
 *
 * Mirrors routes/shopify.ts, but with click logging instead of order polling.
 * The brand sets a per-collab destination URL (see AmazonUrlField / amazonUrl on
 * DealRequest, Campaign, BarterCampaign, copied onto each Deal). When a deal goes
 * live, lib/amazon.generateAmazonLinkForDeal mints a short code on the Deal.
 *
 *  - GET /api/go/:code       public, no auth — log a click, 302 to the URL.
 *  - GET /api/amazon/traffic brand auth — per-creator click attribution.
 */
const router: IRouter = Router();

// ── Boot-time schema (idempotent — mirrors migration 026_amazon.sql) ──────────

export async function ensureAmazonTables(): Promise<void> {
  // Per-collab Amazon destination URL + per-deal short link code. amazonUrl is
  // set on the direct-deal root DealRequest, paid Campaign or BarterCampaign and
  // copied onto each Deal (exactly like shopifyDiscountPercent). amazonLinkCode
  // is the per-creator short code minted on activation.
  await pool.query(`ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "amazonUrl" text`);
  await pool.query(`ALTER TABLE "Deal"           ADD COLUMN IF NOT EXISTS "amazonLinkCode" text`);
  await pool.query(`ALTER TABLE "DealRequest"    ADD COLUMN IF NOT EXISTS "amazonUrl" text`);
  await pool.query(`ALTER TABLE "Campaign"       ADD COLUMN IF NOT EXISTS "amazonUrl" text`);
  await pool.query(`ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "amazonUrl" text`);
  // UNIQUE on the code (partial — many deals legitimately have no code / NULL).
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_deal_amazonlinkcode" ON "Deal" ("amazonLinkCode") WHERE "amazonLinkCode" IS NOT NULL`);
  // One row per tracked click. dealId/creatorId are denormalised (no FK) so the
  // redirect-time insert stays fast and side-effect-safe. ipHash is salted.
  await pool.query(`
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
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_amazonclick_linkcode" ON "AmazonClick" ("linkCode")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_amazonclick_deal"     ON "AmazonClick" ("dealId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_amazonclick_creator"  ON "AmazonClick" ("creatorId")`);
}

// ── Public redirect ────────────────────────────────────────────────────────────

/**
 * GET /api/go/:code — public, no auth. Look up the Deal by its link code; on a
 * hit, log a click (skipping obvious bots, hashing the IP) and 302 to the
 * destination; on a miss, 302 to the site. Never throws to the visitor — any
 * error falls through to a redirect home.
 */
router.get("/go/:code", async (req: Request, res: Response): Promise<void> => {
  const fallback = (process.env["APP_BASE_URL"] ?? "https://collabry.co").replace(/\/+$/, "");
  try {
    const code = String(req.params["code"] ?? "").trim();
    if (!code) { res.redirect(302, fallback); return; }

    const r = await pool.query(
      `SELECT id AS "dealId", "creatorId", "amazonUrl" FROM "Deal" WHERE "amazonLinkCode"=$1 LIMIT 1`,
      [code],
    );
    const deal = r.rows[0];
    if (!deal || !deal.amazonUrl) { res.redirect(302, fallback); return; }

    const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null;
    if (!isBotUserAgent(ua)) {
      const xff = req.headers["x-forwarded-for"];
      const ipRaw = (Array.isArray(xff) ? xff[0] : (xff ?? "")).split(",")[0]!.trim()
        || req.socket?.remoteAddress || "";
      const referrer = typeof req.headers["referer"] === "string" ? req.headers["referer"].slice(0, 1024) : null;
      try {
        await pool.query(
          `INSERT INTO "AmazonClick" ("linkCode","dealId","creatorId","ipHash","userAgent",referrer)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [code, deal.dealId, deal.creatorId ?? null, ipRaw ? hashIp(ipRaw) : null, ua ? ua.slice(0, 512) : null, referrer],
        );
      } catch (err) {
        // Logging a click must never block the redirect.
        logger.warn({ err, code }, "Amazon click log failed");
      }
    }

    res.redirect(302, deal.amazonUrl);
  } catch (err) {
    logger.warn({ err }, "Amazon /go redirect error");
    res.redirect(302, fallback);
  }
});

// ── Brand traffic dashboard ────────────────────────────────────────────────────

/**
 * GET /api/amazon/traffic (brand auth) — per-deal/creator click attribution for
 * the brand's deals that have a link, plus summary tiles. Mirrors the Shopify
 * /shopify/attribution shape (every generated link shows, even with zero clicks).
 */
router.get("/amazon/traffic", requireBrand, async (req: Request, res: Response): Promise<void> => {
  const brandId = (req as any).brandId as string;
  const r = await pool.query(
    `SELECT d.id AS "dealId", d."amazonLinkCode" AS code, d."creatorId",
            c."instagramHandle", c."fullName",
            COUNT(ac.id)                                                   AS "totalClicks",
            COUNT(DISTINCT ac."ipHash") FILTER (WHERE ac."ipHash" IS NOT NULL) AS "uniqueClicks",
            MAX(ac."clickedAt")                                            AS "lastClick"
       FROM "Deal" d
       LEFT JOIN "Creator" c ON c.id = d."creatorId"
       LEFT JOIN "AmazonClick" ac ON ac."dealId" = d.id
      WHERE d."brandId"=$1 AND d."amazonLinkCode" IS NOT NULL
      GROUP BY d.id, d."amazonLinkCode", d."creatorId", c."instagramHandle", c."fullName"
      ORDER BY "totalClicks" DESC`,
    [brandId],
  );
  const rows = r.rows.map((row: any) => ({
    dealId: row.dealId,
    code: row.code,
    linkUrl: amazonShortUrl(row.code),
    creatorId: row.creatorId,
    instagramHandle: row.instagramHandle ?? null,
    fullName: row.fullName ?? null,
    totalClicks: Number(row.totalClicks) || 0,
    uniqueClicks: Number(row.uniqueClicks) || 0,
    lastClick: row.lastClick ?? null,
  }));
  const summary = {
    totalClicks: rows.reduce((s, x) => s + x.totalClicks, 0),
    uniqueClicks: rows.reduce((s, x) => s + x.uniqueClicks, 0),
    activeLinks: rows.length,
  };
  res.json({ rows, summary });
});

export default router;
