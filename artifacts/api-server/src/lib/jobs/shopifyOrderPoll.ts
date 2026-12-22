import { pool } from "@workspace/db";
import { logger } from "../logger";
import { safeTick } from "../jobRunner";
import { isShopifyConfigured, adminApiFetch, type ShopifyConn } from "../shopify";

/**
 * Shopify order-attribution poller (custom-app model, replaces webhooks).
 *
 * Every 15 minutes, for each ACTIVE connection: pull orders updated since the
 * connection's lastPolledAt, match any used discount code (case-insensitive) to
 * one of the brand's ACTIVE ShopifyDiscountCode rows, and upsert a
 * ShopifyAttributedOrder (idempotent on shopDomain+orderId). Refunded orders are
 * marked REFUNDED. Each connection is isolated in its own try/catch so one bad
 * store (revoked token, network blip) never stops the others, and the tick never
 * throws (safeTick swallows anything that escapes).
 */

const POLL_INTERVAL_MS = 15 * 60 * 1000;
const PAGE_SIZE = 250;
const MAX_PAGES = 20; // hard bound on work per connection per tick
// First poll after connecting looks back this far so recently-placed orders aren't missed.
const INITIAL_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

const ORDER_FIELDS = "id,current_total_price,total_price,currency,discount_codes,created_at,financial_status";

/** Extract the page_info cursor from a Shopify Link header's rel="next", if any. */
function nextPageInfo(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="?next"?/);
    if (m && m[1]) {
      try { return new URL(m[1]).searchParams.get("page_info"); } catch { return null; }
    }
  }
  return null;
}

async function pollConnection(conn: ShopifyConn, lastPolledAt: Date | null): Promise<void> {
  const pollStartedAt = new Date();
  const sinceIso = new Date(
    lastPolledAt ? lastPolledAt.getTime() : Date.now() - INITIAL_LOOKBACK_MS,
  ).toISOString();

  // Load this brand's ACTIVE codes once (case-insensitive lookup map).
  const codeRows = await pool.query(
    `SELECT code, "creatorId", "dealId" FROM "ShopifyDiscountCode" WHERE "brandId"=$1 AND status='ACTIVE'`,
    [conn.brandId],
  );
  if (codeRows.rows.length === 0) {
    // Nothing to attribute yet — still advance the cursor so we don't rescan.
    await pool.query(`UPDATE "ShopifyConnection" SET "lastPolledAt"=$1 WHERE "brandId"=$2`, [pollStartedAt, conn.brandId]);
    return;
  }
  const codeMap = new Map<string, { creatorId: string; dealId: string; code: string }>();
  for (const r of codeRows.rows) {
    codeMap.set(String(r.code).toLowerCase(), { creatorId: r.creatorId, dealId: r.dealId, code: r.code });
  }

  let path = `orders.json?status=any&limit=${PAGE_SIZE}&updated_at_min=${encodeURIComponent(sinceIso)}&fields=${ORDER_FIELDS}`;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await adminApiFetch(conn, path);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      logger.warn({ shop: conn.shopDomain, status: res.status, text }, "Shopify order poll: fetch failed");
      return; // leave lastPolledAt unchanged so the next tick retries this window
    }
    const body = (await res.json().catch(() => null)) as any;
    const orders: any[] = Array.isArray(body?.orders) ? body.orders : [];

    for (const order of orders) {
      const orderId = order?.id != null ? String(order.id) : null;
      if (!orderId) continue;
      const usedCodes: string[] = Array.isArray(order.discount_codes)
        ? order.discount_codes.map((d: any) => String(d?.code ?? "").toLowerCase()).filter(Boolean)
        : [];
      if (usedCodes.length === 0) continue;

      let matched: { creatorId: string; dealId: string; code: string } | undefined;
      for (const c of usedCodes) { const hit = codeMap.get(c); if (hit) { matched = hit; break; } }
      if (!matched) continue;

      const amount = Number(order.current_total_price ?? order.total_price ?? 0) || 0;
      const status = String(order.financial_status ?? "").toLowerCase() === "refunded" ? "REFUNDED" : "PAID";
      await pool.query(
        `INSERT INTO "ShopifyAttributedOrder"
           ("shopDomain","orderId","brandId","creatorId","dealId",code,amount,currency,status,"orderedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT ("shopDomain","orderId") DO UPDATE
           SET amount=EXCLUDED.amount, currency=EXCLUDED.currency, status=EXCLUDED.status`,
        [conn.shopDomain, orderId, conn.brandId, matched.creatorId, matched.dealId, matched.code,
         amount, order.currency ?? null, status, order.created_at ?? null],
      );
    }

    const next = nextPageInfo(res.headers.get("link"));
    if (!next) break;
    path = `orders.json?limit=${PAGE_SIZE}&page_info=${encodeURIComponent(next)}`;
  }

  await pool.query(`UPDATE "ShopifyConnection" SET "lastPolledAt"=$1 WHERE "brandId"=$2`, [pollStartedAt, conn.brandId]);
}

export async function runShopifyOrderPoll(): Promise<void> {
  if (!isShopifyConfigured()) return;
  const conns = await pool.query(
    `SELECT "brandId", "shopDomain", "clientId", "clientSecretEnc", "accessTokenEnc", "tokenExpiresAt", "lastPolledAt"
       FROM "ShopifyConnection" WHERE status='ACTIVE'`,
  );
  for (const c of conns.rows) {
    if (!c.clientId || !c.clientSecretEnc) continue; // legacy/incomplete — awaits reconnect
    try {
      const conn: ShopifyConn = {
        brandId: c.brandId,
        shopDomain: c.shopDomain,
        clientId: c.clientId,
        clientSecretEnc: c.clientSecretEnc,
        accessTokenEnc: c.accessTokenEnc ?? null,
        tokenExpiresAt: c.tokenExpiresAt ? new Date(c.tokenExpiresAt) : null,
      };
      await pollConnection(conn, c.lastPolledAt ? new Date(c.lastPolledAt) : null);
    } catch (err) {
      // Per-connection isolation — one bad store never blocks the others.
      logger.error({ err, shop: c.shopDomain }, "Shopify order poll failed for connection");
    }
  }
}

export function startShopifyOrderPoll(): void {
  setInterval(() => safeTick("shopifyOrderPoll", runShopifyOrderPoll), POLL_INTERVAL_MS);
  // Kick once shortly after boot (not immediately — let tables settle).
  setTimeout(() => safeTick("shopifyOrderPoll", runShopifyOrderPoll), 60 * 1000);
}
