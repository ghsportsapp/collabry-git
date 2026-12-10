import { pool } from "@workspace/db";
import { logger } from "../logger";
import { sendPaymentReminder, stampPaymentReminderSilently } from "../paymentReminders";
import { safeTick, withDbRetry } from "../jobRunner";

// Brand payment-window reminders — hourly sweep handling BOTH nudges:
//   • day3 — 3 days into the window (paymentReminder3SentAt IS NULL)
//   • day5 — 5 days into the window (paymentReminder5SentAt IS NULL)
//
// Offsets are anchored to Deal."createdAt" (window start) and fixed at 3/5 days.
// A deal only qualifies while it is still PENDING_PAYMENT and the window is open
// (NOW() < paymentDeadlineAt). Covers direct + campaign deals; barter excluded.
//
// Double-fire guard: if a deal is already past day-5 the first time it's seen
// (e.g. created just before deploy), we send only day-5 and SILENTLY stamp day-3
// so the brand never gets both at once.
//
// Daytime gate: messages only go out when IST is in [10:00, 21:00) — no odd-hour
// WhatsApps. Applied here once, not in the helper.
const INTERVAL_MS = 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SEND_FROM_HOUR = 10;
const SEND_UNTIL_HOUR = 21; // exclusive
const DAY_MS = 24 * 60 * 60 * 1000;

/** Current hour of day in IST (0–23). */
function istHour(now = Date.now()): number {
  return new Date(now + IST_OFFSET_MS).getUTCHours();
}

export async function runPaymentReminders(): Promise<void> {
  // Outside daytime hours, do nothing — markers stay NULL so the next in-window
  // tick picks the deal up.
  const hour = istHour();
  if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return;

  try {
    const candidates = await withDbRetry(() => pool.query<{ id: string; created: string; m3: string | null; m5: string | null }>(
      `SELECT id,
              "createdAt"             AS created,
              "paymentReminder3SentAt" AS m3,
              "paymentReminder5SentAt" AS m5
         FROM "Deal"
        WHERE source <> 'BARTER'
          AND status = 'PENDING_PAYMENT'
          AND "paymentDeadlineAt" IS NOT NULL
          AND NOW() < "paymentDeadlineAt"
          AND ( ("paymentReminder3SentAt" IS NULL AND "createdAt" + INTERVAL '3 days' <= NOW())
             OR ("paymentReminder5SentAt" IS NULL AND "createdAt" + INTERVAL '5 days' <= NOW()) )`,
    ));
    if (candidates.rows.length === 0) return;

    const now = Date.now();
    for (const row of candidates.rows) {
      const created = new Date(row.created).getTime();
      const day3Due = row.m3 == null && now >= created + 3 * DAY_MS;
      const day5Due = row.m5 == null && now >= created + 5 * DAY_MS;
      try {
        if (day5Due) {
          // Past (or at) day-5: send only day-5; silently stamp day-3 if still unsent.
          if (day3Due) await stampPaymentReminderSilently(row.id, "day3");
          await sendPaymentReminder(row.id, "day5");
        } else if (day3Due) {
          await sendPaymentReminder(row.id, "day3");
        }
      } catch (err) {
        logger.error({ err, dealId: row.id }, "Payment reminder sweep: single deal error");
      }
    }
  } catch (e) {
    logger.error({ err: e }, "Payment reminder sweep error");
  }
}

export function startPaymentRemindersJob(): void {
  setInterval(() => safeTick("paymentReminders", runPaymentReminders), INTERVAL_MS);
  runPaymentReminders().catch((e) =>
    logger.error({ err: e }, "Initial payment-reminder sweep failed"),
  );
}
