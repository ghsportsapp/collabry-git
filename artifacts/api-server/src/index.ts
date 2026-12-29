import app from "./app";
import { logger } from "./lib/logger";
import { startCampaignExpiryJob } from "./lib/jobs/campaignExpiry";
import { startSelectionExpiryJob } from "./lib/jobs/selectionExpiry";
import { startDealPipelineJob } from "./lib/jobs/dealPipeline";
import { startShippingCron } from "./lib/jobs/shippingCron";
import { startDealExpiryJob } from "./lib/jobs/dealExpiry";
import { startCampaignPaymentTimeoutJob } from "./lib/jobs/campaignPaymentTimeout";
import { startApplicantNotificationJob } from "./lib/jobs/applicantNotification";
import { startBrandSignupFollowupJob } from "./lib/jobs/brandSignupFollowup";
import { startDealExpiringSoonJob } from "./lib/jobs/dealExpiringSoon";
import { startDealResultsSendJob } from "./lib/jobs/dealResultsSend";
import { startWhiteGloveExpiryReminderJob } from "./lib/jobs/whiteGloveExpiryReminder";
import { startPaymentRemindersJob } from "./lib/jobs/paymentReminders";
import { initMatchmakingTables } from "./routes/matchmaking";
import { activateAllCreditHoldCampaigns } from "./lib/creditHoldActivation";
import { pool } from "@workspace/db";
import { ensureExtensionTable } from "./routes/dealExtensions";
import { ensureWhiteGloveTable } from "./routes/whiteGlove";
import { ensureAdvertisePurchaseTable } from "./routes/advertisePurchase";
import { ensureLeadTable } from "./routes/leads";
import { ensureCreatorInviteLogTable } from "./routes/creatorInvites";
import { ensureBrandLogoTable } from "./routes/brandLogos";
import { ensureShopifyTables } from "./routes/shopify";
import { ensureWooTables } from "./routes/woocommerce";
import { ensureAmazonTables } from "./routes/amazon";
import { startShopifyOrderPoll } from "./lib/jobs/shopifyOrderPoll";
import { startWooOrderPoll } from "./lib/jobs/wooOrderPoll";
import { isWhatsAppEnabled } from "./lib/aisensy";

// Last-resort safety nets: a stray rejection or thrown error from a background
// job, an SSE callback, or a dropped DB socket must never take the whole
// process down (that is what caused the DB-restart crash loop). Log and keep
// running — crashing here only amplifies the backlog-flush on restart.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection (kept alive)");
});
process.on("uncaughtException", (err) => {
  logger.error({ err }, "Uncaught exception (kept alive)");
});

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function initDealColumns() {
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "paidAmount" DECIMAL(12,2)`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "payoutAdjustmentReason" TEXT`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "refundAmount" DECIMAL(12,2)`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "refundReason" TEXT`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "refundedAt" TIMESTAMPTZ`);
  // Admin "cancel any deal" (migration 022). Free-text reason + which admin
  // cancelled; status-only cancel (no money movement — refunds stay separate).
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "cancelReason" TEXT`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "cancelledByAdminId" UUID`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "gstRateLocked" DECIMAL(5,2)`);
  // Deal Results → WhatsApp (migration 017). Admin-entered verified views +
  // amount spent, and the once-only send marker for the 7-day brand message.
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "verifiedViews" INTEGER`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "amountSpent" INTEGER`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "resultSent" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "resultSentAt" TIMESTAMPTZ`);
  // Brand payment-window reminders (migration 019). Day-3 / Day-5 WhatsApp nudges
  // while a deal is still PENDING_PAYMENT; one marker per reminder per deal.
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "paymentReminder3SentAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "paymentReminder5SentAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "reelScript" TEXT`);
}

async function initInvoiceSystem() {
  await pool.query(`ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "orderId" TEXT`);
  await pool.query(`ALTER TABLE "CreditTransaction" ADD COLUMN IF NOT EXISTS "orderId" TEXT`);
  await pool.query(`ALTER TABLE "CreditTransaction" ADD COLUMN IF NOT EXISTS "credits" INTEGER`);
  await pool.query(`ALTER TABLE "CreditTransaction" ADD COLUMN IF NOT EXISTS "amountInr" INTEGER`);
  await pool.query(`ALTER TABLE "CreditTransaction" ADD COLUMN IF NOT EXISTS "gstAmountInr" INTEGER`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "Invoice" (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      "referenceId" TEXT NOT NULL,
      "recipientType" TEXT NOT NULL,
      "recipientId" TEXT NOT NULL,
      "imageUrl" TEXT NOT NULL,
      "uploadedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notified BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);
  await pool.query(`ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "invoicePopupSeen" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "invoice_referenceId_idx" ON "Invoice"("referenceId")`);
}

async function initPopupColumns() {
  await pool.query(`ALTER TABLE "Popup" ADD COLUMN IF NOT EXISTS "secondCtaText" TEXT`);
  await pool.query(`ALTER TABLE "Popup" ADD COLUMN IF NOT EXISTS "secondCtaPath" TEXT`);
}

async function initBarterColumns() {
  await pool.query(`ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "script" TEXT`);
}

async function initCreatorColumns() {
  const stmts = [
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingCategories" JSONB`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingImages" TEXT[]`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingFollowerCount" INTEGER`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingInstagramHandle" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "instagramHandleLockedUntil" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingPricing" JSONB`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "pendingReason" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "rejectionNote" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "rejectionSolution" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "suspendedBy" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "suspensionReason" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "bannedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "bannedBy" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "bannedReason" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "gender" VARCHAR(50)`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "youtubeHandle" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "otherSocialHandle" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "email" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "adminNotes" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "approvalBannerDismissed" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "changedSections" TEXT[]`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "resubmittedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "kycRejectionReason" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "kycSubmittedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "contentType" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "images" TEXT[]`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "selectedSlabId" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "state" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "passwordResetToken" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "passwordResetTokenExpiry" TIMESTAMPTZ`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "audienceType" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "fcmToken" TEXT`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "hiddenFromSearch" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "hiddenFromMatchmaking" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Creator" ADD COLUMN IF NOT EXISTS "excludedFromMatchmaking" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "suspendedBy" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "suspensionReason" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "bannedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "bannedBy" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "bannedReason" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "adminNotes" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "fcmToken" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "passwordResetToken" TEXT`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "passwordResetTokenExpiry" TIMESTAMPTZ`,
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "instagramHandle" TEXT`,
    // First-time brand onboarding tour: NULL = not yet seen. New signups default
    // NULL and get the tour; migration 020 backfills existing brands to NOW() so
    // only post-deploy signups see it. Set on finish/skip.
    `ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "onboardingTourSeenAt" TIMESTAMPTZ`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "keyMessage" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "targetAudienceType" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "deliveryWindowDays" INTEGER`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "creditsCharged" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "adminRejectionReason" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "adminReviewedBy" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "heldAt" TIMESTAMPTZ`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "adminNotes" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "creditSlotBasis" INTEGER`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "slotIncreasedBy" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "slotIncreasedAt" TIMESTAMPTZ`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "lastEditedBy" TEXT`,
    `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "lastEditedAt" TIMESTAMPTZ`,
    `ALTER TABLE "CampaignApplication" ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMPTZ`,
    `ALTER TABLE "CampaignApplication" ADD COLUMN IF NOT EXISTS "declinedAt" TIMESTAMPTZ`,
    `ALTER TABLE "CampaignApplication" ADD COLUMN IF NOT EXISTS "expiredAt" TIMESTAMPTZ`,
    `ALTER TABLE "CampaignApplication" ADD COLUMN IF NOT EXISTS "confirmationDeadline" TIMESTAMPTZ`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "keyMessage" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "targetAudienceType" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "deliveryWindowDays" INTEGER`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "durationDays" INTEGER`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "creditsCharged" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "adminRejectionReason" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "adminNotes" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "creditSlotBasis" INTEGER`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "slotIncreasedBy" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "slotIncreasedAt" TIMESTAMPTZ`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "lastEditedBy" TEXT`,
    `ALTER TABLE "BarterCampaign" ADD COLUMN IF NOT EXISTS "lastEditedAt" TIMESTAMPTZ`,
    `ALTER TABLE "BarterApplication" ADD COLUMN IF NOT EXISTS "confirmationDeadline" TIMESTAMPTZ`,
    `ALTER TABLE "BarterApplication" ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMPTZ`,
    `ALTER TABLE "BarterApplication" ADD COLUMN IF NOT EXISTS "declinedAt" TIMESTAMPTZ`,
    `ALTER TABLE "BarterApplication" ADD COLUMN IF NOT EXISTS "expiredAt" TIMESTAMPTZ`,
  ];
  for (const stmt of stmts) {
    await pool.query(stmt);
  }
}

async function syncCampaignSlotCounts() {
  // Recompute slotsFilled for all active campaigns based on SELECTED+CONFIRMED applications.
  // Needed after the slot-reservation logic moved from "confirm" to "select".
  await pool.query(`
    UPDATE "Campaign" c
    SET "slotsFilled" = (
      SELECT COUNT(*)::int FROM "CampaignApplication"
      WHERE "campaignId" = c.id AND status IN ('SELECTED','CONFIRMED')
    )
    WHERE c.status IN ('LIVE','HIDDEN','PENDING_APPROVAL','CREDIT_HOLD')
  `);
  await pool.query(`
    UPDATE "BarterCampaign" bc
    SET "slotsFilled" = (
      SELECT COUNT(*)::int FROM "BarterApplication"
      WHERE "barterId" = bc.id AND status IN ('SELECTED','CONFIRMED')
    )
    WHERE bc.status IN ('LIVE','HIDDEN','PENDING_APPROVAL','CREDIT_HOLD')
  `);
  // Fix campaign visibility: hide if now full, restore LIVE if slot freed
  await pool.query(`
    UPDATE "Campaign" SET status='HIDDEN'
    WHERE "slotsFilled" >= "slotCount" AND status='LIVE' AND "expiresAt" > NOW()
  `);
  await pool.query(`
    UPDATE "Campaign" SET status='LIVE'
    WHERE "slotsFilled" < "slotCount" AND status='HIDDEN' AND "expiresAt" > NOW()
  `);
  await pool.query(`
    UPDATE "BarterCampaign" SET status='HIDDEN'
    WHERE "slotsFilled" >= "slotCount" AND status='LIVE' AND "expiresAt" > NOW()
  `);
  await pool.query(`
    UPDATE "BarterCampaign" SET status='LIVE'
    WHERE "slotsFilled" < "slotCount" AND status='HIDDEN' AND "expiresAt" > NOW()
  `);
}

async function bootstrap() {
  try {
    await initMatchmakingTables();
    logger.info("initMatchmakingTables complete");
  } catch (e) {
    logger.error({ err: e }, "initMatchmakingTables failed — continuing without new tables");
  }

  try {
    await initDealColumns();
    logger.info("initDealColumns complete");
  } catch (e) {
    logger.error({ err: e }, "initDealColumns failed — continuing");
  }

  try {
    await initPopupColumns();
    logger.info("initPopupColumns complete");
  } catch (e) {
    logger.error({ err: e }, "initPopupColumns failed — continuing");
  }

  try {
    await initBarterColumns();
    logger.info("initBarterColumns complete");
  } catch (e) {
    logger.error({ err: e }, "initBarterColumns failed — continuing");
  }

  try {
    await initCreatorColumns();
    logger.info("initCreatorColumns complete");
  } catch (e) {
    logger.error({ err: e }, "initCreatorColumns failed — continuing");
  }

  try {
    await ensureExtensionTable();
    logger.info("ensureExtensionTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureExtensionTable failed — continuing");
  }

  try {
    await ensureWhiteGloveTable();
    logger.info("ensureWhiteGloveTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureWhiteGloveTable failed — continuing");
  }

  try {
    await ensureAdvertisePurchaseTable();
    logger.info("ensureAdvertisePurchaseTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureAdvertisePurchaseTable failed — continuing");
  }

  try {
    await initInvoiceSystem();
    logger.info("initInvoiceSystem complete");
  } catch (e) {
    logger.error({ err: e }, "initInvoiceSystem failed — continuing");
  }

  try {
    await ensureLeadTable();
    logger.info("ensureLeadTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureLeadTable failed — continuing");
  }

  try {
    await ensureCreatorInviteLogTable();
    logger.info("ensureCreatorInviteLogTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureCreatorInviteLogTable failed — continuing");
  }

  try {
    await ensureBrandLogoTable();
    logger.info("ensureBrandLogoTable complete");
  } catch (e) {
    logger.error({ err: e }, "ensureBrandLogoTable failed — continuing");
  }

  try {
    await ensureShopifyTables();
    logger.info("ensureShopifyTables complete");
  } catch (e) {
    logger.error({ err: e }, "ensureShopifyTables failed — continuing");
  }

  try {
    await ensureWooTables();
    logger.info("ensureWooTables complete");
  } catch (e) {
    logger.error({ err: e }, "ensureWooTables failed — continuing");
  }

  try {
    await ensureAmazonTables();
    logger.info("ensureAmazonTables complete");
  } catch (e) {
    logger.error({ err: e }, "ensureAmazonTables failed — continuing");
  }

  try {
    await syncCampaignSlotCounts();
    logger.info("syncCampaignSlotCounts complete");
  } catch (e) {
    logger.error({ err: e }, "syncCampaignSlotCounts failed — continuing");
  }

  app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");
    // Stated at boot because a disabled channel is otherwise invisible: with
    // the flag off, dispatchWhatsApp returns before logging anything, so
    // "no WhatsApp arrived" and "WhatsApp is switched off" look identical.
    logger.info(
      { enabled: isWhatsAppEnabled(), hasKey: !!process.env["AISENSY_API_KEY"] },
      "WhatsApp (AiSensy) notifications"
    );
    startCampaignExpiryJob();
    startSelectionExpiryJob();
    startDealPipelineJob().catch(e => { logger.error({ err: e }, "startDealPipelineJob error"); });
    startShippingCron();
    startDealExpiryJob();
    startCampaignPaymentTimeoutJob();
    startApplicantNotificationJob();
    startBrandSignupFollowupJob();
    startDealExpiringSoonJob();
    startDealResultsSendJob();
    startWhiteGloveExpiryReminderJob();
    startPaymentRemindersJob();
    startShopifyOrderPoll();
    startWooOrderPoll();
    activateAllCreditHoldCampaigns().catch(e => { logger.error({ err: e }, "startup credit-hold sweep failed"); });
  });
}

bootstrap();
