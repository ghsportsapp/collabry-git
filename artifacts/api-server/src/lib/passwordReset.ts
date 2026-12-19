// Password-reset token issuance + WhatsApp delivery.
//
// Delivery moved from Brevo email to AiSensy WhatsApp (2026-12): the reset link
// is time-sensitive and the Brevo queue was batching reset mails to the morning,
// so links arrived after they'd expired. The link is carried whole as {{1}} on a
// single-param Utility template.
//
// Both the public forgot-password flows (brandAuth / creatorAuth) and the admin
// "generate reset link" endpoints issue tokens through here so the hashing,
// expiry and link format live in exactly one place.

import crypto from "crypto";
import { pool } from "@workspace/db";
import { sendWhatsApp, toWhatsAppNumber, isWhatsAppEnabled } from "./aisensy";
import { passwordResetCampaign } from "./whatsappCampaigns";
import { logger } from "./logger";

/** Single TTL for every reset link — public (WhatsApp) and admin-generated alike. */
export const RESET_TOKEN_TTL_HOURS = 24;
const TTL_MS = RESET_TOKEN_TTL_HOURS * 60 * 60 * 1000;

const TABLE = { brand: "Brand", creator: "Creator" } as const;
type ResetType = keyof typeof TABLE;

function resetBaseUrl(): string {
  return (process.env["APP_BASE_URL"] ?? "https://collabry.co").replace(/\/$/, "");
}

/**
 * Generate a fresh single-use reset token, store its sha256 hash + 24h expiry on
 * the account row (overwriting any previous token), and return BOTH the raw token
 * and the full reset link. Returns null if no such account exists — the caller
 * decides what that means (a silent generic success for the public flow, a 404
 * for admin).
 *
 * - `token` is the raw value: it's what the WhatsApp Utility template carries as
 *   its dynamic URL-button variable ({{1}} in `.../reset-password?token={{1}}`),
 *   so the delivered link has no `type` query param.
 * - `resetUrl` is the full link incl. `&type=`, used by the admin "Get reset
 *   link" copy action (and so humans can paste a complete URL).
 *
 * The reset page and the unified `POST /auth/reset-password` resolve the token
 * across both tables, so the missing `type` on the WhatsApp link is fine — a
 * 32-byte random token can match at most one account row.
 *
 * `type` drives the table written and the `type=` param on the full URL. The
 * table name comes from a fixed map keyed by a string union, never caller input.
 */
export async function issueResetToken(
  type: ResetType,
  id: string,
): Promise<{ token: string; resetUrl: string } | null> {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiry = new Date(Date.now() + TTL_MS);

  const r = await pool.query(
    `UPDATE "${TABLE[type]}" SET "passwordResetToken"=$1, "passwordResetTokenExpiry"=$2 WHERE id=$3 RETURNING id`,
    [tokenHash, expiry, id]
  );
  if (r.rowCount === 0) return null;

  return { token, resetUrl: `${resetBaseUrl()}/reset-password?token=${token}&type=${type}` };
}

/**
 * Send a reset link over WhatsApp. Returns true only if a message was actually
 * dispatched; false when the channel is off or the account has no dialable phone
 * (the caller still reports a generic success — the user falls back to Contact us
 * and an admin-generated link). THROWS on a transport/rejection failure, exactly
 * like sendWhatsApp — callers wrap this in try/catch.
 *
 * The approved Utility template has NO body variable and one dynamic URL button
 * `Reset Password` → `https://collabry.co/reset-password?token={{1}}`. AiSensy
 * numbers a button variable as the next placeholder after the body ones; with no
 * body variables that is {{1}}, supplied as the first (and only) entry of the
 * ordinary `templateParams` array — so we pass the RAW TOKEN, not the full URL.
 */
export async function sendResetLinkWhatsApp(opts: {
  phone: string | null | undefined;
  userName: string;
  token: string;
  context: Record<string, unknown>;
}): Promise<boolean> {
  if (!isWhatsAppEnabled()) {
    logger.warn(opts.context, "Password reset WhatsApp skipped — channel disabled");
    return false;
  }
  const destination = toWhatsAppNumber(opts.phone);
  if (!destination) {
    logger.warn(opts.context, "Password reset WhatsApp skipped — no dialable phone");
    return false;
  }
  await sendWhatsApp({
    campaignName: passwordResetCampaign(),
    destination,
    userName: opts.userName?.trim() || "there",
    // {{1}} = the raw reset token (fills the dynamic URL button, not the body).
    templateParams: [opts.token],
  });
  return true;
}
