// Amazon link/click tracking helpers.
//
// Mirrors the Shopify coupon feature's shape (lib/shopify.ts), but with redirect
// links + click logging instead of coupon codes + order polling. There is no
// external API and no per-brand connection: the brand just pastes a destination
// Amazon URL per collab. When a deal goes live and has an amazonUrl, we mint a
// short, unique link code stored on the Deal; the public /api/go/:code route
// logs a click and 302-redirects to that URL.
//
// Scope of this module: the public short-URL builder, destination-URL parsing,
// click-time IP hashing + bot detection, and per-deal link-code generation on
// deal activation. The redirect + traffic endpoints live in routes/amazon.ts.

import crypto from "crypto";
import { pool } from "@workspace/db";
import { logger } from "./logger";

// ── Short-link URL ───────────────────────────────────────────────────────────

/**
 * The public short URL a creator shares, e.g. https://collabry.co/go/AB7KQ2MP.
 * Defaults to `${APP_BASE_URL}/go` (branded) — that path must be rewritten to
 * the API's /api/go/* by nginx. Set GO_LINK_BASE_URL to override, e.g. to the
 * API host directly (https://api.collabry.co/api/go) when no rewrite is in place.
 */
export function amazonShortUrl(code: string): string {
  const base = (
    process.env["GO_LINK_BASE_URL"] ??
    `${(process.env["APP_BASE_URL"] ?? "https://collabry.co").replace(/\/+$/, "")}/go`
  ).replace(/\/+$/, "");
  return `${base}/${code}`;
}

// ── Destination-URL parsing ────────────────────────────────────────────────────

const INVALID_LINK = "Enter a valid link (must start with http:// or https://).";

/**
 * Parse the optional per-collab destination URL from brand/admin input. Any
 * site is allowed (own website, Amazon, Flipkart, …); the "amazon" name is
 * historical and matches the DB column.
 * - blank / null / undefined → { url: null }  (no link, untracked collab)
 * - a valid http(s) URL       → { url: trimmed }
 * - anything else             → { error }
 * The value is only ever used as a 302 Location target.
 */
export function parseAmazonUrl(v: unknown): { url: string | null } | { error: string } {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    return { url: null };
  }
  if (typeof v !== "string") return { error: INVALID_LINK };
  const s = v.trim();
  if (s.length > 2048) return { error: "That link is too long." };
  // new URL() also accepts "https:example.com", which would not redirect
  // correctly as a Location header, so require the "//" explicitly.
  if (!/^https?:\/\//i.test(s) || !URL.canParse(s)) return { error: INVALID_LINK };
  return { url: s };
}

// ── Click-time hashing + bot detection ─────────────────────────────────────────

function ipSalt(): string {
  return process.env["AMAZON_CLICK_IP_SALT"] || process.env["JWT_ACCESS_SECRET"] || "collabry-amazon-click";
}

/** One-way hash of a visitor IP (salted) — stored for unique-click counting, never the raw IP. */
export function hashIp(ip: string): string {
  return crypto.createHash("sha256").update(`${ipSalt()}:${ip}`).digest("hex");
}

// Link-preview fetchers and crawlers hit the URL without a real human behind
// them (WhatsApp/Telegram previews, Slack, search bots, scripts). Skip counting
// those while still redirecting.
const BOT_UA_RE = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|facebot|whatsapp|telegrambot|snapchat|pinterest|preview|monitor|headless|curl|wget|python-requests|axios|go-http|libwww|httpclient/i;

export function isBotUserAgent(ua: string | null | undefined): boolean {
  if (!ua) return true; // no UA → treat as bot, don't count
  return BOT_UA_RE.test(ua);
}

// ── Per-deal link-code generation on deal activation ──────────────────────────

// Unambiguous uppercase alphabet (no 0/O/1/I) for short, shareable codes.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeLinkCode(len = 8): string {
  const bytes = crypto.randomBytes(len);
  let s = "";
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  return s;
}

/**
 * Generate a unique Amazon link code for a freshly-activated deal and store it
 * on the Deal.
 *
 * FIRE-AND-FORGET CONTRACT: this NEVER throws — every failure path is caught and
 * logged — so call sites can invoke it un-awaited (`void generateAmazonLink…`).
 * A DB hiccup here must never block, roll back, or crash deal activation, which
 * has already committed by this point.
 *
 * No-ops when: the deal has no amazonUrl (untracked collab) or already has a
 * link code (idempotent on re-fire).
 */
export async function generateAmazonLinkForDeal(dealId: string): Promise<void> {
  try {
    const dealRow = await pool.query(
      `SELECT "amazonUrl", "amazonLinkCode" FROM "Deal" WHERE id=$1`,
      [dealId],
    );
    if (dealRow.rows.length === 0) return;
    const { amazonUrl, amazonLinkCode } = dealRow.rows[0];
    if (amazonLinkCode) return; // already has a code — idempotent
    if (!amazonUrl || String(amazonUrl).trim() === "") return; // no destination — skip

    // Pick a globally-unique code (retry a few times on the rare clash).
    let code = "";
    for (let i = 0; i < 6; i++) {
      const candidate = makeLinkCode();
      const clash = await pool.query(`SELECT 1 FROM "Deal" WHERE "amazonLinkCode"=$1`, [candidate]);
      if (clash.rows.length === 0) { code = candidate; break; }
    }
    if (!code) { logger.warn({ dealId }, "Amazon link: no unique code after retries"); return; }

    // The partial UNIQUE index + `IS NULL` guard make this safe against a race.
    await pool.query(
      `UPDATE "Deal" SET "amazonLinkCode"=$1 WHERE id=$2 AND "amazonLinkCode" IS NULL`,
      [code, dealId],
    );
    logger.info({ dealId, code }, "Amazon link generated");
  } catch (err) {
    // Last-resort guard — the fire-and-forget contract must hold no matter what.
    logger.error({ err, dealId }, "Amazon link generation failed");
  }
}
