import { pool } from "@workspace/db";
import { logger } from "../logger";
import { safeTick } from "../jobRunner";
import { isWooConfigured, wooApiFetch, wooConnFromRow, type WooConn } from "../woocommerce";

/**
 * WooCommerce order-attribution poller (mirrors jobs/shopifyOrderPoll.ts).
 *
 * Every 15 minutes, for each ACTIVE connection: pull orders modified since the
 * last poll, match any used coupon (case-insensitive) to one of the brand's
 * creator codes, and upsert a WooOrder (idempotent on storeUrl+orderId). Each
 * connection is isolated so one bad store never stops the others.
 */

const POLL_INTERVAL_MS = 15 * 60 * 1000;
const PAGE_SIZE = 100; // WooCommerce's maximum
const MAX_PAGES = 50; // hard bound on work per connection per tick
// WordPress compares modified_after in the site's own timezone in some versions
// and in UTC in others. Looking back further than the widest UTC offset (14h)
// means neither reading can skip an order; re-reading one is harmless.
const OVERLAP_MS = 15 * 60 * 60 * 1000;
// Only what attribution needs — keeps customer details out of the response.
const ORDER_FIELDS = "id,status,total,coupon_lines";

/**
 * Unlike Shopify, WooCommerce lists unpaid and abandoned orders too, so those must
 * not count as sales. Unknown statuses are treated as paid: shipping plugins add
 * their own for orders already past payment (e.g. "shipped", "delivered").
 */
export function wooOrderStatus(status: unknown): "PAID" | "REFUNDED" | "PENDING" | "CANCELLED" {
  switch (String(status ?? "").toLowerCase()) {
    case "refunded": return "REFUNDED";
    case "cancelled": case "failed": case "trash": return "CANCELLED";
    case "": case "pending": case "on-hold": case "checkout-draft": case "auto-draft": return "PENDING";
    default: return "PAID";
  }
}

async function pollConnection(conn: WooConn, brandId: string, lastPolledAt: Date | null): Promise<void> {
  const pollStartedAt = new Date();
  const advanceCursor = () =>
    pool.query(`UPDATE "WooConnection" SET "lastPolledAt"=$1 WHERE "brandId"=$2`, [pollStartedAt, brandId]);

  const codeRows = await pool.query(
    `SELECT id AS "dealId", "creatorId", "wooCode" AS code FROM "Deal" WHERE "brandId"=$1 AND "wooCode" IS NOT NULL`,
    [brandId],
  );
  if (codeRows.rows.length === 0) { await advanceCursor(); return; }
  const codeMap = new Map<string, { creatorId: string; dealId: string; code: string }>();
  for (const r of codeRows.rows) codeMap.set(String(r.code).toLowerCase(), r);

  const since = new Date((lastPolledAt ?? pollStartedAt).getTime() - OVERLAP_MS).toISOString();
  for (let page = 1; ; page++) {
    const res = await wooApiFetch(
      conn,
      `/orders?modified_after=${encodeURIComponent(since)}&per_page=${PAGE_SIZE}&page=${page}&_fields=${ORDER_FIELDS}`,
    );
    const orders: unknown = res.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(orders)) {
      logger.warn({ storeUrl: conn.storeUrl, status: res.status, page }, "WooCommerce order poll: fetch failed");
      return; // leave lastPolledAt unchanged so the next tick retries this window
    }

    for (const order of orders as any[]) {
      if (order?.id == null || !Array.isArray(order.coupon_lines)) continue;
      const matched = order.coupon_lines
        .map((l: any) => codeMap.get(String(l?.code ?? "").trim().toLowerCase()))
        .find(Boolean);
      if (!matched) continue;

      // Revenue is the order total. The coupon line's own discount value is not
      // used: it can be 0 since WooCommerce's 2024 coupon-line format change.
      await pool.query(
        `INSERT INTO "WooOrder" ("storeUrl","orderId",code,"creatorId","dealId",amount,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT ("storeUrl","orderId") DO UPDATE
           SET amount=EXCLUDED.amount, status=EXCLUDED.status`,
        [conn.storeUrl, String(order.id), matched.code, matched.creatorId, matched.dealId,
         Number(order.total) || 0, wooOrderStatus(order.status)],
      );
    }

    if (orders.length < PAGE_SIZE) break;
    if (page >= MAX_PAGES) {
      logger.warn({ storeUrl: conn.storeUrl, since, maxPages: MAX_PAGES }, "WooCommerce order poll: page limit reached, older orders in this window were skipped");
      break;
    }
  }

  await advanceCursor();
}

export async function runWooOrderPoll(): Promise<void> {
  if (!isWooConfigured()) return;
  const conns = await pool.query(
    `SELECT "brandId", "storeUrl", "consumerKeyEnc", "consumerSecretEnc", "lastPolledAt"
       FROM "WooConnection" WHERE status='ACTIVE'`,
  );
  for (const c of conns.rows) {
    try {
      const conn = wooConnFromRow(c);
      if (!conn) continue;
      await pollConnection(conn, c.brandId, c.lastPolledAt ? new Date(c.lastPolledAt) : null);
    } catch (err) {
      // Per-connection isolation — one bad store never blocks the others.
      logger.error({ err, storeUrl: c.storeUrl }, "WooCommerce order poll failed for connection");
    }
  }
}

export function startWooOrderPoll(): void {
  setInterval(() => safeTick("wooOrderPoll", runWooOrderPoll), POLL_INTERVAL_MS);
  // Kick once shortly after boot (not immediately — let tables settle).
  setTimeout(() => safeTick("wooOrderPoll", runWooOrderPoll), 60 * 1000);
}
