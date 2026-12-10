import { pool } from "@workspace/db";
import { logger } from "../logger";
import { sendDealResult } from "../dealResultsWhatsApp";
import { safeTick, withDbRetry } from "../jobRunner";

// Deal Results → WhatsApp sweep.
//
// Catches completed deals whose numbers are filled in and whose 7 days have
// passed, and sends the brand their results message. The immediate-send on the
// save route handles deals entered AFTER the window; this handles deals entered
// early (sends on day 7) and anything the save-time send missed (channel was
// off, transient failure). sendDealResult is idempotent, so re-sweeping a row
// already sent is a no-op.
const RESULTS_WINDOW_DAYS = 7;
const INTERVAL_MS = 10 * 60 * 1000;

export async function runDealResultsSend(): Promise<void> {
  try {
    const due = await withDbRetry(() => pool.query(
      `SELECT id FROM "Deal"
        WHERE status = 'COMPLETED'
          AND "resultSent" = false
          AND "verifiedViews" IS NOT NULL
          AND "amountSpent" IS NOT NULL
          AND "completedAt" IS NOT NULL
          AND "completedAt" <= NOW() - INTERVAL '${RESULTS_WINDOW_DAYS} days'`
    ));
    for (const row of due.rows) {
      await sendDealResult(row.id as string).catch((err) =>
        logger.error({ err, dealId: row.id }, "Deal result sweep send failed")
      );
    }
  } catch (e) {
    logger.error({ err: e }, "Deal result sweep job error");
  }
}

export function startDealResultsSendJob(): void {
  setInterval(() => safeTick("dealResultsSend", runDealResultsSend), INTERVAL_MS);
  runDealResultsSend().catch((e) => logger.error({ err: e }, "Initial deal-result sweep failed"));
}
