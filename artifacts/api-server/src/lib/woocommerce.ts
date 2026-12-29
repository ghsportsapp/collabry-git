// WooCommerce integration helpers.
//
// Mirrors lib/shopify.ts with simpler auth: the brand pastes a static REST API
// Consumer Key + Consumer Secret, sent as HTTP Basic auth over HTTPS. No OAuth,
// no token minting, no webhooks. We use the keys to create per-creator coupons
// and to poll orders for attribution (lib/jobs/wooOrderPoll.ts).

import crypto from "crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { decryptToken, isTokenEncryptionConfigured } from "./shopifyCrypto";
import { parseCouponPercent } from "./shopify";

const API_BASE = "/wp-json/wc/v3";
const REQUEST_TIMEOUT_MS = 30_000;

/** The keys are encrypted with the same key as the Shopify credentials. */
export function isWooConfigured(): boolean {
  return isTokenEncryptionConfigured();
}

// ── Store URL validation ─────────────────────────────────────────────────────

/**
 * Normalize brand input ("acme.com", "http://acme.com/", "https://acme.com/shop/wp-admin/")
 * to a canonical https URL without a trailing slash, or null if it isn't usable.
 * A sub-folder is kept, because WordPress can be installed in one.
 */
export function normalizeStoreUrl(input: string | null | undefined): string | null {
  const raw = input?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[") || isIP(host)) return null;
  const path = u.pathname.replace(/\/(wp-admin|wp-json|wp-login\.php)(\/.*)?$/i, "").replace(/\/+$/, "");
  return `https://${host}${path}`;
}

// Addresses the server must never call on a brand's behalf. Unlike Shopify, whose
// domain is fixed, a WooCommerce store can be any host, so a hostname pointing at
// our own network or a cloud metadata service has to be refused.
const PRIVATE_ADDRESSES = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) PRIVATE_ADDRESSES.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) PRIVATE_ADDRESSES.addSubnet(net, prefix, "ipv6");

export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  return PRIVATE_ADDRESSES.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

async function assertPublicHost(storeUrl: string): Promise<void> {
  const addresses = await lookup(new URL(storeUrl).hostname, { all: true });
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error("WooCommerce store host is not a public address");
  }
}

// ── Coupon percent parsing ───────────────────────────────────────────────────

/** Same rules as the Shopify coupon: blank → null, otherwise 1–90. */
export function parseWooPercent(v: unknown): { percent: number | null } | { error: string } {
  return parseCouponPercent(v);
}

// ── REST API ─────────────────────────────────────────────────────────────────

/** A brand's WooCommerce connection with its keys decrypted (in memory only). */
export interface WooConn {
  storeUrl: string;
  consumerKey: string;
  consumerSecret: string;
}

/** Decrypt a WooConnection row, or null if its keys were cleared. */
export function wooConnFromRow(row: {
  storeUrl: string; consumerKeyEnc: string | null; consumerSecretEnc: string | null;
}): WooConn | null {
  if (!row.consumerKeyEnc || !row.consumerSecretEnc) return null;
  return {
    storeUrl: row.storeUrl,
    consumerKey: decryptToken(row.consumerKeyEnc),
    consumerSecret: decryptToken(row.consumerSecretEnc),
  };
}

/**
 * REST fetch for a connection. `path` is version-relative, e.g. "/orders?per_page=1".
 * Redirects are not followed: they would drop the auth header or turn a POST into
 * a GET, and could lead to a host that assertPublicHost never checked.
 */
export async function wooApiFetch(conn: WooConn, path: string, init?: RequestInit): Promise<Response> {
  await assertPublicHost(conn.storeUrl);
  const auth = Buffer.from(`${conn.consumerKey}:${conn.consumerSecret}`).toString("base64");
  return fetch(`${conn.storeUrl}${API_BASE}${path}`, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(init?.headers ?? {}),
      Authorization: `Basic ${auth}`,
    },
  });
}

/** A connect failure whose message is written for the brand. */
export class WooConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WooConnectError";
  }
}

/**
 * Confirm the keys work: read one order, then check they can create coupons.
 * Throws WooConnectError otherwise.
 */
export async function validateConnection(
  storeUrl: string,
  consumerKey: string,
  consumerSecret: string,
): Promise<{ ok: true }> {
  let res: Response;
  const conn: WooConn = { storeUrl, consumerKey, consumerSecret };
  try {
    res = await wooApiFetch(conn, "/orders?per_page=1&_fields=id");
  } catch (err) {
    logger.warn({ storeUrl, reason: String((err as Error)?.message ?? err) }, "WooCommerce connect: store unreachable");
    throw new WooConnectError("Couldn't reach that store. Check the store URL and that the site works over https, then try again.");
  }
  if (res.status === 401 || res.status === 403) {
    throw new WooConnectError("Invalid WooCommerce API keys. Check the Consumer Key and Consumer Secret, and that the key has Read/Write permission, then try again.");
  }
  if (res.status >= 300 && res.status < 400) {
    const target = normalizeStoreUrl(res.headers.get("location"));
    const host = target ? new URL(target).hostname : null;
    throw new WooConnectError(
      host && host !== new URL(storeUrl).hostname
        ? `That URL redirects to ${host}. Enter that address as your store URL instead.`
        : "That store URL redirects somewhere else. Enter the exact address your store opens on.",
    );
  }
  if (res.status === 404) {
    throw new WooConnectError("WooCommerce's REST API wasn't found at that URL. Check the URL, and that WordPress permalinks are not set to \"Plain\".");
  }
  const body: unknown = res.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(body)) {
    logger.warn({ storeUrl, status: res.status }, "WooCommerce connect: unexpected response");
    throw new WooConnectError("That store didn't respond like a WooCommerce site. Check the store URL and try again.");
  }
  await assertWriteAccess(conn);
  return { ok: true };
}

const READ_ONLY_MESSAGE =
  "These API keys are Read-only. In WooCommerce → Settings → Advanced → REST API, create a key with Read/Write permission and reconnect.";

/** Status plus WooCommerce's error code and any created coupon id, if it sent JSON. */
async function postCoupon(conn: WooConn, body: object): Promise<{ status: number; code: string | null; id: number | null }> {
  const res = await wooApiFetch(conn, "/coupons", { method: "POST", body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as { code?: unknown; id?: unknown } | null;
  return {
    status: res.status,
    code: typeof json?.code === "string" ? json.code : null,
    id: res.ok && Number.isInteger(json?.id) ? (json!.id as number) : null,
  };
}

/** Reject on a 401/403, telling a WooCommerce permission error from a firewall block. */
function rejectIfDenied(r: { status: number; code: string | null }): void {
  if (r.status !== 401 && r.status !== 403) return;
  if (r.code) throw new WooConnectError(READ_ONLY_MESSAGE);
  throw new WooConnectError("Your store blocked Collabry from creating coupons. Check for a security plugin or firewall that restricts the REST API, then try again.");
}

/**
 * Check the keys can create coupons, without creating one.
 *
 * A coupon with no "code" can never be saved. WooCommerce checks the key's
 * permission before it validates the body, so Read-only keys get a 401/403 and
 * Read/Write keys get a 400 validation error. Any other answer is inconclusive
 * and falls back to a temporary coupon.
 */
async function assertWriteAccess(conn: WooConn): Promise<void> {
  const probe = await postCoupon(conn, {}).catch(() => null);
  if (probe) {
    rejectIfDenied(probe);
    if (probe.id !== null) { await removeTestCoupon(conn, probe.id, null); return; } // should never happen
    if (probe.status === 400 && probe.code) return;
  }
  logger.warn({ storeUrl: conn.storeUrl, status: probe?.status, code: probe?.code }, "WooCommerce write check inconclusive, trying a temporary coupon");
  await assertWriteAccessWithTestCoupon(conn);
}

/** Fallback: create a coupon and delete it straight away. */
async function assertWriteAccessWithTestCoupon(conn: WooConn): Promise<void> {
  const code = `collabry-test-${crypto.randomBytes(8).toString("hex")}`;
  // Worth nothing and already expired, so it is harmless while it exists.
  const created = await postCoupon(conn, {
    code, discount_type: "percent", amount: "0", date_expires: "2020-01-01T00:00:00",
    description: "Temporary Collabry connection check. Safe to delete.",
  }).catch(() => null);
  if (created) rejectIfDenied(created);
  // Clean up even when the reply was lost or unclear: the coupon may still exist.
  const existed = await removeTestCoupon(conn, created?.id ?? null, code);
  if (created?.id == null && !existed) {
    throw new WooConnectError("Couldn't confirm that these API keys can create coupons. Please try again.");
  }
}

/**
 * Delete a test coupon and confirm it is gone, looking it up by code if its id is
 * unknown. Returns whether there was one. If it can't be removed the connect fails
 * and names the coupon, so one is never left behind unnoticed.
 */
async function removeTestCoupon(conn: WooConn, id: number | null, code: string | null): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (id === null) {
        const found = await wooApiFetch(conn, `/coupons?code=${encodeURIComponent(code!)}&_fields=id`);
        const list: unknown = found.ok ? await found.json() : null;
        if (!Array.isArray(list)) continue;
        if (list.length === 0) return false;
        id = Number(list[0].id);
      }
      // Some hosts block the DELETE method; WordPress also accepts it as a POST.
      const res = attempt === 0
        ? await wooApiFetch(conn, `/coupons/${id}?force=true`, { method: "DELETE" })
        : await wooApiFetch(conn, `/coupons/${id}?force=true&_method=DELETE`, { method: "POST" });
      if (res.ok || (res.status === 404 && attempt > 0)) return true;
    } catch { /* retry */ }
  }
  logger.error({ storeUrl: conn.storeUrl, couponId: id, code }, "WooCommerce test coupon could not be removed");
  throw new WooConnectError(
    `Couldn't finish checking your API keys. If you see a coupon named "${code ?? `#${id}`}" in WooCommerce → Marketing → Coupons, delete it, then try again.`,
  );
}

// ── Coupon generation on deal activation ─────────────────────────────────────

/** Build a store-unique-ish code: cleaned handle + random suffix. */
function makeCode(handle: string | null | undefined): string {
  const base = (handle ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 12) || "CREATOR";
  return `${base}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

/**
 * Create a WooCommerce coupon for a freshly-activated deal and store it on the Deal.
 *
 * FIRE-AND-FORGET CONTRACT: this NEVER throws, so call sites invoke it un-awaited.
 * The deal has already committed; a store outage must not affect it.
 *
 * No-ops when: encryption isn't configured, the deal has no coupon percent, the
 * brand has no ACTIVE connection, or the deal already has a code. On failure the
 * Deal keeps wooCode NULL, so calling it again retries.
 */
export async function generateWooCouponForDeal(dealId: string): Promise<void> {
  try {
    if (!isWooConfigured()) return;

    const dealRow = await pool.query(
      `SELECT d."brandId", d."wooDiscountPercent" AS pct, d."wooCode", c."instagramHandle",
              w."storeUrl", w."consumerKeyEnc", w."consumerSecretEnc"
         FROM "Deal" d
         JOIN "Creator" c ON c.id = d."creatorId"
         JOIN "WooConnection" w ON w."brandId" = d."brandId" AND w.status='ACTIVE'
        WHERE d.id=$1`,
      [dealId],
    );
    const deal = dealRow.rows[0];
    if (!deal || deal.wooCode || deal.pct == null) return;
    const percent = Number(deal.pct);
    if (!Number.isFinite(percent) || percent < 1 || percent > 90) return;
    const conn = wooConnFromRow(deal);
    if (!conn) return;

    // Pick a code this brand isn't already using (retry a few times on clash).
    let code = "";
    for (let i = 0; i < 5; i++) {
      const candidate = makeCode(deal.instagramHandle);
      const clash = await pool.query(
        `SELECT 1 FROM "Deal" WHERE "brandId"=$1 AND LOWER("wooCode")=LOWER($2)`,
        [deal.brandId, candidate],
      );
      if (clash.rows.length === 0) { code = candidate; break; }
    }
    if (!code) { logger.warn({ dealId }, "WooCommerce coupon: no unique code after retries"); return; }

    const res = await wooApiFetch(conn, "/coupons", {
      method: "POST",
      body: JSON.stringify({
        code,
        discount_type: "percent",
        amount: String(percent), // the API's schema requires a string
        individual_use: true,
        description: `Collabry creator @${deal.instagramHandle} (deal ${dealId})`,
      }),
    });
    const text = await res.text().catch(() => "");
    let couponId: unknown = null;
    try { couponId = JSON.parse(text)?.id; } catch { /* not JSON — handled below */ }
    if (!res.ok || !couponId) {
      logger.warn({ dealId, storeUrl: conn.storeUrl, status: res.status, text: text.slice(0, 500) }, "WooCommerce coupon create failed");
      return;
    }

    await pool.query(
      `UPDATE "Deal" SET "wooCode"=$1, "wooCouponId"=$2 WHERE id=$3 AND "wooCode" IS NULL`,
      [code, couponId, dealId],
    );
    logger.info({ dealId, storeUrl: conn.storeUrl, code }, "WooCommerce coupon generated");
  } catch (err) {
    // Last-resort guard — the fire-and-forget contract must hold no matter what.
    logger.error({ err, dealId }, "WooCommerce coupon generation failed");
  }
}
