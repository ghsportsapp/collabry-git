// Shopify integration helpers — custom-app CLIENT CREDENTIALS model.
//
// Shopify no longer issues static Admin API tokens for Dev Dashboard custom apps.
// Each brand creates a custom app in THEIR OWN Shopify org and pastes the app's
// Client ID + Client secret into Collabry. We use the client_credentials grant
// (app + store in the same org) to mint short-lived (~24h) Admin API tokens
// server-side, caching and refreshing them as needed. We use those tokens to
// create per-creator coupon codes and to poll orders for attribution. There is NO
// OAuth redirect/callback, no public app, no webhooks.
//
// Scope of this module: configuration, shop-domain validation, a thin Admin API
// fetch wrapper, token minting/validation, coupon-percent parsing, and per-deal
// discount code creation. Order polling lives in lib/jobs/shopifyOrderPoll.ts.

import crypto from "crypto";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { encryptToken, decryptToken, isTokenEncryptionConfigured } from "./shopifyCrypto";

const DEFAULT_API_VERSION = "2025-01";
// API version used for the connect-time orders probe (Protected Customer Data
// gate). Pinned per spec, independent of the default used for discount mutations.
const PCD_PROBE_API_VERSION = "2026-10";
// The custom app must be configured (in the merchant's Shopify org) with these
// Admin API scopes. Stored on the connection for reference/display only.
const REQUIRED_SCOPES = "read_orders,write_discounts";
// Refresh margin: treat a cached token as expired this long before its real
// expiry so an in-flight request never races the boundary.
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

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

// ── Connection shape + token minting ─────────────────────────────────────────

/** A brand's Shopify connection, as the Admin API helpers need it. The two
 *  *Enc fields are AES-256-GCM ciphertext (lib/shopifyCrypto). accessTokenEnc /
 *  tokenExpiresAt are the cached minted Admin API token and are mutated in place
 *  by getValidAdminToken when it refreshes. */
export interface ShopifyConn {
  brandId: string;
  shopDomain: string;
  clientId: string;
  clientSecretEnc: string;
  accessTokenEnc: string | null;
  tokenExpiresAt: Date | null;
}

/**
 * Mint a short-lived Admin API token via the client_credentials grant (app +
 * store in the same Shopify org). Throws Error carrying Shopify's response body
 * on non-200 (invalid_client, shop_not_permitted, etc.).
 */
export async function mintAdminToken(
  shop: string,
  clientId: string,
  clientSecret: string,
): Promise<{ accessToken: string; scope: string; expiresIn: number }> {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`Shopify token mint failed (${res.status}): ${text}`);
  let body: any;
  try { body = JSON.parse(text); } catch { throw new Error("Shopify token mint returned invalid JSON"); }
  if (!body?.access_token) throw new Error("Shopify token mint returned no access_token");
  return { accessToken: body.access_token, scope: body.scope ?? "", expiresIn: Number(body.expires_in) || 0 };
}

/** Compute the stored expiry for a freshly minted token (now + ttl − margin). */
function tokenExpiryFrom(expiresIn: number): Date {
  const ttlMs = (expiresIn > 0 ? expiresIn : 24 * 60 * 60) * 1000;
  return new Date(Date.now() + ttlMs - TOKEN_REFRESH_MARGIN_MS);
}

/**
 * Return a valid Admin API token for the connection, minting a new one if the
 * cached token is absent or within the refresh margin of expiry. On a fresh mint
 * it persists the new ciphertext + expiry and mutates `conn` in place so repeat
 * calls in the same request reuse it. Throws if minting fails.
 */
export async function getValidAdminToken(conn: ShopifyConn): Promise<string> {
  const now = Date.now();
  if (conn.accessTokenEnc && conn.tokenExpiresAt && conn.tokenExpiresAt.getTime() > now + TOKEN_REFRESH_MARGIN_MS) {
    return decryptToken(conn.accessTokenEnc);
  }
  const secret = decryptToken(conn.clientSecretEnc);
  const minted = await mintAdminToken(conn.shopDomain, conn.clientId, secret);
  const expiresAt = tokenExpiryFrom(minted.expiresIn);
  const enc = encryptToken(minted.accessToken);
  await pool.query(
    `UPDATE "ShopifyConnection" SET "accessTokenEnc"=$1, "tokenExpiresAt"=$2, "updatedAt"=NOW() WHERE "brandId"=$3`,
    [enc, expiresAt, conn.brandId],
  );
  conn.accessTokenEnc = enc;
  conn.tokenExpiresAt = expiresAt;
  return minted.accessToken;
}

// ── Admin API ────────────────────────────────────────────────────────────────

/** Low-level Admin fetch with an explicit token. `path` is version-relative. */
function rawAdminFetch(
  shop: string,
  token: string,
  path: string,
  init?: RequestInit,
  apiVersion?: string,
): Promise<Response> {
  return fetch(`https://${shop}/admin/api/${apiVersion ?? shopifyApiVersion()}/${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Shopify-Access-Token": token,
      ...(init?.headers ?? {}),
    },
  });
}

/**
 * Thin Admin REST/GraphQL fetch for a connection — resolves (and refreshes) the
 * minted token via getValidAdminToken, then calls the Admin API. `path` is
 * version-relative, e.g. "orders.json" or "graphql.json".
 */
export async function adminApiFetch(
  conn: ShopifyConn,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const token = await getValidAdminToken(conn);
  return rawAdminFetch(conn.shopDomain, token, path, init);
}

/** Admin API scopes this integration needs the merchant's custom app to grant. */
export const REQUIRED_SCOPE_HANDLES = ["read_orders", "write_discounts"] as const;

/**
 * Fetch the access scopes granted to a token via
 * `{ currentAppInstallation { accessScopes { handle } } }`. Returns the handle
 * list, or null if the query failed (so the caller can distinguish "no scopes"
 * from "couldn't check"). Never throws.
 */
export async function fetchGrantedScopes(shop: string, token: string): Promise<string[] | null> {
  try {
    const res = await rawAdminFetch(shop, token, "graphql.json", {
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

/** Typed error codes thrown by validateConnection for the route to map to messages. */
export class ShopifyConnectError extends Error {
  code: "PCD_NOT_ENABLED" | "MISSING_SCOPES" | "SCOPES_UNKNOWN";
  missing: string[];
  constructor(code: ShopifyConnectError["code"], missing: string[] = []) {
    super(code);
    this.name = "ShopifyConnectError";
    this.code = code;
    this.missing = missing;
  }
}

/**
 * Validate a brand's custom-app credentials at connect time:
 *  1. Mint a token via client_credentials (throws Shopify's error on bad creds).
 *  2. Probe orders.json — a 403 "protected customer data" means PCD isn't enabled.
 *  3. Require read_orders (or write_orders) AND write_discounts scopes.
 * Returns the minted token + expiry so the caller can cache it on the connection.
 */
export async function validateConnection(
  shop: string,
  clientId: string,
  clientSecret: string,
): Promise<{ token: string; expiresAt: Date; scope: string }> {
  const minted = await mintAdminToken(shop, clientId, clientSecret);

  // Protected Customer Data gate: Shopify returns 403 on orders without it.
  const probe = await rawAdminFetch(
    shop, minted.accessToken, "orders.json?limit=1&status=any", undefined, PCD_PROBE_API_VERSION,
  );
  if (probe.status === 403) {
    const t = (await probe.text().catch(() => "")).toLowerCase();
    if (t.includes("protected customer data")) throw new ShopifyConnectError("PCD_NOT_ENABLED");
    throw new Error(`Shopify orders access denied (403): ${t}`);
  }

  const granted = await fetchGrantedScopes(shop, minted.accessToken);
  if (granted === null) throw new ShopifyConnectError("SCOPES_UNKNOWN");
  const missing = missingRequiredScopes(granted);
  if (missing.length > 0) throw new ShopifyConnectError("MISSING_SCOPES", missing);

  return { token: minted.accessToken, expiresAt: tokenExpiryFrom(minted.expiresIn), scope: minted.scope };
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
      `SELECT "brandId", "shopDomain", "clientId", "clientSecretEnc", "accessTokenEnc", "tokenExpiresAt"
         FROM "ShopifyConnection" WHERE "brandId"=$1 AND status='ACTIVE'`,
      [brandId],
    );
    if (connRow.rows.length === 0) return; // brand has no connected store — skip
    const cr = connRow.rows[0];
    if (!cr.clientId || !cr.clientSecretEnc) return; // legacy/incomplete connection — needs reconnect
    const conn: ShopifyConn = {
      brandId: cr.brandId,
      shopDomain: cr.shopDomain,
      clientId: cr.clientId,
      clientSecretEnc: cr.clientSecretEnc,
      accessTokenEnc: cr.accessTokenEnc ?? null,
      tokenExpiresAt: cr.tokenExpiresAt ? new Date(cr.tokenExpiresAt) : null,
    };
    const shop = conn.shopDomain;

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
      const res = await adminApiFetch(conn, "graphql.json", {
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
