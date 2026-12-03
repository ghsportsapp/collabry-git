import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { sendDealResult } from "../lib/dealResultsWhatsApp";

// Admin: save a completed deal's campaign results (verified views + amount
// spent). The WhatsApp send itself is handled by sendDealResult / the daily
// sweep in jobs/dealResultsSend.ts.
//
// Auth: mounted under the global adminGuard (routes/index.ts), which gates
// every /admin/* path by JWT + RBAC section. "/admin/deals" → deal-management,
// so this inherits the same gate as pay / refund / dispute. No extra guard here.

const router: IRouter = Router();

const RESULTS_WINDOW_DAYS = 7;

router.post("/admin/deals/:id/campaign-results", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { verifiedViews, amountSpent } = (req.body ?? {}) as {
    verifiedViews?: unknown;
    amountSpent?: unknown;
  };

  // Non-negative integers only. Views and spend are whole numbers.
  const views = Number(verifiedViews);
  const amount = Number(amountSpent);
  const valid = (n: number) => Number.isInteger(n) && n >= 0;
  if (!valid(views) || !valid(amount)) {
    res.status(400).json({ error: "verifiedViews and amountSpent must be non-negative integers." });
    return;
  }

  // Only completed deals, and only while not yet sent — once the message has
  // gone out the values lock (409) and the UI shows them read-only.
  const existing = await pool.query(
    `SELECT status, "resultSent",
            ("completedAt" IS NOT NULL AND "completedAt" <= NOW() - INTERVAL '${RESULTS_WINDOW_DAYS} days') AS "pastWindow"
       FROM "Deal" WHERE id = $1`,
    [id]
  );
  if (existing.rowCount === 0) { res.status(404).json({ error: "Deal not found" }); return; }
  const d = existing.rows[0];
  if (d.status !== "COMPLETED") {
    res.status(400).json({ error: "Campaign results can only be set on completed deals." });
    return;
  }
  if (d.resultSent) {
    res.status(409).json({ error: "The results message has already been sent — values are locked." });
    return;
  }

  await pool.query(
    `UPDATE "Deal" SET "verifiedViews" = $2, "amountSpent" = $3 WHERE id = $1`,
    [id, views, amount]
  );

  // Entered after the 7-day mark already passed → send right now. The sender is
  // idempotent (row lock + resultSent guard), so this can't double-send with
  // the sweep.
  let sent = false;
  if (d.pastWindow) {
    sent = await sendDealResult(id).catch((err) => {
      logger.error({ err, dealId: id }, "Immediate deal-result send failed");
      return false;
    });
  }

  res.json({ ok: true, sent });
});

export default router;
