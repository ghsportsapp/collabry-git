import { pool } from "@workspace/db";
import { logger } from "../logger";
import { sendWhiteGloveMessage } from "../whiteGloveReminder";
import { safeTick, withDbRetry } from "../jobRunner";

// White Glove expiry reminders — hourly sweep handling BOTH automations:
//   A) reminder — 3 days before expiry  (reminderSentAt      IS NULL, in [exp-3d, exp))
//   B) expired  — on expiry renew nudge  (expiredNoticeSentAt IS NULL, in [exp,   exp+2d))
//
// Only each brand's CURRENT (max-expiry) purchase is ever considered — DISTINCT
// ON (brandId) picks it, then the window + marker filter is applied to THAT row.
// The 2-day cap on B avoids blasting long-lapsed brands on first deploy.
//
// Daytime gate: messages only go out when IST is in [10:00, 21:00) — no odd-hour
// WhatsApps. The gate is applied here (once), not in the helper.
const INTERVAL_MS = 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SEND_FROM_HOUR = 10;
const SEND_UNTIL_HOUR = 21; // exclusive

/** Current hour of day in IST (0–23). */
function istHour(now = Date.now()): number {
  return new Date(now + IST_OFFSET_MS).getUTCHours();
}

export async function runWhiteGloveExpiryReminder(): Promise<void> {
  // Outside daytime hours, do nothing — markers stay NULL so the next in-window
  // tick picks the brand up. Three days / two days is plenty of slack.
  const hour = istHour();
  if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return;

  try {
    // Automation A: each brand's current term, 3 days before expiry, not reminded.
    const reminders = await withDbRetry(() => pool.query(
      `SELECT t.id FROM (
         SELECT DISTINCT ON (p."brandId")
                p.id,
                p."reminderSentAt" AS marker,
                (p."createdAt" + make_interval(months => p.months)) AS expires
           FROM "WhiteGlovePurchase" p
          ORDER BY p."brandId",
                   (p."createdAt" + make_interval(months => p.months)) DESC, p.id DESC
       ) t
       WHERE t.marker IS NULL
         AND NOW() >= t.expires - INTERVAL '3 days'
         AND NOW() <  t.expires`,
    ));
    for (const row of reminders.rows) {
      await sendWhiteGloveMessage(row.id as string, "reminder").catch((err) =>
        logger.error({ err, purchaseId: row.id }, "White Glove reminder sweep failed"),
      );
    }

    // Automation B: each brand's current term, on/after expiry (within 2 days),
    // not yet nudged.
    const expired = await withDbRetry(() => pool.query(
      `SELECT t.id FROM (
         SELECT DISTINCT ON (p."brandId")
                p.id,
                p."expiredNoticeSentAt" AS marker,
                (p."createdAt" + make_interval(months => p.months)) AS expires
           FROM "WhiteGlovePurchase" p
          ORDER BY p."brandId",
                   (p."createdAt" + make_interval(months => p.months)) DESC, p.id DESC
       ) t
       WHERE t.marker IS NULL
         AND NOW() >= t.expires
         AND NOW() <  t.expires + INTERVAL '2 days'`,
    ));
    for (const row of expired.rows) {
      await sendWhiteGloveMessage(row.id as string, "expired").catch((err) =>
        logger.error({ err, purchaseId: row.id }, "White Glove expired-notice sweep failed"),
      );
    }
  } catch (e) {
    logger.error({ err: e }, "White Glove expiry-reminder sweep error");
  }
}

export function startWhiteGloveExpiryReminderJob(): void {
  setInterval(() => safeTick("whiteGloveExpiryReminder", runWhiteGloveExpiryReminder), INTERVAL_MS);
  runWhiteGloveExpiryReminder().catch((e) =>
    logger.error({ err: e }, "Initial White Glove expiry-reminder sweep failed"),
  );
}
