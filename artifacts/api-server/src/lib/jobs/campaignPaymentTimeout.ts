import { pool } from "@workspace/db";
import { logger } from "../logger";
import { safeTick, withDbRetry } from "../jobRunner";

async function notify(userId: string, userType: string, title: string, body: string, type = "INFO") {
  await pool.query(
    `INSERT INTO "Notification" (id,"userId","userType",type,title,body,"isRead","createdAt","expiresAt")
     VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,false,NOW(),NOW()+INTERVAL '90 days')`,
    [userId, userType, type, title, body]
  ).catch(() => {});
}

// A paid deal sits in PENDING_PAYMENT after the creator confirms, until the brand
// pays by paymentDeadlineAt. This sweep expires those that never got paid.
//
//   • CAMPAIGN deals hold a reserved slot — expiring must free it via
//     handleCampaignDealCancelled (decrement slotsFilled, re-open HIDDEN→LIVE,
//     refund the CampaignSlot ledger if any).
//   • DIRECT deals (source SEARCH/DIRECT) have no slot — just flip to EXPIRED and
//     notify. Before this they had no paymentDeadlineAt and so never expired;
//     only deals created after the window change carry a deadline, so there is no
//     retroactive expiry of in-flight direct deals (their deadline is NULL → the
//     `paymentDeadlineAt IS NOT NULL` filter skips them).
//   • BARTER never enters PENDING_PAYMENT, and is excluded defensively.
export async function runCampaignPaymentTimeout(): Promise<void> {
  try {
    const stale = await withDbRetry(() => pool.query<{ id: string; creatorId: string; brandId: string; campaignId: string | null; source: string }>(
      `SELECT id, "creatorId", "brandId", "campaignId", source
       FROM "Deal"
       WHERE source <> 'BARTER' AND status='PENDING_PAYMENT'
         AND "paymentDeadlineAt" IS NOT NULL AND "paymentDeadlineAt" < NOW()`
    ));
    if (stale.rows.length === 0) return;
    logger.info({ count: stale.rows.length }, "Payment timeout: expiring unpaid deals");
    const { handleCampaignDealCancelled } = await import("../../routes/campaigns");
    for (const deal of stale.rows) {
      try {
        // Atomic gate: only the sweep that flips the status proceeds, so per-deal
        // side-effects (slot free, notifications) run exactly once.
        const upd = await pool.query(
          `UPDATE "Deal" SET status='EXPIRED' WHERE id=$1 AND status='PENDING_PAYMENT' RETURNING id`,
          [deal.id]
        );
        if (!upd.rows[0]) continue;
        if (deal.source === "CAMPAIGN") {
          await handleCampaignDealCancelled(deal.id);
          const BODY = "This campaign deal expired because payment wasn't completed within the payment window. The slot has been re-opened.";
          await notify(deal.creatorId, "CREATOR", "Campaign deal expired", BODY, "DEAL_EXPIRED");
          await notify(deal.brandId, "BRAND", "Campaign deal expired — payment not completed", BODY, "DEAL_EXPIRED");
        } else {
          const BODY = "This deal expired because payment wasn't completed within the payment window.";
          await notify(deal.creatorId, "CREATOR", "Deal expired", BODY, "DEAL_EXPIRED");
          await notify(deal.brandId, "BRAND", "Deal expired — payment not completed", BODY, "DEAL_EXPIRED");
        }
      } catch (e) {
        logger.error({ err: e, dealId: deal.id }, "Payment timeout: single deal error");
      }
    }
  } catch (e) {
    logger.error({ err: e }, "Payment timeout job error");
  }
}

export function startCampaignPaymentTimeoutJob(): void {
  // Every 5 minutes
  setInterval(() => safeTick("campaignPaymentTimeout", runCampaignPaymentTimeout), 5 * 60 * 1000);
  runCampaignPaymentTimeout().catch(e => logger.error({ err: e }, "Initial campaign payment timeout sweep failed"));
}
