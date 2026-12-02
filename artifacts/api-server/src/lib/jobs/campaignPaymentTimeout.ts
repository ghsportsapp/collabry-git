import { pool } from "@workspace/db";
import { logger } from "../logger";

async function notify(userId: string, userType: string, title: string, body: string, type = "INFO") {
  await pool.query(
    `INSERT INTO "Notification" (id,"userId","userType",type,title,body,"isRead","createdAt","expiresAt")
     VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,false,NOW(),NOW()+INTERVAL '90 days')`,
    [userId, userType, type, title, body]
  ).catch(() => {});
}

// A paid campaign deal sits in PENDING_PAYMENT after the creator confirms, holding a
// reserved slot, until the brand pays. If the brand never pays by paymentDeadlineAt,
// nothing expired the deal before — so the slot stayed reserved forever. This sweep
// expires those deals and frees the slot (handleCampaignDealCancelled: decrement
// slotsFilled, re-open HIDDEN→LIVE, refund the CampaignSlot ledger if any).
export async function runCampaignPaymentTimeout(): Promise<void> {
  try {
    const stale = await pool.query<{ id: string; creatorId: string; brandId: string; campaignId: string | null }>(
      `SELECT id, "creatorId", "brandId", "campaignId"
       FROM "Deal"
       WHERE source='CAMPAIGN' AND status='PENDING_PAYMENT'
         AND "paymentDeadlineAt" IS NOT NULL AND "paymentDeadlineAt" < NOW()`
    );
    if (stale.rows.length === 0) return;
    logger.info({ count: stale.rows.length }, "Campaign payment timeout: expiring unpaid campaign deals");
    const { handleCampaignDealCancelled } = await import("../../routes/campaigns");
    for (const deal of stale.rows) {
      try {
        // Atomic gate: only the sweep that flips the status proceeds, so the slot is freed once.
        const upd = await pool.query(
          `UPDATE "Deal" SET status='EXPIRED' WHERE id=$1 AND status='PENDING_PAYMENT' RETURNING id`,
          [deal.id]
        );
        if (!upd.rows[0]) continue;
        await handleCampaignDealCancelled(deal.id);
        const BODY = "This campaign deal expired because payment wasn't completed within the payment window. The slot has been re-opened.";
        await notify(deal.creatorId, "CREATOR", "Campaign deal expired", BODY, "DEAL_EXPIRED");
        await notify(deal.brandId, "BRAND", "Campaign deal expired — payment not completed", BODY, "DEAL_EXPIRED");
      } catch (e) {
        logger.error({ err: e, dealId: deal.id }, "Campaign payment timeout: single deal error");
      }
    }
  } catch (e) {
    logger.error({ err: e }, "Campaign payment timeout job error");
  }
}

export function startCampaignPaymentTimeoutJob(): void {
  // Every 5 minutes
  setInterval(runCampaignPaymentTimeout, 5 * 60 * 1000);
  runCampaignPaymentTimeout().catch(e => logger.error({ err: e }, "Initial campaign payment timeout sweep failed"));
}
