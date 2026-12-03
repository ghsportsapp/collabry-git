import { pool } from "@workspace/db";
import { logger } from "./logger";
import { isWhatsAppEnabled, sendWhatsApp, toWhatsAppNumber } from "./aisensy";

// Deal Results → WhatsApp sender.
//
// Seven days after a deal completes, the brand gets a one-off WhatsApp with the
// admin-entered verified views + amount spent. The approved AiSensy template
// (campaign "brand_after7days") is three-param:
//
//   Hi {{1}} 👋                     {{1}} = brand name
//   🔥 {{2}} verified views          {{2}} = verified views  (plain integer)
//   💸 all for just ₹{{3}}           {{3}} = amount spent     (plain integer, ₹ in template)
//
// Idempotent: the DB guard (resultSent=false) under a FOR UPDATE lock is the
// once-only marker, so a double-call — job + immediate-on-save racing — can
// never send twice. Reuses lib/aisensy.ts exactly as the brand-welcome flow does.

const DEFAULT_CAMPAIGN = "brand_after7days";

/** Live campaign name, overridable without a redeploy (pm2 reload --update-env). */
function resultsCampaign(): string {
  return process.env["AISENSY_DEAL_RESULTS_CAMPAIGN"]?.trim() || DEFAULT_CAMPAIGN;
}

/**
 * Send one deal's results message to the brand, then mark it sent. Safe to call
 * from both the save route (immediate send when already past the 7-day mark)
 * and the daily sweep — the row lock + resultSent guard make it idempotent.
 *
 * Never throws: a transport failure is logged and leaves resultSent=false so a
 * later sweep retries. Returns true only when a message was actually sent.
 */
export async function sendDealResult(dealId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock the deal row so a concurrent save/sweep can't send the same message
    // twice. Brand name + tel come from the same place notifications.ts reads
    // them: brands keep their number in BrandCustomFieldValue (fieldType='tel'),
    // NOT on Brand.phone.
    const row = await client.query(
      `SELECT d."verifiedViews", d."amountSpent", d."resultSent",
              b."brandName" AS name,
              (SELECT v.value
                 FROM "BrandCustomFieldValue" v
                 JOIN "BrandSignupField" f ON f.id = v."fieldId"
                WHERE v."brandId" = b.id AND f."fieldType" = 'tel'
                ORDER BY f."displayOrder", f."createdAt"
                LIMIT 1) AS phone
         FROM "Deal" d
         LEFT JOIN "Brand" b ON b.id = d."brandId"
        WHERE d.id = $1 AND d.status = 'COMPLETED'
          AND d."verifiedViews" IS NOT NULL AND d."amountSpent" IS NOT NULL
          AND d."resultSent" = false
        FOR UPDATE OF d`,
      [dealId]
    );
    if (row.rowCount === 0) {
      // Already sent, not eligible, or not completed — nothing to do.
      await client.query("COMMIT");
      return false;
    }

    // Channel off: leave resultSent=false so a later sweep retries once enabled.
    if (!isWhatsAppEnabled()) {
      logger.debug({ dealId }, "Deal result WhatsApp skipped — channel disabled");
      await client.query("COMMIT");
      return false;
    }

    const r = row.rows[0];
    const brandName = (r.name as string | null | undefined)?.trim() || "there";
    const destination = toWhatsAppNumber(r.phone as string | null | undefined);
    if (!destination) {
      logger.warn({ dealId }, "Deal result WhatsApp skipped — brand has no dialable phone");
      await client.query("COMMIT");
      return false;
    }

    // Plain integer strings — no ₹, no commas (the ₹ is in the template).
    const views = String(r.verifiedViews);
    const amount = String(r.amountSpent);

    // Send BEFORE committing the sent-flag so a transport failure rolls back to
    // resultSent=false. sendWhatsApp throws on any failure.
    await sendWhatsApp({
      campaignName: resultsCampaign(),
      destination,
      userName: brandName,
      templateParams: [brandName, views, amount],
    });

    await client.query(
      `UPDATE "Deal" SET "resultSent" = true, "resultSentAt" = NOW() WHERE id = $1`,
      [dealId]
    );
    await client.query("COMMIT");
    logger.info({ dealId, campaign: resultsCampaign() }, "Deal result WhatsApp sent");
    return true;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    logger.error({ err: e, dealId }, "Deal result WhatsApp send failed — will retry");
    return false;
  } finally {
    client.release();
  }
}
