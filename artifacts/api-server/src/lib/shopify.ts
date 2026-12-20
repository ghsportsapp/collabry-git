// Shopify integration helpers — hand-rolled with fetch + node crypto to match
// the codebase style (OAuth mirrors routes/instagram.ts; webhook HMAC mirrors
// the Razorpay webhook in routes/brandSearch.ts).
//
// Scope of this module: configuration, OAuth (install URL + code exchange),
// the two HMAC verifications (OAuth callback query vs. webhook raw body), a thin
// Admin API fetch wrapper, and operational webhook registration. Discount-code
// creation lives with the deal-activation hook (a later build step).

import crypto from "crypto";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { decryptToken } from "./shopifyCrypto";

const DEFAULT_API_VERSION = "2025-01";
const DEFAULT_SCOPES = "write_discounts,read_discounts,read_orders";

// ── Configuration ──────────────────────────────────────────────────────────

export function shopifyApiKey(): string | undefined {
  return process.env["SHOPIFY_API_KEY"];
}
export function shopifyApiSecret(): string | undefined {
  return process.env["SHOPIFY_API_SECRET"];
}
export function shopifyScopes(): string {
  return process.env["SHOPIFY_SCOPES"]?.trim() || DEFAULT_SCOPES;
}
export function shopifyApiVersion(): string {
  return process.env["SHOPIFY_API_VERSION"]?.trim() || DEFAULT_API_VERSION;
}
export function shopifyRedirectUri(): string {
  return (
    process.env["SHOPIFY_REDIRECT_URI"]?.trim() ||
    "https://api.collabry.co/api/shopify/callback"
  );
}

/** Public API origin (for building webhook callback URLs) — derived from the
 *  redirect URI so there's one source of truth for the host. */
export function apiBaseUrl(): string {
  try {
    return new URL(shopifyRedirectUri()).origin;
  } catch {
    return "https://api.collabry.co";
  }
}

/** True only when both API credentials and the token-encryption key are set. */
export function isShopifyConfigured(): boolean {
  return !!shopifyApiKey() && !!shopifyApiSecret();
}

// ── Shop-domain validation ───────────────────────────────────────────────────

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/**
 * Normalize user input ("acme", "acme.myshopify.com", "https://acme.myshopify.com/")
 * to the canonical `acme.myshopify.com`, or null if it isn't a valid shop. This
 * is security-relevant: the value is interpolated into Admin API URLs, so it must
 * be a strict myshopify.com subdomain.
 */
export function normalizeShopDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!s.includes(".")) s = `${s}.myshopify.com`;
  return SHOP_RE.test(s) ? s : null;
}

// ── OAuth ────────────────────────────────────────────────────────────────────

export function buildInstallUrl(shop: string, state: string): string {
  const params = new URLSearchParams({
    client_id: shopifyApiKey() ?? "",
    scope: shopifyScopes(),
    redirect_uri: shopifyRedirectUri(),
    state,
  });
  return `https://${shop}/admin/oauth/authorize?${params}`;
}

/** Exchange an OAuth code for an offline access token. Throws on failure. */
export async function exchangeCodeForToken(
  shop: string,
  code: string,
): Promise<{ accessToken: string; scope: string }> {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: shopifyApiKey(),
      client_secret: shopifyApiSecret(),
      code,
    }),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`Shopify token exchange failed (${res.status}): ${text}`);
  const body = JSON.parse(text) as { access_token?: string; scope?: string };
  if (!body.access_token) throw new Error("Shopify token exchange returned no access_token");
  return { accessToken: body.access_token, scope: body.scope ?? "" };
}

/**
 * Verify the HMAC on an OAuth callback (and other query-param-signed requests).
 * Shopify signs the query string with the app secret: drop `hmac`/`signature`,
 * sort the rest, join as `key=value&…`, HMAC-SHA256 hex. Timing-safe compare.
 */
export function verifyOAuthHmac(query: Record<string, unknown>): boolean {
  const secret = shopifyApiSecret();
  if (!secret) return false;
  const hmac = typeof query["hmac"] === "string" ? (query["hmac"] as string) : "";
  if (!hmac) return false;

  const message = Object.keys(query)
    .filter((k) => k !== "hmac" && k !== "signature")
    .sort()
    .map((k) => `${k}=${Array.isArray(query[k]) ? (query[k] as string[]).join(",") : String(query[k])}`)
    .join("&");

  const expected = crypto.createHmac("sha256", secret).update(message).digest("hex");
  return timingSafeEqualHex(expected, hmac);
}

/**
 * Verify a webhook's HMAC: base64 HMAC-SHA256 of the RAW request body with the
 * app secret, compared against the X-Shopify-Hmac-Sha256 header. Uses req.rawBody
 * (captured globally in app.ts), exactly like the Razorpay webhook.
 */
export function verifyWebhookHmac(rawBody: Buffer | undefined, hmacHeader: string | undefined): boolean {
  const secret = shopifyApiSecret();
  if (!secret || !rawBody || !hmacHeader) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(hmacHeader);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  try {
    const ab = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

// ── Admin API ────────────────────────────────────────────────────────────────

/** Thin Admin REST fetch. `path` is version-relative, e.g. "webhooks.json". */
export async function adminApiFetch(
  shop: string,
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return fetch(`https://${shop}/admin/api/${shopifyApiVersion()}/${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Shopify-Access-Token": accessToken,
      ...(init?.headers ?? {}),
    },
  });
}

/**
 * Register the operational webhooks after install: orders/paid, refunds/create,
 * app/uninstalled. (The three GDPR mandatory topics are configured in the Partner
 * Dashboard, not via the API, so they're intentionally not registered here.)
 * Best-effort: logs failures per topic but never throws, so a webhook hiccup
 * can't fail the OAuth callback.
 */
export async function registerWebhooks(shop: string, accessToken: string): Promise<void> {
  const base = apiBaseUrl();
  const topics: Array<{ topic: string; address: string }> = [
    { topic: "orders/paid", address: `${base}/api/webhooks/shopify/orders` },
    { topic: "refunds/create", address: `${base}/api/webhooks/shopify/refunds` },
    { topic: "app/uninstalled", address: `${base}/api/webhooks/shopify/uninstalled` },
  ];

  for (const { topic, address } of topics) {
    try {
      const res = await adminApiFetch(shop, accessToken, "webhooks.json", {
        method: "POST",
        body: JSON.stringify({ webhook: { topic, address, format: "json" } }),
      });
      if (!res.ok && res.status !== 422) {
        // 422 = already registered for this address; treat as success.
        const text = await res.text().catch(() => "");
        logger.warn({ shop, topic, status: res.status, text }, "Shopify webhook registration failed");
      }
    } catch (err) {
      logger.warn({ err, shop, topic }, "Shopify webhook registration threw");
    }
  }
}

// ── Discount-code generation on deal activation ───────────────────────────────

/** Percentage off the code grants. Brand-agnostic default, env-overridable. */
function defaultDiscountPercent(): number {
  const n = Number(process.env["SHOPIFY_DEFAULT_DISCOUNT_PERCENT"]);
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : 10;
}

/** Build a store-unique-ish code: cleaned handle + random suffix. */
function makeCode(handle: string | null | undefined): string {
  const base = (handle ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 12) || "CREATOR";
  return `${base}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

/**
 * Generate a Shopify discount code for a freshly-activated deal and record it.
 *
 * FIRE-AND-FORGET CONTRACT: this NEVER throws — every failure path is caught and
 * logged internally — so call sites can invoke it un-awaited (`void generate…`).
 * A Shopify outage, a missing connection, or a DB error here must never block,
 * roll back, or crash deal activation, which has already committed by this point.
 *
 * No-ops when: Shopify isn't configured, the brand has no ACTIVE connection, or
 * the deal already has a code (idempotent — safe if an activation double-fires).
 */
export async function generateDiscountForDeal(dealId: string): Promise<void> {
  try {
    if (!isShopifyConfigured()) return;

    const existing = await pool.query(`SELECT 1 FROM "ShopifyDiscountCode" WHERE "dealId"=$1`, [dealId]);
    if (existing.rows.length > 0) return;

    const dealRow = await pool.query(
      `SELECT d."brandId", d."creatorId", c."instagramHandle"
         FROM "Deal" d JOIN "Creator" c ON c.id = d."creatorId" WHERE d.id=$1`,
      [dealId],
    );
    if (dealRow.rows.length === 0) return;
    const { brandId, creatorId, instagramHandle } = dealRow.rows[0];

    const connRow = await pool.query(
      `SELECT "shopDomain", "accessTokenEnc", "discountPercent" FROM "ShopifyConnection" WHERE "brandId"=$1 AND status='ACTIVE'`,
      [brandId],
    );
    if (connRow.rows.length === 0) return; // brand has no connected store — skip
    const shop = connRow.rows[0].shopDomain as string;
    const token = decryptToken(connRow.rows[0].accessTokenEnc as string);
    // Per-brand discount %, set on the connect page; fall back to the env default.
    // 0 is allowed (tracking-only code, no discount); fall back only when unset/NaN.
    const pct = Number(connRow.rows[0].discountPercent);
    const percent = Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : defaultDiscountPercent();

    // Pick a code not already used by this brand (retry a few times on clash).
    let code = "";
    for (let i = 0; i < 5; i++) {
      const candidate = makeCode(instagramHandle);
      const clash = await pool.query(
        `SELECT 1 FROM "ShopifyDiscountCode" WHERE "brandId"=$1 AND LOWER(code)=LOWER($2)`,
        [brandId, candidate],
      );
      if (clash.rows.length === 0) { code = candidate; break; }
    }
    if (!code) { logger.warn({ dealId }, "Shopify discount: no unique code after retries"); return; }

    // Create the discount via Admin GraphQL (discountCodeBasicCreate).
    const mutation = `mutation($basicCodeDiscount: DiscountCodeBasicInput!) {
      discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
        codeDiscountNode { id }
        userErrors { field message }
      }
    }`;
    const variables = {
      basicCodeDiscount: {
        title: `Collabry creator @${instagramHandle} (deal ${dealId})`,
        code,
        startsAt: new Date().toISOString(),
        customerSelection: { all: true },
        customerGets: { value: { percentage: percent / 100 }, items: { all: true } },
        appliesOncePerCustomer: false,
      },
    };

    let discountId: string | null = null;
    let failed = false;
    try {
      const res = await adminApiFetch(shop, token, "graphql.json", {
        method: "POST",
        body: JSON.stringify({ query: mutation, variables }),
      });
      const text = await res.text().catch(() => "");
      if (!res.ok) {
        failed = true;
        logger.warn({ dealId, shop, status: res.status, text }, "Shopify discount create HTTP error");
      } else {
        const body = JSON.parse(text) as any;
        const result = body?.data?.discountCodeBasicCreate;
        const errs = result?.userErrors ?? [];
        if (errs.length > 0) { failed = true; logger.warn({ dealId, shop, errs }, "Shopify discount userErrors"); }
        discountId = result?.codeDiscountNode?.id ?? null;
        if (!discountId) failed = true;
      }
    } catch (err) {
      failed = true;
      logger.warn({ err, dealId, shop }, "Shopify discount create threw");
    }

    // Record the outcome. FAILED rows stay visible for debugging/retry and are
    // excluded from attribution matching (the orders webhook filters ACTIVE).
    await pool.query(
      `INSERT INTO "ShopifyDiscountCode" ("brandId","dealId","creatorId",code,"shopifyDiscountId",status)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT ("dealId") DO NOTHING`,
      [brandId, dealId, creatorId, code, discountId, failed ? "FAILED" : "ACTIVE"],
    );
    logger.info({ dealId, shop, code, status: failed ? "FAILED" : "ACTIVE" }, "Shopify discount generated");
  } catch (err) {
    // Last-resort guard — the fire-and-forget contract must hold no matter what.
    logger.error({ err, dealId }, "Shopify discount generation failed");
  }
}
