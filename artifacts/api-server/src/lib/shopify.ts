// Shopify integration helpers — custom-app (merchant Admin API token) model.
//
// Each brand creates a custom app inside their own Shopify admin, grants
// read_orders + write_discounts, and pastes the Admin API access token + store
// domain into Collabry. We use that token to create per-creator coupon codes and
// to poll orders for attribution. There is NO OAuth, no public app, no webhooks.
//
// Scope of this module: configuration, shop-domain validation, a thin Admin API
// fetch wrapper, token validation, coupon-percent parsing, and per-deal discount
// code creation. Order polling lives in lib/jobs/shopifyOrderPoll.ts.

import crypto from "crypto";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { decryptToken, isTokenEncryptionConfigured } from "./shopifyCrypto";

const DEFAULT_API_VERSION = "2025-01";
// The custom app must be configured (in the merchant's Shopify admin) with these
// Admin API scopes. Stored on the connection for reference/display only.
const REQUIRED_SCOPES = "read_orders,write_discounts";

// ── Configuration ──────────────────────────────────────────────────────────

export function shopifyScopes(): string {
  return process.env["SHOPIFY_SCOPES"]?.trim() || REQUIRED_SCOPES;
}
export function shopifyApiVersion(): string {
  return process.env["SHOPIFY_API_VERSION"]?.trim() || DEFAULT_API_VERSION;
}

/**
 * The only server-side requirement for the custom-app model is the at-rest token
 * encryption key (SHOPIFY_TOKEN_ENC_KEY) — the per-brand token supplies all the
 * Shopify credentials. So "configured" simply means we can encrypt/decrypt tokens.
 */
export function isShopifyConfigured(): boolean {
  return isTokenEncryptionConfigured();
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

// ── Coupon percent parsing ─────────────────────────────────────────────────

/**
 * Parse the optional per-collab coupon percent from brand input.
 * - blank / null / undefined  → { percent: null }  (no coupon, untracked collab)
 * - a number in 1–90          → { percent: rounded }
 * - anything else             → { error }
 */
export function parseCouponPercent(
  v: unknown,
): { percent: number | null } | { error: string } {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    return { percent: null };
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return { error: "Coupon discount must be a number between 1 and 90." };
  const r = Math.round(n * 100) / 100;
  if (r < 1 || r > 90) return { error: "Coupon discount must be between 1 and 90 percent." };
  return { percent: r };
}

// ── Admin API ────────────────────────────────────────────────────────────────

/** Thin Admin REST/GraphQL fetch. `path` is version-relative, e.g. "orders.json". */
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
 * Validate a merchant Admin API token with a cheap authenticated call
 * (`{ shop { name } }`). Returns the shop name on success, or null if the token
 * is missing/invalid or lacks access. Never throws.
 */
export async function validateAdminToken(shop: string, token: string): Promise<string | null> {
  try {
    const res = await adminApiFetch(shop, token, "graphql.json", {
      method: "POST",
      body: JSON.stringify({ query: "{ shop { name } }" }),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as any;
    const name = body?.data?.shop?.name;
    return typeof name === "string" && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

/** Admin API scopes this integration needs the merchant's custom app to grant. */
export const REQUIRED_SCOPE_HANDLES = ["read_orders", "write_discounts"] as const;

/**
 * Fetch the access scopes granted to this token via
 * `{ currentAppInstallation { accessScopes { handle } } }`. Returns the handle
 * list, or null if the query failed (so the caller can distinguish "no scopes"
 * from "couldn't check"). Never throws.
 */
export async function fetchGrantedScopes(shop: string, token: string): Promise<string[] | null> {
  try {
    const res = await adminApiFetch(shop, token, "graphql.json", {
      method: "POST",
      body: JSON.stringify({ query: "{ currentAppInstallation { accessScopes { handle } } }" }),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as any;
    const scopes = body?.data?.currentAppInstallation?.accessScopes;
    if (!Array.isArray(scopes)) return null;
    return scopes.map((s: any) => String(s?.handle ?? "")).filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Given the granted scope handles, return the REQUIRED ones that are missing.
 * Shopify may report an implied write scope without its paired read (write_X
 * implies read_X), so a required read_X is satisfied by either read_X or write_X.
 */
export function missingRequiredScopes(granted: string[]): string[] {
  const set = new Set(granted);
  return REQUIRED_SCOPE_HANDLES.filter((req) => {
    if (set.has(req)) return false;
    if (req.startsWith("read_") && set.has(`write_${req.slice("read_".length)}`)) return false;
    return true;
  });
}

// ── Discount-code generation on deal activation ───────────────────────────────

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
 * No-ops when: Shopify isn't configured, the deal has no coupon percent set
 * (shopifyDiscountPercent IS NULL → untracked collab), the brand has no ACTIVE
 * connection, or the deal already has a code (idempotent on re-fire).
 */
export async function generateDiscountForDeal(dealId: string): Promise<void> {
  try {
    if (!isShopifyConfigured()) return;

    const existing = await pool.query(`SELECT 1 FROM "ShopifyDiscountCode" WHERE "dealId"=$1`, [dealId]);
    if (existing.rows.length > 0) return;

    const dealRow = await pool.query(
      `SELECT d."brandId", d."creatorId", d."shopifyDiscountPercent" AS pct, c."instagramHandle"
         FROM "Deal" d JOIN "Creator" c ON c.id = d."creatorId" WHERE d.id=$1`,
      [dealId],
    );
    if (dealRow.rows.length === 0) return;
    const { brandId, creatorId, instagramHandle } = dealRow.rows[0];

    // Per-collab coupon percent. NULL means the brand did not opt into a coupon
    // for this collab — skip code generation entirely (video-only, untracked).
    const pct = dealRow.rows[0].pct;
    if (pct === null || pct === undefined) return;
    const percent = Number(pct);
    if (!Number.isFinite(percent) || percent < 1 || percent > 90) return;

    const connRow = await pool.query(
      `SELECT "shopDomain", "accessTokenEnc" FROM "ShopifyConnection" WHERE "brandId"=$1 AND status='ACTIVE'`,
      [brandId],
    );
    if (connRow.rows.length === 0) return; // brand has no connected store — skip
    const shop = connRow.rows[0].shopDomain as string;
    const token = decryptToken(connRow.rows[0].accessTokenEnc as string);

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
    // excluded from attribution matching (the poller filters ACTIVE).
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
