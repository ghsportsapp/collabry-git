import { pool } from "@workspace/db";
import { logger } from "./logger";
import { isWhatsAppEnabled, sendWhatsApp, toWhatsAppNumber } from "./aisensy";

// White Glove expiry reminders → WhatsApp.
//
// Two one-off messages per term, both single-param ({{1}} = Brand.brandName):
//   A) "reminder" — 3 days before expiry (campaign white_glove_reminder)
//   B) "expired"  — on expiry, renew nudge (campaign white_glove_expired)
//
// A term = a brand's CURRENT (max-expiry) WhiteGlovePurchase. Expiry is derived:
// createdAt + make_interval(months). Markers reminderSentAt / expiredNoticeSentAt
// make each message fire exactly once per term; a renewal is a new row with both
// markers NULL, so it's newly eligible for its own expiry.
//
// Idempotent: the row is locked FOR UPDATE and eligibility is re-checked inside
// the transaction, so the hourly sweep can't double-send. Never throws. When the
// channel is off or the brand has no dialable phone, the marker is LEFT NULL so a
// later tick (still within the window) retries. Reuses lib/aisensy.ts exactly as
// the deal-results flow does.

export type WhiteGloveReminderKind = "reminder" | "expired";

const DEFAULTS: Record<WhiteGloveReminderKind, string> = {
  reminder: "white_glove_reminder",
  expired: "white_glove_expired",
};

/** Live campaign name, overridable without a redeploy (pm2 reload --update-env). */
function campaignFor(kind: WhiteGloveReminderKind): string {
  const env =
    kind === "reminder"
      ? process.env["AISENSY_WHITE_GLOVE_REMINDER_CAMPAIGN"]
      : process.env["AISENSY_WHITE_GLOVE_EXPIRED_CAMPAIGN"];
  return env?.trim() || DEFAULTS[kind];
}

const MARKER_COL: Record<WhiteGloveReminderKind, string> = {
  reminder: "reminderSentAt",
  expired: "expiredNoticeSentAt",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Re-check the window in JS against the row's derived expiry, mirroring the sweep. */
function inWindow(kind: WhiteGloveReminderKind, expires: number, now: number): boolean {
  if (kind === "reminder") return now >= expires - 3 * DAY_MS && now < expires;
  return now >= expires && now < expires + 2 * DAY_MS;
}

/**
 * Send one White Glove message for a specific purchase, then stamp its marker.
 * Safe to call from the hourly sweep: row lock + in-txn eligibility re-check make
 * it idempotent. Returns true only when a message was actually sent.
 */
export async function sendWhiteGloveMessage(
  purchaseId: string,
  kind: WhiteGloveReminderKind,
): Promise<boolean> {
  const marker = MARKER_COL[kind];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock the purchase row and gather everything needed. is_current guards
    // against a renewal inserted between the sweep and this lock: we only ever
    // message the brand's furthest-expiry term. Brand name + tel come from the
    // same place notifications.ts reads them — brands keep their number in
    // BrandCustomFieldValue (fieldType='tel'), NOT on Brand.phone.
    const row = await client.query(
      `SELECT p."brandId",
              p."${marker}" AS marker,
              (p."createdAt" + make_interval(months => p.months)) AS expires,
              b."brandName" AS name,
              (SELECT v.value
                 FROM "BrandCustomFieldValue" v
                 JOIN "BrandSignupField" f ON f.id = v."fieldId"
                WHERE v."brandId" = p."brandId" AND f."fieldType" = 'tel'
                ORDER BY f."displayOrder", f."createdAt"
                LIMIT 1) AS phone,
              NOT EXISTS (
                SELECT 1 FROM "WhiteGlovePurchase" p2
                 WHERE p2."brandId" = p."brandId"
                   AND (p2."createdAt" + make_interval(months => p2.months))
                       > (p."createdAt" + make_interval(months => p.months))
              ) AS is_current
         FROM "WhiteGlovePurchase" p
         LEFT JOIN "Brand" b ON b.id = p."brandId"
        WHERE p.id = $1
        FOR UPDATE OF p`,
      [purchaseId],
    );
    if (row.rowCount === 0) { await client.query("COMMIT"); return false; }

    const r = row.rows[0];
    const expires = new Date(r.expires).getTime();
    // Already sent, superseded by a renewal, or out of window → nothing to do.
    if (r.marker != null || !r.is_current || !inWindow(kind, expires, Date.now())) {
      await client.query("COMMIT");
      return false;
    }

    // Channel off → leave the marker NULL so a later tick retries in-window.
    if (!isWhatsAppEnabled()) {
      await client.query("COMMIT");
      return false;
    }

    const brandName = (r.name as string | null | undefined)?.trim() || "there";
    const destination = toWhatsAppNumber(r.phone as string | null | undefined);
    if (!destination) {
      // No dialable phone → leave marker NULL and retry later within the window.
      logger.debug({ purchaseId, kind }, "White Glove reminder skipped — no dialable phone");
      await client.query("COMMIT");
      return false;
    }

    // Send BEFORE stamping so a transport failure rolls back to marker NULL.
    await sendWhatsApp({
      campaignName: campaignFor(kind),
      destination,
      userName: brandName,
      templateParams: [brandName],
    });

    await client.query(
      `UPDATE "WhiteGlovePurchase" SET "${marker}" = NOW() WHERE id = $1`,
      [purchaseId],
    );
    await client.query("COMMIT");
    logger.info({ purchaseId, kind, campaign: campaignFor(kind) }, "White Glove reminder sent");
    return true;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    logger.error({ err: e, purchaseId, kind }, "White Glove reminder send failed — will retry");
    return false;
  } finally {
    client.release();
  }
}
