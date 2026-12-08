import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { isWhatsAppEnabled, sendWhatsApp, toWhatsAppNumber } from "../lib/aisensy";
import { logger } from "../lib/logger";

/* Brand-landing lead capture.
   - PUBLIC  POST /leads            — logged-out exit-intent popup submits a WhatsApp number.
   - ADMIN   GET  /admin/leads      — list captured leads (RBAC section "leads").
   - ADMIN   PATCH /admin/leads/:id — flip status NEW ⇄ CONTACTED.

   Raw SQL against the "Lead" table (migrations/021_brand_landing_leads.sql).
   Every query is guarded so that if the migration hasn't run yet the API
   degrades gracefully — reads return empty, the public submit returns a clean
   503 — and NEVER crashes the public landing page or an admin screen. */

const router: IRouter = Router();

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const cap = (v: string, n: number): string => (v.length > n ? v.slice(0, n) : v);
// Postgres "undefined_table" / "undefined_column" — migration not applied yet.
const missingSchema = (e: any) => e?.code === "42P01" || e?.code === "42703";

/** AiSensy campaign for the lead message — env-overridable (pm2 reload, no redeploy). */
const LEAD_CAMPAIGN_DEFAULT = "brand_lead_capture";
function leadCampaign(): string {
  return process.env["AISENSY_LEAD_CAMPAIGN"]?.trim() || LEAD_CAMPAIGN_DEFAULT;
}

// ── Boot: create the table if it doesn't exist (mirrors ensureWhiteGloveTable) ─
export async function ensureLeadTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "Lead" (
      id                text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      phone             text        NOT NULL,
      source            text        NOT NULL DEFAULT 'brand-landing-exit-intent',
      referrer          text,
      utm               jsonb,
      status            text        NOT NULL DEFAULT 'NEW',
      "whatsappSentAt"  timestamptz,
      "submitCount"     integer     NOT NULL DEFAULT 1,
      "createdAt"       timestamptz NOT NULL DEFAULT NOW(),
      "updatedAt"       timestamptz NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "Lead_phone_uniq" ON "Lead" (phone)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "Lead_createdAt_idx" ON "Lead" ("createdAt" DESC)`);
}

// ── Best-effort in-memory IP sliding-window limiter (5 submits / 10 min) ──────
// Deliberately NOT backed by trust-proxy config — behind a proxy req.ip may
// collapse to one address, so this is a soft cap; the real guards are the
// honeypot, the min-submit-time, server-side validation and the per-phone
// unique index. Memory is bounded by pruning expired entries on each hit.
const RL_WINDOW_MS = 10 * 60 * 1000;
const RL_MAX = 5;
const rlHits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const fresh = (rlHits.get(ip) ?? []).filter(t => now - t < RL_WINDOW_MS);
  if (fresh.length >= RL_MAX) { rlHits.set(ip, fresh); return true; }
  fresh.push(now);
  rlHits.set(ip, fresh);
  // Opportunistic prune so the map can't grow unbounded.
  if (rlHits.size > 5000) {
    for (const [k, v] of rlHits) {
      const keep = v.filter(t => now - t < RL_WINDOW_MS);
      if (keep.length === 0) rlHits.delete(k); else rlHits.set(k, keep);
    }
  }
  return false;
}

// ── Public: submit a lead ─────────────────────────────────────────────────────
router.post("/leads", async (req: Request, res: Response): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  // Honeypot — bots fill every field. Silent success, never stored.
  if (str(body["company_website"])) { res.json({ ok: true }); return; }

  // Min time-to-submit — the popup stamps when it was shown. A near-instant
  // submit is bot-like. Silent success, never stored.
  const elapsedMs = Number(body["elapsedMs"]);
  if (Number.isFinite(elapsedMs) && elapsedMs < 1500) { res.json({ ok: true }); return; }

  // Server-side number validation: must be a dialable Indian mobile.
  const raw = cap(str(body["phone"]), 15);
  const wa = toWhatsAppNumber(raw);               // → 91XXXXXXXXXX or null
  const digits = raw.replace(/\D/g, "");
  const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
  // Accept only a 10-digit Indian mobile (starts 6–9); reject anything else.
  if (!wa || !/^[6-9]\d{9}$/.test(local)) {
    res.status(400).json({ error: "Please enter a valid 10-digit mobile number." });
    return;
  }

  // Best-effort IP rate limit.
  const ip = (req.ip ?? req.socket?.remoteAddress ?? "unknown").toString();
  if (rateLimited(ip)) {
    res.status(429).json({ error: "Too many attempts — please try again later." });
    return;
  }

  const source = cap(str(body["source"]) || "brand-landing-exit-intent", 60);
  const referrer = cap(str(body["referrer"]), 500) || null;
  // utm: only the three known keys, each a short string.
  let utm: Record<string, string> | null = null;
  const rawUtm = body["utm"];
  if (rawUtm && typeof rawUtm === "object") {
    const o: Record<string, string> = {};
    for (const k of ["source", "medium", "campaign"] as const) {
      const v = str((rawUtm as any)[k]);
      if (v) o[k] = cap(v, 120);
    }
    if (Object.keys(o).length) utm = o;
  }

  // Store FIRST (upsert on phone), then fire AiSensy off the result.
  let row: { id: string; isNew: boolean; alreadySent: boolean };
  try {
    const r = await pool.query(
      `INSERT INTO "Lead" (phone, source, referrer, utm)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (phone) DO UPDATE
         SET "submitCount" = "Lead"."submitCount" + 1,
             referrer = COALESCE(EXCLUDED.referrer, "Lead".referrer),
             utm = COALESCE(EXCLUDED.utm, "Lead".utm),
             "updatedAt" = NOW()
       RETURNING id, ("submitCount" = 1) AS "isNew", ("whatsappSentAt" IS NOT NULL) AS "alreadySent"`,
      [local, source, referrer, utm ? JSON.stringify(utm) : null],
    );
    row = r.rows[0];
  } catch (e: any) {
    if (missingSchema(e)) { res.status(503).json({ error: "Lead capture is not available yet." }); return; }
    logger.error({ err: e }, "Lead submit failed");
    res.status(500).json({ error: "Could not submit — please try again." });
    return;
  }

  res.json({ ok: true });

  // Fire-and-forget WhatsApp. Never re-send to a number we've already messaged.
  if (!isWhatsAppEnabled() || row.alreadySent) return;
  const destination = wa;
  void sendWhatsApp({
    campaignName: leadCampaign(),
    destination,
    userName: "Lead",
    templateParams: [],
    source: "collabry-lead-capture",
  })
    .then(async () => {
      await pool.query(`UPDATE "Lead" SET "whatsappSentAt" = NOW() WHERE id = $1`, [row.id]).catch(() => {});
    })
    .catch(err => logger.error({ err, campaign: leadCampaign() }, "Lead WhatsApp send failed"));
});

// ── Admin: list leads, newest first ───────────────────────────────────────────
router.get("/admin/leads", async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT id, phone, source, referrer, utm, status, "whatsappSentAt", "submitCount", "createdAt", "updatedAt"
         FROM "Lead" ORDER BY "createdAt" DESC`,
    );
    res.json(r.rows);
  } catch (e: any) {
    if (missingSchema(e)) { res.json([]); return; }   // migration not run → no leads
    throw e;
  }
});

// ── Admin: set a lead's status (NEW | CONTACTED) ──────────────────────────────
router.patch("/admin/leads/:id", async (req: Request, res: Response): Promise<void> => {
  const id = str(req.params["id"]);
  const status = str((req.body ?? {})["status"]).toUpperCase();
  if (status !== "NEW" && status !== "CONTACTED") {
    res.status(400).json({ error: "Invalid status" });
    return;
  }
  try {
    const r = await pool.query(
      `UPDATE "Lead" SET status = $2, "updatedAt" = NOW() WHERE id = $1 RETURNING id`,
      [id, status],
    );
    if (r.rowCount === 0) { res.status(404).json({ error: "Lead not found" }); return; }
    res.json({ ok: true });
  } catch (e: any) {
    if (missingSchema(e)) { res.status(503).json({ error: "Lead capture is not available yet." }); return; }
    throw e;
  }
});

export default router;
