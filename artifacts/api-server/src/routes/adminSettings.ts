import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { activateAllCreditHoldCampaigns } from "../lib/creditHoldActivation";
import { createPopup } from "../lib/popups";
import { createNotification } from "../lib/notifications";
import { randomUUID } from "crypto";
import { uploadPrivate } from "../lib/storage";

const router: IRouter = Router();

/* ── All Deals paging ────────────────────────────────────────────────────────
 * Same back-compat gate as the campaign applicant lists: without a `page`
 * param the response stays the bare array it has always been, capped at the
 * original 200. `page` opts into the { deals, total, page, totalPages } shape.
 * Dropping the param is the kill switch if paging ever misbehaves. */
const DEALS_LEGACY_LIMIT = 200;
const DEALS_PAGE_SIZE = 25;

function readDealPaging(req: Request): { page: number; limit: number; offset: number; wantsPaging: boolean } {
  const wantsPaging = req.query["page"] !== undefined;
  if (!wantsPaging) return { page: 1, limit: DEALS_LEGACY_LIMIT, offset: 0, wantsPaging };
  const page = Math.max(1, parseInt(String(req.query["page"]), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? DEALS_PAGE_SIZE), 10) || DEALS_PAGE_SIZE));
  return { page, limit, offset: (page - 1) * limit, wantsPaging };
}

// ─── helpers ─────────────────────────────────────────────────────────────────
async function getConfig(key: string, defaultVal: string): Promise<string> {
  const r = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key=$1`, [key]);
  return r.rows[0]?.value ?? defaultVal;
}

async function setConfig(key: string, value: string) {
  await pool.query(
    `INSERT INTO "PlatformConfig" (id,key,value,description,"updatedAt") VALUES (gen_random_uuid(),$1,$2,''::text,NOW()) ON CONFLICT (key) DO UPDATE SET value=$2,"updatedAt"=NOW()`,
    [key, value]
  );
}

// ─── Audience Field Config ────────────────────────────────────────────────────
// Returns { id, fieldKey, label, isVisible }

router.get("/admin/audience-fields", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT id, "fieldName" AS "fieldKey", COALESCE(label, "fieldName") AS label, "isVisible", "isRequired" FROM "AudienceFieldConfig" ORDER BY label`
  );
  res.json(r.rows);
});

router.patch("/admin/audience-fields/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { isVisible, isRequired } = req.body as { isVisible?: boolean; isRequired?: boolean };
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (typeof isVisible === "boolean") { sets.push(`"isVisible"=$${vals.length + 1}`); vals.push(isVisible); }
  if (typeof isRequired === "boolean") { sets.push(`"isRequired"=$${vals.length + 1}`); vals.push(isRequired); }
  if (sets.length === 0) { res.status(400).json({ error: "isVisible or isRequired required" }); return; }
  vals.push(id);
  await pool.query(`UPDATE "AudienceFieldConfig" SET ${sets.join(",")}, "updatedAt"=NOW() WHERE id=$${vals.length}`, vals);
  res.json({ ok: true });
});

// Legacy signup-config endpoint (audience field required-ness for creator signup)
router.get("/admin/signup-config/audience-fields", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT "fieldName", "isRequired" FROM "AudienceFieldConfig" ORDER BY label`);
  res.json(r.rows);
});

router.patch("/admin/signup-config/audience-fields", async (req: Request, res: Response): Promise<void> => {
  const { field, isRequired } = req.body as { field: string; isRequired: boolean };
  if (!field) { res.status(400).json({ error: "field required" }); return; }
  await pool.query(
    `INSERT INTO "AudienceFieldConfig" (id,"fieldName","isRequired","isVisible","updatedAt") VALUES (gen_random_uuid(),$1,$2,true,NOW()) ON CONFLICT ("fieldName") DO UPDATE SET "isRequired"=$2,"updatedAt"=NOW()`,
    [field, !!isRequired]
  );
  res.json({ ok: true });
});

// Public endpoint (creator signup reads this)
router.get("/signup-config/audience-fields", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT "fieldName", "isRequired" FROM "AudienceFieldConfig" ORDER BY label`);
  res.json(r.rows);
});

// ─── Partial Profile Visibility ───────────────────────────────────────────────
// Returns { id, fieldKey, label, isVisible }

router.get("/admin/partial-profile-visibility", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT id, "fieldName" AS "fieldKey", COALESCE(label, "fieldName") AS label, "isVisible" FROM "PartialProfileVisibility" ORDER BY label`
  );
  res.json(r.rows);
});

router.patch("/admin/partial-profile-visibility/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { isVisible } = req.body as { isVisible: boolean };
  if (typeof isVisible !== "boolean") { res.status(400).json({ error: "isVisible (boolean) required" }); return; }
  const vis = isVisible ? "SHOW" : "HIDE";
  await pool.query(`UPDATE "PartialProfileVisibility" SET "isVisible"=$1, visibility=$2, "updatedAt"=NOW() WHERE id=$3`, [isVisible, vis, id]);
  res.json({ ok: true });
});

// Public endpoint (brand search reads this)
router.get("/partial-profile-visibility", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT "fieldName" AS "fieldKey", COALESCE(label, "fieldName") AS label, "isVisible", visibility FROM "PartialProfileVisibility" ORDER BY label`
  );
  res.json(r.rows);
});

// ─── Deal Settings ────────────────────────────────────────────────────────────

const DEAL_KEYS = ["min_timeline_days", "timeline_description_text", "max_deal_finalize_days", "require_courier_awb", "max_script_brief_chars", "max_revision_brief_chars", "first_deal_discount_percent", "brand_payment_window_days"];

router.get("/admin/deal-settings", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`, [DEAL_KEYS]);
  const settings: Record<string, string> = {};
  for (const row of r.rows) settings[row.key] = row.value;
  settings.min_timeline_days = settings.min_timeline_days ?? "14";
  settings.timeline_description_text = settings.timeline_description_text ?? "Allow enough time for the creator to plan, film, and deliver quality content.";
  settings.max_deal_finalize_days = settings.max_deal_finalize_days ?? "3";
  settings.require_courier_awb = settings.require_courier_awb ?? "false";
  settings.max_script_brief_chars = settings.max_script_brief_chars ?? "2000";
  settings.max_revision_brief_chars = settings.max_revision_brief_chars ?? "2000";
  settings.first_deal_discount_percent = settings.first_deal_discount_percent ?? "20";
  settings.brand_payment_window_days = settings.brand_payment_window_days ?? "7";
  res.json(settings);
});

router.patch("/admin/deal-settings", async (req: Request, res: Response): Promise<void> => {
  const { key, value } = req.body as { key: string; value: string };
  if (!DEAL_KEYS.includes(key)) { res.status(400).json({ error: "Invalid key" }); return; }
  // Brand payment window: whole number of days a brand has to pay a PENDING_PAYMENT
  // deal (both direct + campaign) before it expires. Must be a positive integer.
  if (key === "brand_payment_window_days") {
    const d = parseInt(String(value), 10);
    if (isNaN(d) || d < 1) { res.status(400).json({ error: "Payment window must be at least 1 day" }); return; }
    await setConfig(key, String(d));
    res.json({ ok: true });
    return;
  }
  // The first-deal discount is a percentage locked onto future sends — validate 0–100.
  if (key === "first_deal_discount_percent") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      res.status(400).json({ error: "First-deal discount % must be a number between 0 and 100" }); return;
    }
    await setConfig(key, String(Math.round(n * 100) / 100));
    res.json({ ok: true });
    return;
  }
  await setConfig(key, String(value));
  res.json({ ok: true });
});

// ─── Product Shipping Settings ────────────────────────────────────────────────

const SHIPPING_KEYS = [
  "max_product_delivery_days",
  "delivery_warning_day",
  "max_delivery_extensions",
  "product_issue_brand_response_hours",
  "awb_correction_limit",
  "non_delivery_brand_refund_percent",
  "non_delivery_creator_percent",
  "non_delivery_collabry_percent",
  "fake_awb_brand_refund_percent",
  "fake_awb_creator_percent",
  "fake_awb_collabry_percent",
  "dispute_valid_brand_refund_percent",
  "product_issue_image_retention_days",
];

const SHIPPING_DEFAULTS: Record<string, string> = {
  max_product_delivery_days: "10",
  delivery_warning_day: "8",
  max_delivery_extensions: "2",
  product_issue_brand_response_hours: "48",
  awb_correction_limit: "2",
  non_delivery_brand_refund_percent: "50",
  non_delivery_creator_percent: "20",
  non_delivery_collabry_percent: "30",
  fake_awb_brand_refund_percent: "70",
  fake_awb_creator_percent: "20",
  fake_awb_collabry_percent: "10",
  dispute_valid_brand_refund_percent: "50",
  product_issue_image_retention_days: "7",
};

router.get("/admin/shipping-settings", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`, [SHIPPING_KEYS]);
  const settings: Record<string, string> = { ...SHIPPING_DEFAULTS };
  for (const row of r.rows) settings[row.key] = row.value;
  res.json(settings);
});

router.patch("/admin/shipping-settings", async (req: Request, res: Response): Promise<void> => {
  const { key, value } = req.body as { key: string; value: string };
  if (!SHIPPING_KEYS.includes(key)) { res.status(400).json({ error: "Invalid shipping config key" }); return; }
  // Light validation: numeric & sensible bounds
  const v = String(value ?? "").trim();
  if (!v) { res.status(400).json({ error: "Value required" }); return; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) { res.status(400).json({ error: "Value must be a non-negative number" }); return; }
  if (key.endsWith("_percent") && n > 100) { res.status(400).json({ error: "Percent must be 0–100" }); return; }
  // Validate split totals stay at 100
  if (["non_delivery_brand_refund_percent", "non_delivery_creator_percent", "non_delivery_collabry_percent"].includes(key)) {
    const cur = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`,
      [["non_delivery_brand_refund_percent", "non_delivery_creator_percent", "non_delivery_collabry_percent"]]);
    const map: Record<string, number> = {};
    for (const r of cur.rows) map[r.key] = Number(r.value);
    map[key] = n;
    const total = (map.non_delivery_brand_refund_percent ?? 0) + (map.non_delivery_creator_percent ?? 0) + (map.non_delivery_collabry_percent ?? 0);
    if (total !== 100) { res.status(400).json({ error: `Non-delivery splits must total 100% (got ${total}).` }); return; }
  }
  if (["fake_awb_brand_refund_percent", "fake_awb_creator_percent", "fake_awb_collabry_percent"].includes(key)) {
    const cur = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`,
      [["fake_awb_brand_refund_percent", "fake_awb_creator_percent", "fake_awb_collabry_percent"]]);
    const map: Record<string, number> = {};
    for (const r of cur.rows) map[r.key] = Number(r.value);
    map[key] = n;
    const total = (map.fake_awb_brand_refund_percent ?? 0) + (map.fake_awb_creator_percent ?? 0) + (map.fake_awb_collabry_percent ?? 0);
    if (total !== 100) { res.status(400).json({ error: `Fake-AWB splits must total 100% (got ${total}).` }); return; }
  }
  if (key === "delivery_warning_day") {
    const maxR = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key='max_product_delivery_days'`);
    const max = Number(maxR.rows[0]?.value ?? 10);
    if (n >= max) { res.status(400).json({ error: `Warning day must be less than max delivery days (${max}).` }); return; }
  }
  await setConfig(key, v);
  res.json({ ok: true });
});

// ─── Commission Rate ──────────────────────────────────────────────────────────

router.get("/admin/commission-rate", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key='commission_rate'`);
  const rate = parseFloat(r.rows[0]?.value ?? "5");
  res.json({ rate: isNaN(rate) ? 5 : rate });
});

router.patch("/admin/commission-rate", async (req: Request, res: Response): Promise<void> => {
  const { rate } = req.body as { rate: number };
  const n = parseFloat(String(rate));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    res.status(400).json({ error: "Rate must be a number between 0 and 100" });
    return;
  }
  await setConfig("commission_rate", n.toFixed(2));
  res.json({ ok: true, rate: n });
});

// ─── GST Rate ─────────────────────────────────────────────────────────────────

router.get("/admin/gst-rate", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key='gst_rate'`);
  const rate = parseFloat(r.rows[0]?.value ?? "18");
  res.json({ rate: isNaN(rate) ? 18 : rate });
});

router.patch("/admin/gst-rate", async (req: Request, res: Response): Promise<void> => {
  const { rate } = req.body as { rate: number };
  const n = parseFloat(String(rate));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    res.status(400).json({ error: "Rate must be a number between 0 and 100" });
    return;
  }
  await setConfig("gst_rate", n.toFixed(2));
  res.json({ ok: true, rate: n });
});

// Public endpoints for forms
router.get("/platform-config/deal", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`, [[...DEAL_KEYS, "commission_rate", "gst_rate"]]);
  const settings: Record<string, string> = {};
  for (const row of r.rows) settings[row.key] = row.value;
  settings.min_timeline_days = settings.min_timeline_days ?? "14";
  settings.timeline_description_text = settings.timeline_description_text ?? "Allow enough time for the creator to plan, film, and deliver quality content.";
  settings.max_deal_finalize_days = settings.max_deal_finalize_days ?? "3";
  settings.require_courier_awb = settings.require_courier_awb ?? "false";
  settings.max_script_brief_chars = settings.max_script_brief_chars ?? "2000";
  settings.max_revision_brief_chars = settings.max_revision_brief_chars ?? "2000";
  settings.commission_rate = settings.commission_rate ?? "5";
  settings.gst_rate = settings.gst_rate ?? "18";
  settings.first_deal_discount_percent = settings.first_deal_discount_percent ?? "20";
  settings.brand_payment_window_days = settings.brand_payment_window_days ?? "7";
  res.json(settings);
});

// ─── Campaign Settings ────────────────────────────────────────────────────────

const CAMPAIGN_KEYS = [
  "min_campaign_days", "max_campaign_days", "default_campaign_days",
  "min_campaign_price", "max_campaign_slots", "campaign_credits_cost",
  "campaign_approval_required", "campaign_confirmation_hours",
  "min_barter_days", "max_barter_days", "barter_credits_cost",
  "min_barter_product_value", "max_barter_slots",
];

const CAMPAIGN_DEFAULTS: Record<string, string> = {
  min_campaign_days: "1", max_campaign_days: "30", default_campaign_days: "5",
  min_campaign_price: "100", max_campaign_slots: "50", campaign_credits_cost: "0",
  campaign_approval_required: "false", campaign_confirmation_hours: "72",
  min_barter_days: "7", max_barter_days: "60", barter_credits_cost: "10",
  min_barter_product_value: "0", max_barter_slots: "20",
};

router.get("/admin/campaign-settings", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`, [CAMPAIGN_KEYS]);
  const settings: Record<string, string> = { ...CAMPAIGN_DEFAULTS };
  for (const row of r.rows) settings[row.key] = row.value;
  res.json(settings);
});

router.patch("/admin/campaign-settings", async (req: Request, res: Response): Promise<void> => {
  const updates = req.body as Record<string, string>;
  const CREDIT_COST_KEYS = ["campaign_credits_cost", "barter_credits_cost"];
  let creditCostChanged = false;
  for (const key of Object.keys(updates)) {
    if (!CAMPAIGN_KEYS.includes(key)) continue;
    // Confirmation window must be a whole number of hours, at least 1.
    if (key === "campaign_confirmation_hours") {
      const h = parseInt(String(updates[key]), 10);
      if (isNaN(h) || h < 1) { res.status(400).json({ error: "Confirmation window must be at least 1 hour" }); return; }
      await setConfig(key, String(h));
      continue;
    }
    await setConfig(key, String(updates[key]));
    if (CREDIT_COST_KEYS.includes(key)) creditCostChanged = true;
  }
  res.json({ ok: true });
  if (creditCostChanged) activateAllCreditHoldCampaigns().catch(() => {});
});

// Public endpoint
router.get("/platform-config/campaigns", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT key, value FROM "PlatformConfig" WHERE key = ANY($1::text[])`, [CAMPAIGN_KEYS]);
  const settings: Record<string, string> = { ...CAMPAIGN_DEFAULTS };
  for (const row of r.rows) settings[row.key] = row.value;
  res.json(settings);
});

// ─── KYC Fields Config ────────────────────────────────────────────────────────

router.get("/admin/kyc-fields", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(`SELECT * FROM "KYCField" ORDER BY "displayOrder", "createdAt"`);
  res.json(r.rows);
});

router.delete("/admin/kyc-fields/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  await pool.query(`DELETE FROM "KYCField" WHERE id=$1`, [id]);
  res.json({ ok: true });
});

router.post("/admin/kyc-fields", async (req: Request, res: Response): Promise<void> => {
  const { label, fieldType = "TEXT", isRequired = true } = req.body as { label: string; fieldType?: string; isRequired?: boolean };
  if (!label?.trim()) { res.status(400).json({ error: "label required" }); return; }
  const countR = await pool.query(`SELECT COUNT(*) FROM "KYCField" WHERE "isActive"=true`);
  const order = parseInt(countR.rows[0].count) + 1;
  const r = await pool.query(
    `INSERT INTO "KYCField" (id,label,"fieldType","isRequired","isDefault","displayOrder","isActive","createdAt","updatedAt")
     VALUES (gen_random_uuid(),$1,$2,$3,false,$4,true,NOW(),NOW()) RETURNING *`,
    [label.trim(), fieldType, !!isRequired, order]
  );
  res.json(r.rows[0]);
});

router.patch("/admin/kyc-fields/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { label, isRequired, isActive, displayOrder } = req.body;
  const sets: string[] = []; const params: unknown[] = [];
  const addSet = (col: string, val: unknown) => { params.push(val); sets.push(`"${col}"=$${params.length}`); };
  if (label !== undefined) addSet("label", label);
  if (isRequired !== undefined) addSet("isRequired", !!isRequired);
  if (isActive !== undefined) addSet("isActive", !!isActive);
  if (displayOrder !== undefined) addSet("displayOrder", parseInt(displayOrder));
  if (sets.length === 0) { res.status(400).json({ error: "nothing to update" }); return; }
  params.push(id);
  await pool.query(`UPDATE "KYCField" SET ${sets.join(",")}, "updatedAt"=NOW() WHERE id=$${params.length}`, params);
  res.json({ ok: true });
});

// ─── KYC Requests ─────────────────────────────────────────────────────────────
// Frontend uses selected.id as the creatorId

router.get("/admin/kyc-requests", async (req: Request, res: Response): Promise<void> => {
  const { status, page = "1", search = "" } = req.query as Record<string, string>;
  const limit = 20;
  const offset = (Math.max(1, parseInt(page)) - 1) * limit;

  const conditions: string[] = [];
  const params: unknown[] = [];

  // Only show creators who have submitted KYC (SUBMITTED, VERIFIED, REJECTED) unless a specific status is chosen
  if (status && status !== "ALL") {
    params.push(status);
    conditions.push(`c."kycStatus"=$${params.length}`);
  } else {
    conditions.push(`c."kycStatus" IN ('SUBMITTED','VERIFIED','REJECTED')`);
  }

  if (search.trim()) {
    params.push(`%${search.trim().toLowerCase()}%`);
    conditions.push(`LOWER(c."instagramHandle") LIKE $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const countParams = [...params];

  const [r, countR] = await Promise.all([
    pool.query(
      `SELECT c.id, c.id AS "creatorId", c."fullName", c."instagramHandle", c."profilePhotoUrl", c."kycStatus",
              c."kycSubmittedAt", c."kycRejectionReason",
              (SELECT json_agg(kd ORDER BY kd."createdAt") FROM "KYCData" kd WHERE kd."creatorId"=c.id) as "kycData"
       FROM "Creator" c ${where}
       ORDER BY c."kycSubmittedAt" DESC NULLS LAST
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(`SELECT COUNT(*)::int as total FROM "Creator" c ${where}`, countParams),
  ]);
  res.json({ requests: r.rows, total: countR.rows[0].total, page: parseInt(page), limit });
});

// Approve: POST /admin/kyc-requests/:id/approve
router.post("/admin/kyc-requests/:id/approve", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  await pool.query(
    `UPDATE "Creator" SET "kycStatus"='VERIFIED', "kycRejectionReason"=NULL, "updatedAt"=NOW() WHERE id=$1`,
    [id]
  );
  await createNotification({
    userId: id, userType: "CREATOR", type: "KYC_APPROVED",
    title: "KYC Verified ✓",
    body: "Your KYC documents have been verified. You can now receive payments for your completed campaigns!",
    expiresInDays: 90,
  }).catch(() => {});
  await createPopup({
    userId: id, userType: "CREATOR", type: "KYC_APPROVED",
    title: "KYC Approved!",
    body: "Your KYC has been verified. You can now receive payouts directly to your account.",
    ctaText: "Great, thanks!", ctaPath: "/home-creator/profile#kyc",
    isCelebration: false,
  }).catch(() => {});
  res.json({ ok: true });
});

// Reject: POST /admin/kyc-requests/:id/reject
router.post("/admin/kyc-requests/:id/reject", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { reason } = req.body as { reason: string };
  if (!reason?.trim()) { res.status(400).json({ error: "reason required" }); return; }
  await pool.query(
    `UPDATE "Creator" SET "kycStatus"='REJECTED', "kycRejectionReason"=$1, "updatedAt"=NOW() WHERE id=$2`,
    [reason.trim(), id]
  );
  await createNotification({
    userId: id, userType: "CREATOR", type: "KYC_REJECTED",
    title: "KYC Documents Rejected",
    body: `Your KYC was not approved. Reason: ${reason.trim()}. Please update your documents and resubmit.`,
    emailParams: { reason: reason.trim() },
    expiresInDays: 90,
  }).catch(() => {});
  await createPopup({
    userId: id, userType: "CREATOR", type: "KYC_REJECTED",
    title: "KYC Rejected",
    body: "Your KYC submission was rejected.",
    ctaText: "Resubmit KYC →", ctaPath: "/home-creator/profile#kyc",
    secondCtaText: "Dismiss",
    externalNote: reason.trim(),
    isCelebration: false,
  }).catch(() => {});
  res.json({ ok: true });
});

// ─── Deal Flow Tutorial Video ─────────────────────────────────────────────────

router.get("/admin/deal-tutorial-video", async (_req: Request, res: Response): Promise<void> => {
  const url = await getConfig("deal_tutorial_video_url", "");
  res.json({ url });
});

router.patch("/admin/deal-tutorial-video", async (req: Request, res: Response): Promise<void> => {
  const { url } = req.body as { url: string };
  await setConfig("deal_tutorial_video_url", String(url ?? "").trim());
  res.json({ ok: true });
});

// Public — brand/creator deal page reads this
router.get("/platform-config/deal-tutorial-video", async (_req: Request, res: Response): Promise<void> => {
  const url = await getConfig("deal_tutorial_video_url", "");
  res.json({ url });
});

// ─── Per-deal admin discount (SUPER ADMIN only via adminGuard SUPER_PREFIXES) ──
// POST /admin/deal-discount/:id  { percent: 0..100, reason?: string }
// Absolute, idempotent set of a percentage discount on a brand-payment deal's
// pre-GST base. 0 clears it. Allowed ONLY while status='PENDING_PAYMENT' and the
// deal is non-barter; once the brand pays, amounts freeze on the row and this
// rejects. The creator payout is unaffected (computed from the full subtotal at
// payment); the discount reduces the brand's payable and the platform's take.
router.post("/admin/deal-discount/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const adminId = (req as any).admin?.id ?? (req as any).adminId ?? null;
  const body = (req.body ?? {}) as { percent?: unknown; reason?: unknown };
  const rawPct = Number(body.percent);
  if (!isFinite(rawPct)) { res.status(400).json({ error: "percent must be a number 0–100" }); return; }
  // Clamp to [0,100] and keep at most 2 decimals so the stored value is sane.
  const percent = Math.min(100, Math.max(0, Math.round(rawPct * 100) / 100));
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) || null : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const d = await client.query(
      `SELECT id, status, source, "barterId", "brandId", "totalAgreedValue", "gstRateLocked"
         FROM "Deal" WHERE id=$1 FOR UPDATE`, [id]
    );
    if (d.rows.length === 0) { await client.query("ROLLBACK"); res.status(404).json({ error: "Deal not found" }); return; }
    const deal = d.rows[0];
    if (deal.status !== "PENDING_PAYMENT") {
      await client.query("ROLLBACK");
      res.status(400).json({ error: `Discount can only be changed while payment is pending (deal is ${deal.status}).` });
      return;
    }
    if (deal.source === "BARTER" || deal.barterId) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Barter deals carry no brand payment to discount." });
      return;
    }
    // 0 clears: drop the reason too, but still record who/when the change was made.
    await client.query(
      `UPDATE "Deal"
          SET "discountPercent"=$2, "discountByAdminId"=$3, "discountAt"=NOW(), "discountReason"=$4
        WHERE id=$1`,
      [id, percent, adminId, percent === 0 ? null : reason]
    );
    await client.query("COMMIT");

    // ── Brand-facing notify (post-commit; failures never fail the discount) ──
    // Only the brand that owns the deal, only when a discount is actually applied.
    try {
      const brandId = deal.brandId as string | null;
      if (brandId) {
        // Clear any earlier unseen gift popup for this deal so a re-apply/clear
        // leaves exactly one popup carrying the latest numbers (or none on clear).
        await pool.query(
          `UPDATE "Popup" SET status='DISMISSED'
             WHERE "userId"=$1 AND "userType"='BRAND' AND type='DEAL_DISCOUNT'
               AND "relatedEntityId"=$2 AND status='PENDING'`,
          [brandId, id]
        );

        if (percent > 0) {
          const round2 = (n: number) => +n.toFixed(2);
          const subtotal = Number(deal.totalAgreedValue) || 0;
          let gstRate = Number(deal.gstRateLocked);
          if (!isFinite(gstRate) || gstRate <= 0) {
            const g = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key='gst_rate'`);
            gstRate = g.rows.length ? Number(g.rows[0].value) : 18;
            if (!isFinite(gstRate) || gstRate <= 0) gstRate = 18;
          }
          // Mirror computeDirectDealAmounts rounding so the numbers match the UI.
          const prevTotal = round2(subtotal + round2(subtotal * gstRate / 100));
          const discBase = round2(subtotal * (1 - percent / 100));
          const newTotal = round2(discBase + round2(discBase * gstRate / 100));
          const inr = (n: number) => n.toLocaleString("en-IN");

          await createNotification({
            userId: brandId, userType: "BRAND", type: "DEAL_DISCOUNT",
            title: "🎉 Discount applied to your deal",
            body: `Good news! Collabry applied a ${percent}% discount on your deal. Previous: ₹${inr(prevTotal)} → Now: ₹${inr(newTotal)}. Your creator still receives their full payment — we've reduced our own fee, not theirs. 💛`,
            relatedEntityType: "Deal", relatedEntityId: id,
            // WhatsApp "Brands_discount" — plain numbers, the template carries the ₹.
            emailParams: { discount_percent: percent, previous_price: inr(prevTotal), new_price: inr(newTotal) },
          });
          await createPopup({
            userId: brandId, userType: "BRAND", type: "DEAL_DISCOUNT",
            title: "A little gift from Collabry",
            body: `We've applied a ${percent}% discount on your deal. Previous ₹${inr(prevTotal)} → Now ₹${inr(newTotal)}. Your creator's payment stays exactly the same — we've simply taken less for ourselves. 💛`,
            ctaText: "Got it", ctaPath: "", isCelebration: true,
            relatedEntityId: id,
            // Structured numbers for GlobalPopup's dedicated discount box.
            externalNote: JSON.stringify({ pct: percent, prev: prevTotal, now: newTotal }),
          });
        }
      }
    } catch (notifyErr: any) {
      // Best-effort: the discount is already committed; log and move on.
      console.error("deal-discount notify failed", { dealId: id, err: notifyErr?.message });
    }

    res.json({ ok: true, dealId: id, discountPercent: percent });
  } catch (e: any) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: e?.message ?? "Failed to set discount" });
  } finally { client.release(); }
});

// ─── All Deals (for Deal Management page) ────────────────────────────────────
router.get("/admin/deals", async (req: Request, res: Response): Promise<void> => {
  const { status, source, search } = req.query as { status?: string; source?: string; search?: string };
  const { page, limit, offset, wantsPaging } = readDealPaging(req);
  const where: string[] = [];
  const vals: unknown[] = [];
  if (status && status !== "ALL") {
    // "Refunded" is not a stored status — a refund leaves status='CANCELLED'
    // and records itself on payoutStatus/escrowStatus. The badge shows those
    // deals as Refunded, so the filter has to match on the same signal.
    if (status === "REFUNDED") {
      where.push(`(d."payoutStatus"='REFUNDED_TO_BRAND' OR d."escrowStatus"='REFUNDED')`);
    } else if (status === "CANCELLED") {
      // ...and a plain cancellation is the one that is *not* a refund.
      vals.push(status);
      where.push(`d.status=$${vals.length} AND COALESCE(d."payoutStatus",'') <> 'REFUNDED_TO_BRAND' AND COALESCE(d."escrowStatus",'') <> 'REFUNDED'`);
    } else {
      vals.push(status);
      where.push(`d.status=$${vals.length}`);
    }
  }
  if (source && source !== "ALL") { vals.push(source); where.push(`d.source=$${vals.length}`); }
  if (search?.trim()) {
    vals.push(`%${search.trim()}%`);
    const i = vals.length;
    /* b."companyName" used to be listed here, but Brand has no such column —
       it only exists as an output alias for brandName in other routes' JSON.
       Postgres therefore raised 42703 (undefined_column) on EVERY search, the
       endpoint 500'd, and the client rendered that as "no results". Searching
       brandName + email matches the working brand search in adminBrands.ts.
       ILIKE is already a case-insensitive partial match. */
    where.push(`(b."brandName" ILIKE $${i} OR b.email ILIKE $${i} OR cr."instagramHandle" ILIKE $${i} OR cr."fullName" ILIKE $${i} OR d."orderId" ILIKE $${i})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // Only paid for when the client asks to page; the legacy array path keeps
  // its single query.
  let total = 0;
  if (wantsPaging) {
    const countRow = await pool.query(
      `SELECT COUNT(*)::int AS c
         FROM "Deal" d
         LEFT JOIN "Brand" b ON b.id = d."brandId"
         LEFT JOIN "Creator" cr ON cr.id = d."creatorId"
         ${whereSql}`,
      vals
    );
    total = countRow.rows[0]?.c ?? 0;
  }

  vals.push(limit, offset);
  const limitSql = `LIMIT $${vals.length - 1} OFFSET $${vals.length}`;

  const r = await pool.query(
    `WITH config AS (
       SELECT
         COALESCE(MAX(CASE WHEN key='commission_rate' THEN value::numeric END), 5) AS comm_rate,
         COALESCE(MAX(CASE WHEN key='gst_rate' THEN value::numeric END), 18) AS gst_rate
       FROM "PlatformConfig" WHERE key IN ('commission_rate','gst_rate')
     )
     SELECT d.id, d.source, d.status, d."escrowStatus", d."totalAgreedValue",
            d."orderId",
            -- Admin discount on the pre-GST base. Read through to_jsonb so the query
            -- still runs if 006_deal_discount.sql has not been applied yet (missing
            -- key → NULL → 0). Clamped defensively to [0,100].
            LEAST(100, GREATEST(0, COALESCE((to_jsonb(d) ->> 'discountPercent')::numeric, 0))) AS "discountPercent",
            ROUND(d."totalAgreedValue"
              * LEAST(100, GREATEST(0, COALESCE((to_jsonb(d) ->> 'discountPercent')::numeric, 0))) / 100.0, 2) AS "discountAmount",
            d."totalAgreedValue" AS "originalSubtotal",
            (to_jsonb(d) ->> 'discountReason') AS "discountReason",
            (to_jsonb(d) ->> 'discountAt')::timestamptz AS "discountAt",
            -- Before payment totalPayable/gstAmount are NULL; fall back to the
            -- DISCOUNTED base so the admin list matches what the brand will pay.
            COALESCE(d."totalPayable",
              ROUND(d."totalAgreedValue"
                * (1 - LEAST(100, GREATEST(0, COALESCE((to_jsonb(d) ->> 'discountPercent')::numeric, 0))) / 100.0)
                * (1 + COALESCE(d."gstRateLocked", cfg.gst_rate) / 100.0), 2)
            ) AS "totalPayable",
            COALESCE(d."gstAmount",
              ROUND(d."totalAgreedValue"
                * (1 - LEAST(100, GREATEST(0, COALESCE((to_jsonb(d) ->> 'discountPercent')::numeric, 0))) / 100.0)
                * COALESCE(d."gstRateLocked", cfg.gst_rate) / 100.0, 2)
            ) AS "gstAmount",
            COALESCE(d."commissionRateLocked", d."commissionRate", cfg.comm_rate) AS "commissionRate",
            COALESCE(d."gstRateLocked", cfg.gst_rate) AS "gstRate",
            -- Creator payout is UNCHANGED by the discount — always full subtotal.
            COALESCE(d."creatorPayout",
              ROUND(d."totalAgreedValue" * (1 - COALESCE(d."commissionRateLocked", d."commissionRate", cfg.comm_rate) / 100.0), 2)
            ) AS "creatorPayout",
            d."payoutStatus", d."paidAmount", d."payoutAdjustmentReason",
            d."refundAmount", d."refundReason",
            -- Deal Results → WhatsApp (admin-entered, 7-day brand message).
            d."verifiedViews", d."amountSpent", d."resultSent", d."resultSentAt",
            d."timelineDays", d."reelCount", d."storyCount", d."postCount", d."createdAt",
            -- Lets the admin card separate "brand still owes payment" from
            -- "this deal died unpaid": the expiry sweep never touches
            -- PENDING_PAYMENT, so the status alone cannot say which it is.
            d."paymentDeadlineAt",
            /* Read through to_jsonb rather than d."stageUpdatedAt" so this
               query still runs on a database where 001_deal_stage_tracking.sql
               has not been applied yet — a missing key yields NULL instead of
               erroring the whole endpoint. Lets the API and the migration ship
               in either order. */
            (to_jsonb(d) ->> 'stageUpdatedAt')::timestamptz AS "stageUpdatedAt",
            d."campaignId", d."barterId",
            b.id AS "brandId", b."brandName",
            cr.id AS "creatorId", cr."fullName" AS "creatorName", cr."instagramHandle" AS "creatorHandle",
            COALESCE(c.name, bc.name, '—') AS "campaignName",
            cat.name AS "categoryName",
            ib."imageUrl" AS "brandInvoiceUrl",
            ic."imageUrl" AS "creatorInvoiceUrl"
       FROM "Deal" d
       CROSS JOIN config cfg
       LEFT JOIN "Brand" b ON b.id = d."brandId"
       LEFT JOIN "Creator" cr ON cr.id = d."creatorId"
       LEFT JOIN "Campaign" c ON c.id = d."campaignId"
       LEFT JOIN "BarterCampaign" bc ON bc.id = d."barterId"
       LEFT JOIN "Invoice" ib ON ib."referenceId"=d.id AND ib."recipientType"='BRAND'
       LEFT JOIN "Invoice" ic ON ic."referenceId"=d.id AND ic."recipientType"='CREATOR'
       LEFT JOIN "Category" cat ON cat.id = b."categoryId"
       ${whereSql}
       -- id breaks createdAt ties so paging is stable and a deal's page number
       -- can be computed deterministically (see /admin/deals/:id/page).
       ORDER BY d."createdAt" DESC, d.id DESC
       ${limitSql}`,
    vals
  );
  res.json(wantsPaging
    ? { deals: r.rows, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) }
    : r.rows);
});

/* Which page of the unfiltered All Deals list contains this deal?
 * Lets the bell jump straight to a deal that is not on the current page,
 * instead of fudging it through the search box. Computed against the same
 * ORDER BY the list uses (createdAt DESC, id DESC) with no filters applied,
 * which matches the client clearing filters before it jumps. */
router.get("/admin/deals/:id/page", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? DEALS_PAGE_SIZE), 10) || DEALS_PAGE_SIZE));
  const r = await pool.query(
    `SELECT COUNT(*)::int AS ahead
       FROM "Deal" x, "Deal" t
      WHERE t.id = $1
        AND (x."createdAt", x.id) > (t."createdAt", t.id)`,
    [id]
  );
  if (r.rowCount === 0) { res.status(404).json({ error: "Deal not found" }); return; }
  const ahead = r.rows[0]?.ahead ?? 0;
  res.json({ page: Math.floor(ahead / limit) + 1, position: ahead + 1 });
});

/* ── Admin deal stage-change feed ──────────────────────────────────────────
 * Rows come from the DealStageEvent table written by the trigger in
 * 001_deal_stage_tracking.sql. There is no admin notification system to hook
 * into (Notification is per CREATOR/BRAND, AdminActionLog is an audit trail of
 * admin-initiated actions), so this is the whole mechanism: read the log,
 * newest first, and stamp seenAt when admin looks at it.
 *
 * Postgres raises 42P01 (undefined_table) until the migration is applied, so
 * both handlers treat that as "no events yet" instead of failing the page. */
const UNDEFINED_TABLE = "42P01";

router.get("/admin/deal-stage-events", async (req: Request, res: Response): Promise<void> => {
  const limit = Math.min(50, Math.max(1, parseInt(String(req.query["limit"] ?? 20), 10) || 20));
  try {
    const [events, unseen] = await Promise.all([
      /* One row per deal — its latest change. A deal that bounced A→B→A would
         otherwise fill the bell with rows for the same card. `hasUnseen` is
         true when ANY event for that deal is still unseen, so the row (and the
         matching card highlight) stays lit until admin actually acknowledges
         that deal. */
      pool.query(
        `SELECT t.* FROM (
           SELECT DISTINCT ON (e."dealId")
                  e.id, e."dealId", e."fromStage", e."toStage", e."changedAt", e."seenAt",
                  d.source, d."orderId",
                  b."brandName", cr."instagramHandle" AS "creatorHandle",
                  EXISTS (
                    SELECT 1 FROM "DealStageEvent" x
                     WHERE x."dealId" = e."dealId" AND x."seenAt" IS NULL
                  ) AS "hasUnseen"
             FROM "DealStageEvent" e
             LEFT JOIN "Deal" d     ON d.id  = e."dealId"
             LEFT JOIN "Brand" b    ON b.id  = d."brandId"
             LEFT JOIN "Creator" cr ON cr.id = d."creatorId"
            ORDER BY e."dealId", e."changedAt" DESC
         ) t
         ORDER BY t."changedAt" DESC
         LIMIT $1`,
        [limit]
      ),
      // Badge counts DEALS needing attention, matching one-row-per-deal above.
      pool.query(`SELECT COUNT(DISTINCT "dealId")::int AS c FROM "DealStageEvent" WHERE "seenAt" IS NULL`),
    ]);
    res.json({ events: events.rows, unseen: unseen.rows[0]?.c ?? 0, available: true });
  } catch (e: any) {
    if (e?.code === UNDEFINED_TABLE) { res.json({ events: [], unseen: 0, available: false }); return; }
    throw e;
  }
});

router.post("/admin/deal-stage-events/seen", async (req: Request, res: Response): Promise<void> => {
  /* Acknowledgement is per deal: admin clears a deal by clicking its card or
     its bell row, which is what removes that card's highlight. `dealId` marks
     every outstanding event for that one deal. `before` (mark everything up to
     a timestamp) is kept for the bulk "mark all" affordance. */
  const { dealId, before } = req.body as { dealId?: string; before?: string };
  try {
    if (dealId) {
      const r = await pool.query(
        `UPDATE "DealStageEvent" SET "seenAt" = NOW() WHERE "dealId" = $1 AND "seenAt" IS NULL`,
        [dealId]
      );
      res.json({ ok: true, marked: r.rowCount ?? 0 });
      return;
    }
    const cutoff = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : new Date();
    const r = await pool.query(
      `UPDATE "DealStageEvent" SET "seenAt" = NOW()
        WHERE "seenAt" IS NULL AND "changedAt" <= $1`,
      [cutoff]
    );
    res.json({ ok: true, marked: r.rowCount ?? 0 });
  } catch (e: any) {
    if (e?.code === UNDEFINED_TABLE) { res.json({ ok: true, marked: 0, available: false }); return; }
    throw e;
  }
});

// ── GET /api/admin/credit-purchases ──
router.get("/admin/credit-purchases", async (req: Request, res: Response): Promise<void> => {
  const { search } = req.query as { search?: string };
  const where: string[] = [];
  const vals: unknown[] = [];
  vals.push("PURCHASED");
  where.push(`ct."transactionType"=$${vals.length}`);
  if (search?.trim()) {
    vals.push(`%${search.trim()}%`);
    const i = vals.length;
    where.push(`(b."brandName" ILIKE $${i} OR b.email ILIKE $${i} OR ct."orderId" ILIKE $${i})`);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const r = await pool.query(
    `SELECT ct.id, ct."orderId", ct.credits, ct."amountInr", ct."gstAmountInr", ct."createdAt",
            ct."balanceAfter",
            b.id AS "brandId", b."brandName", b.email AS "brandEmail",
            i."imageUrl" AS "invoiceUrl"
     FROM "CreditTransaction" ct
     LEFT JOIN "Brand" b ON b.id = ct."brandId"
     LEFT JOIN "Invoice" i ON i."referenceId"=ct.id AND i."recipientType"='BRAND'
     ${whereSql}
     ORDER BY ct."createdAt" DESC
     LIMIT 500`,
    vals
  );
  res.json(r.rows);
});

// ── POST /api/admin/invoices/upload ──
router.post("/admin/invoices/upload", async (req: Request, res: Response): Promise<void> => {
  const { referenceId, recipientType, recipientId, image, type } = req.body ?? {};
  if (!referenceId || !recipientType || !recipientId || !image || !type) {
    res.status(400).json({ error: "referenceId, recipientType, recipientId, image, type are required" });
    return;
  }
  const validTypes = ["DEAL_BRAND", "DEAL_CREATOR", "CREDIT_PURCHASE"];
  const validRecipientTypes = ["BRAND", "CREATOR"];
  if (!validTypes.includes(type)) { res.status(400).json({ error: "Invalid type" }); return; }
  if (!validRecipientTypes.includes(recipientType)) { res.status(400).json({ error: "Invalid recipientType" }); return; }
  if (typeof image !== "string" || image.length < 10) { res.status(400).json({ error: "Invalid image data" }); return; }
  if (image.length > 10_000_000) { res.status(400).json({ error: "Image too large (max ~7MB)" }); return; }

  // Guard: creator invoice can only be uploaded after creator has been paid (payoutStatus=RELEASED)
  if (type === "DEAL_CREATOR") {
    const dealRow = await pool.query(
      `SELECT id, COALESCE("payoutStatus", 'PENDING') AS "payoutStatus" FROM "Deal" WHERE id = $1`,
      [referenceId]
    );
    if (dealRow.rows.length === 0) { res.status(404).json({ error: "Deal not found" }); return; }
    if (dealRow.rows[0].payoutStatus !== "RELEASED") {
      res.status(400).json({ error: "Creator invoice can only be uploaded after creator payout is released" });
      return;
    }
  }

  let imageUrl: string;
  try {
    const mimeMatch = image.match(/^data:([^;]+);/);
    const contentType = mimeMatch ? mimeMatch[1] : "image/jpeg";
    const ext = contentType.includes("pdf") ? "pdf" : contentType.includes("png") ? "png" : "jpg";
    const base64Data = image.includes(",") ? image.split(",")[1]! : image;
    const buffer = Buffer.from(base64Data, "base64");
    imageUrl = await uploadPrivate({
      key: `invoices/${randomUUID()}.${ext}`,
      body: buffer,
      contentType,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message ?? "Upload failed" });
    return;
  }

  const invoiceInsert = await pool.query(
    `INSERT INTO "Invoice" (id, type, "referenceId", "recipientType", "recipientId", "imageUrl", "uploadedAt", notified, "invoicePopupSeen")
     VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, NOW(), false, false)
     RETURNING id`,
    [type, referenceId, recipientType, recipientId, imageUrl]
  );
  const invoiceId: string | null = invoiceInsert.rows[0]?.id ?? null;

  // Resolve orderId for notification copy
  let orderId = referenceId.slice(0, 8).toUpperCase();
  if (type === "DEAL_BRAND" || type === "DEAL_CREATOR") {
    const dealRow = await pool.query(`SELECT "orderId" FROM "Deal" WHERE id = $1`, [referenceId]);
    if (dealRow.rows[0]?.orderId) orderId = dealRow.rows[0].orderId as string;
  } else if (type === "CREDIT_PURCHASE") {
    const ctRow = await pool.query(`SELECT "orderId" FROM "CreditTransaction" WHERE id = $1`, [referenceId]);
    if (ctRow.rows[0]?.orderId) orderId = ctRow.rows[0].orderId as string;
  }

  const filename =
    type === "DEAL_CREATOR" ? `Collabry-Payout-${orderId}.pdf`
    : type === "DEAL_BRAND"  ? `Collabry-Deal-${orderId}.pdf`
    : `Collabry-Credits-${orderId}.pdf`;

  const notifBody = `Your invoice for deal ${orderId} is ready.`;
  const popupBody = `Your invoice for deal ${orderId} has been uploaded and is ready to download.`;

  await createNotification({
    userId: recipientId as string,
    userType: recipientType as "BRAND" | "CREATOR",
    type: "INVOICE_READY",
    title: "Your Invoice is Ready",
    body: notifBody,
    relatedEntityType: "Invoice",
    relatedEntityId: invoiceId,
  });

  await createPopup({
    userId: recipientId as string,
    userType: recipientType as "CREATOR" | "BRAND",
    type: "INVOICE_READY",
    title: "Your Invoice is Ready",
    body: popupBody,
    ctaText: "Download Invoice",
    ctaPath: imageUrl,
    secondCtaText: "Later",
    externalNote: filename,
  });

  if (invoiceId) {
    await pool.query(`UPDATE "Invoice" SET notified = true, "invoicePopupSeen" = true WHERE id = $1`, [invoiceId]);
  }

  res.json({ ok: true, imageUrl });
});

export default router;
