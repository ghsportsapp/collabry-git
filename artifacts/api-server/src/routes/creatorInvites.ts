import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { isWhatsAppEnabled, sendWhatsApp, toWhatsAppNumber } from "../lib/aisensy";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const CAMPAIGN_CONFIG_KEY = "aisensy_creator_invite_campaign";
const DEFAULT_CAMPAIGN = "automation_creator_seleted";

/** Ensure the log table exists (boot-time, idempotent — mirrors migration 023). */
export async function ensureCreatorInviteLogTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "CreatorInviteLog" (
      id                text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "creatorId"       text        NOT NULL,
      "creatorName"     text,
      "instagramHandle" text,
      "brandName"       text        NOT NULL,
      "campaignName"    text        NOT NULL,
      "adminId"         text        NOT NULL,
      status            text        NOT NULL,
      "messageId"       text,
      "errorText"       text,
      "createdAt"       timestamptz NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "CreatorInviteLog_createdAt_idx" ON "CreatorInviteLog" ("createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "CreatorInviteLog_creatorId_idx" ON "CreatorInviteLog" ("creatorId")`);
}

async function getCampaignName(): Promise<string> {
  const r = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key=$1`, [CAMPAIGN_CONFIG_KEY]);
  const v = (r.rows[0]?.value as string | undefined)?.trim();
  return v || DEFAULT_CAMPAIGN;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ─── Config: read the configured AiSensy campaign name ──────────────────────────
router.get("/admin/creator-invites/config", async (_req: Request, res: Response): Promise<void> => {
  res.json({ campaignName: await getCampaignName(), default: DEFAULT_CAMPAIGN });
});

// ─── Config: update the AiSensy campaign name (admin-editable, no deploy) ────────
router.patch("/admin/creator-invites/config", async (req: Request, res: Response): Promise<void> => {
  const raw = String((req.body ?? {}).campaignName ?? "").trim();
  if (!raw) { res.status(400).json({ error: "Campaign name cannot be empty" }); return; }
  await pool.query(
    `INSERT INTO "PlatformConfig" (id,key,value,description,"updatedAt")
     VALUES (gen_random_uuid(),$1,$2,''::text,NOW())
     ON CONFLICT (key) DO UPDATE SET value=$2,"updatedAt"=NOW()`,
    [CAMPAIGN_CONFIG_KEY, raw]
  );
  res.json({ ok: true, campaignName: raw });
});

// ─── Search ACTIVE creators by username ─────────────────────────────────────────
// Returns only what the invite UI needs plus a hasPhone flag (never the raw number).
router.get("/admin/creator-invites/search", async (req: Request, res: Response): Promise<void> => {
  const q = String(req.query["q"] ?? "").trim();
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? "50"), 10) || 50));
  if (!q) { res.json({ creators: [] }); return; }

  const result = await pool.query(
    `SELECT id, "fullName", "instagramHandle", "followerCount", "profilePhotoUrl",
            ("phone" IS NOT NULL
              AND length(regexp_replace("phone", '\\D', '', 'g')) >= 10) AS "hasPhone"
       FROM "Creator"
      WHERE status='ACTIVE' AND "instagramHandle" ILIKE '%'||$1||'%'
      ORDER BY "followerCount" DESC NULLS LAST
      LIMIT $2`,
    [q, limit]
  );
  res.json({ creators: result.rows });
});

// ─── Match a list of usernames to ACTIVE creators (for CSV bulk-select) ─────────
router.post("/admin/creator-invites/match-usernames", async (req: Request, res: Response): Promise<void> => {
  const raw = Array.isArray((req.body ?? {}).usernames) ? ((req.body as any).usernames as unknown[]) : [];

  // Normalize: trim, strip a leading @, lowercase; drop blanks; dedupe (preserve order).
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const u of raw) {
    if (typeof u !== "string") continue;
    const n = u.trim().replace(/^@+/, "").toLowerCase();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    normalized.push(n);
  }

  if (normalized.length === 0) { res.json({ matched: [], notFound: [] }); return; }
  if (normalized.length > 1000) { res.status(400).json({ error: "Too many usernames (max 1000 per upload)." }); return; }

  // Match ACTIVE creators case-insensitively on instagramHandle (same scope as search).
  const result = await pool.query(
    `SELECT id, "fullName", "instagramHandle",
            ("phone" IS NOT NULL
              AND length(regexp_replace("phone", '\\D', '', 'g')) >= 10) AS "hasPhone"
       FROM "Creator"
      WHERE status='ACTIVE' AND lower("instagramHandle") = ANY($1::text[])`,
    [normalized]
  );

  const matched = result.rows;
  const foundHandles = new Set<string>(matched.map((r: any) => String(r.instagramHandle).toLowerCase()));
  const notFound = normalized.filter((n) => !foundHandles.has(n));

  res.json({ matched, notFound });
});

// ─── Bulk send WhatsApp invites ─────────────────────────────────────────────────
router.post("/admin/creator-invites/send", async (req: Request, res: Response): Promise<void> => {
  const adminId = (req as any).adminId as string;
  const body = (req.body ?? {}) as { creatorIds?: unknown; brandName?: unknown; campaignName?: unknown };

  const creatorIds = Array.isArray(body.creatorIds)
    ? (body.creatorIds as unknown[]).filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];
  const brandName = String(body.brandName ?? "").trim();
  const campaignName = String(body.campaignName ?? "").trim();

  if (creatorIds.length === 0) { res.status(400).json({ error: "Select at least one creator" }); return; }
  if (!brandName) { res.status(400).json({ error: "Brand name is required" }); return; }
  if (!campaignName) { res.status(400).json({ error: "Campaign name is required" }); return; }

  // Fail clean and send NOTHING if the channel is off or the campaign is unset.
  const aisensyCampaign = await getCampaignName();
  if (!isWhatsAppEnabled() || !aisensyCampaign) {
    res.status(400).json({ error: "WhatsApp is currently disabled or the invite campaign is not configured. No messages were sent." });
    return;
  }

  // Load the selected ACTIVE creators (ignore any id that isn't an active creator).
  const creatorsR = await pool.query(
    `SELECT id, "fullName", "instagramHandle", "phone"
       FROM "Creator"
      WHERE status='ACTIVE' AND id = ANY($1::text[])`,
    [creatorIds]
  );

  let sent = 0, failed = 0, skippedNoPhone = 0;

  const logRow = async (c: any, status: string, messageId: string | null, errorText: string | null) => {
    await pool.query(
      `INSERT INTO "CreatorInviteLog"
        (id,"creatorId","creatorName","instagramHandle","brandName","campaignName","adminId",status,"messageId","errorText","createdAt")
       VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())`,
      [c.id, (c.fullName ?? c.instagramHandle ?? null), c.instagramHandle ?? null, brandName, campaignName, adminId, status, messageId, errorText]
    ).catch((e) => logger.error({ err: e, creatorId: c.id }, "CreatorInviteLog insert failed"));
  };

  for (let i = 0; i < creatorsR.rows.length; i++) {
    const c = creatorsR.rows[i];
    const creatorName = (c.fullName as string | null | undefined)?.trim() || (c.instagramHandle as string) || "Creator";
    const destination = toWhatsAppNumber(c.phone as string | null | undefined);

    if (!destination) {
      skippedNoPhone++;
      await logRow(c, "SKIPPED_NO_PHONE", null, null);
      continue;
    }

    try {
      const messageId = await sendWhatsApp({
        campaignName: aisensyCampaign,
        destination,
        userName: creatorName,
        templateParams: [creatorName, brandName, campaignName],
        source: "collabry-creator-invite",
      });
      sent++;
      await logRow(c, "SENT", messageId, null);
    } catch (e) {
      failed++;
      await logRow(c, "FAILED", null, e instanceof Error ? e.message : String(e));
      logger.error({ err: e, creatorId: c.id }, "Creator invite WhatsApp send failed");
    }

    // Rate-limit cushion between sends (skip after the last one).
    if (i < creatorsR.rows.length - 1) await sleep(200);
  }

  res.json({ sent, failed, skippedNoPhone, total: creatorsR.rows.length });
});

// ─── Send history (paginated, newest-first, with admin name) ────────────────────
router.get("/admin/creator-invites/history", async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, parseInt(String(req.query["page"] ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? "30"), 10) || 30));
  const offset = (page - 1) * limit;

  const [rowsR, countR] = await Promise.all([
    pool.query(
      `SELECT l.id, l."creatorId", l."creatorName", l."instagramHandle", l."brandName",
              l."campaignName", l.status, l."messageId", l."errorText", l."createdAt",
              a.name AS "adminName", a.username AS "adminUsername", a.email AS "adminEmail"
         FROM "CreatorInviteLog" l
         LEFT JOIN "Admin" a ON a.id = l."adminId"
        ORDER BY l."createdAt" DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
    pool.query(`SELECT COUNT(*) FROM "CreatorInviteLog"`),
  ]);

  res.json({ history: rowsR.rows, total: parseInt(countR.rows[0].count, 10), page });
});

// ─── History grouped by brand + campaign (newest activity first, paginated) ─────
router.get("/admin/creator-invites/history/groups", async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, parseInt(String(req.query["page"] ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? "20"), 10) || 20));
  const offset = (page - 1) * limit;

  const [rowsR, countR] = await Promise.all([
    pool.query(
      `SELECT "brandName", "campaignName",
              COUNT(*)::int AS total,
              SUM(CASE WHEN status='SENT' THEN 1 ELSE 0 END)::int AS sent,
              SUM(CASE WHEN status='SKIPPED_NO_PHONE' THEN 1 ELSE 0 END)::int AS skipped,
              SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END)::int AS failed,
              MAX("createdAt") AS "lastSentAt"
         FROM "CreatorInviteLog"
        GROUP BY "brandName", "campaignName"
        ORDER BY "lastSentAt" DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM (SELECT 1 FROM "CreatorInviteLog" GROUP BY "brandName","campaignName") g`),
  ]);

  res.json({ groups: rowsR.rows, total: countR.rows[0].count, page });
});

// ─── Drill-down: rows for one exact brand + campaign (newest-first, paginated) ──
router.get("/admin/creator-invites/history/detail", async (req: Request, res: Response): Promise<void> => {
  const brandName = String(req.query["brandName"] ?? "");
  const campaignName = String(req.query["campaignName"] ?? "");
  const page = Math.max(1, parseInt(String(req.query["page"] ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] ?? "30"), 10) || 30));
  const offset = (page - 1) * limit;

  if (!brandName || !campaignName) { res.json({ detail: [], total: 0, page }); return; }

  const [rowsR, countR] = await Promise.all([
    pool.query(
      `SELECT l.id, l."creatorName", l."instagramHandle", l.status, l."errorText", l."createdAt",
              a.name AS "adminName", a.username AS "adminUsername", a.email AS "adminEmail"
         FROM "CreatorInviteLog" l
         LEFT JOIN "Admin" a ON a.id = l."adminId"
        WHERE l."brandName" = $1 AND l."campaignName" = $2
        ORDER BY l."createdAt" DESC
        LIMIT $3 OFFSET $4`,
      [brandName, campaignName, limit, offset]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM "CreatorInviteLog" WHERE "brandName" = $1 AND "campaignName" = $2`,
      [brandName, campaignName]
    ),
  ]);

  res.json({ detail: rowsR.rows, total: countR.rows[0].count, page });
});

export default router;
