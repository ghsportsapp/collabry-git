import { pool } from "@workspace/db";
import { logger } from "./logger";
import { isWhatsAppEnabled, sendWhatsApp, toWhatsAppNumber } from "./aisensy";

// Brand payment-window reminders → WhatsApp.
//
// Two one-off nudges while a deal is still awaiting the brand's payment
// (status PENDING_PAYMENT), anchored to Deal."createdAt" (the window start):
//   • "day3" — 3 days in  (campaign 3day_reminder_pending_payment)
//   • "day5" — 5 days in  (campaign 5day_reminder_pending_payment)
//
// Both templates take THREE params — {{1}}=brand, {{2}}=creator, {{3}}=creator
// (creator name appears twice) — so templateParams is [brand, creator, creator].
//
// Markers paymentReminder3SentAt / paymentReminder5SentAt make each nudge fire
// exactly once per deal. Covers BOTH direct and campaign deals; barter never
// reaches PENDING_PAYMENT and is excluded defensively.
//
// Idempotent: the row is locked FOR UPDATE and eligibility is re-checked inside
// the transaction, so overlapping sweeps can't double-send. Never throws. The
// send happens BEFORE the marker is stamped, so a transport failure / channel
// off / undialable phone rolls back to marker NULL and a later in-window tick
// retries — same as the White Glove and deal-results flows. Brand name + tel
// come from the same place notifications.ts reads them (BrandCustomFieldValue
// fieldType='tel', NOT Brand.phone).

export type PaymentReminderKind = "day3" | "day5";

const DEFAULTS: Record<PaymentReminderKind, string> = {
  day3: "3day_reminder_pending_payment",
  day5: "5day_reminder_pending_payment",
};

/** Live campaign name, overridable without a redeploy (pm2 reload --update-env). */
function campaignFor(kind: PaymentReminderKind): string {
  const env =
    kind === "day3"
      ? process.env["AISENSY_PAYMENT_REMINDER_DAY3_CAMPAIGN"]
      : process.env["AISENSY_PAYMENT_REMINDER_DAY5_CAMPAIGN"];
  return env?.trim() || DEFAULTS[kind];
}

const MARKER_COL: Record<PaymentReminderKind, string> = {
  day3: "paymentReminder3SentAt",
  day5: "paymentReminder5SentAt",
};

const OFFSET_DAYS: Record<PaymentReminderKind, number> = { day3: 3, day5: 5 };
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Send one payment reminder for a deal, then stamp its marker. Safe to call from
 * the hourly sweep: row lock + in-txn eligibility re-check make it idempotent.
 * Returns true only when a message was actually sent.
 */
export async function sendPaymentReminder(
  dealId: string,
  kind: PaymentReminderKind,
): Promise<boolean> {
  const marker = MARKER_COL[kind];
  const offsetDays = OFFSET_DAYS[kind];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const row = await client.query(
      `SELECT d."brandId", d."creatorId", d.source, d.status,
              d."${marker}" AS marker,
              d."createdAt" AS created,
              d."paymentDeadlineAt" AS deadline,
              b."brandName" AS brand_name,
              c."fullName" AS creator_name,
              c."instagramHandle" AS creator_handle,
              (SELECT v.value
                 FROM "BrandCustomFieldValue" v
                 JOIN "BrandSignupField" f ON f.id = v."fieldId"
                WHERE v."brandId" = d."brandId" AND f."fieldType" = 'tel'
                ORDER BY f."displayOrder", f."createdAt"
                LIMIT 1) AS phone
         FROM "Deal" d
         LEFT JOIN "Brand" b ON b.id = d."brandId"
         LEFT JOIN "Creator" c ON c.id = d."creatorId"
        WHERE d.id = $1
        FOR UPDATE OF d`,
      [dealId],
    );
    if (row.rowCount === 0) { await client.query("COMMIT"); return false; }

    const r = row.rows[0];
    const now = Date.now();
    const created = new Date(r.created).getTime();
    const deadline = r.deadline ? new Date(r.deadline).getTime() : null;

    // Already sent, no longer awaiting payment, barter, window edge not reached,
    // or window already closed → nothing to do.
    const eligible =
      r.marker == null &&
      r.status === "PENDING_PAYMENT" &&
      r.source !== "BARTER" &&
      deadline != null &&
      now >= created + offsetDays * DAY_MS &&
      now < deadline;
    if (!eligible) { await client.query("COMMIT"); return false; }

    // Channel off → leave the marker NULL so a later in-window tick retries.
    if (!isWhatsAppEnabled()) { await client.query("COMMIT"); return false; }

    const brandName = (r.brand_name as string | null | undefined)?.trim() || "there";
    const creatorName =
      (r.creator_name as string | null | undefined)?.trim() ||
      (r.creator_handle as string | null | undefined)?.trim() ||
      "the creator";
    const destination = toWhatsAppNumber(r.phone as string | null | undefined);
    if (!destination) {
      // No dialable phone → leave marker NULL and retry later within the window.
      logger.debug({ dealId, kind }, "Payment reminder skipped — no dialable phone");
      await client.query("COMMIT");
      return false;
    }

    // Send BEFORE stamping so a transport failure rolls back to marker NULL.
    await sendWhatsApp({
      campaignName: campaignFor(kind),
      destination,
      userName: brandName,
      templateParams: [brandName, creatorName, creatorName],
    });

    await client.query(
      `UPDATE "Deal" SET "${marker}" = NOW() WHERE id = $1`,
      [dealId],
    );
    await client.query("COMMIT");
    logger.info({ dealId, kind, campaign: campaignFor(kind) }, "Payment reminder sent");
    return true;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    logger.error({ err: e, dealId, kind }, "Payment reminder send failed — will retry");
    return false;
  } finally {
    client.release();
  }
}

/**
 * Stamp a marker WITHOUT sending — the double-fire guard. If a deal is already
 * past day-5 the first time the sweep sees it, we send only the latest-due
 * (day-5) and silently stamp day-3 so both never go out at once. Only stamps
 * while the deal is still PENDING_PAYMENT and the marker is unset.
 */
export async function stampPaymentReminderSilently(
  dealId: string,
  kind: PaymentReminderKind,
): Promise<void> {
  const marker = MARKER_COL[kind];
  await pool
    .query(
      `UPDATE "Deal" SET "${marker}" = NOW()
        WHERE id = $1 AND "${marker}" IS NULL AND status = 'PENDING_PAYMENT'`,
      [dealId],
    )
    .catch(() => { /* best-effort; a missed stamp just means it may send later */ });
}
