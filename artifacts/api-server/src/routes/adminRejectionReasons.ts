import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { requireCreator } from "../middleware/requireCreator";
import { requireBrand } from "../middleware/requireBrand";
import {
  listCreatorRejectionReasons, addCreatorRejectionReason,
  updateCreatorRejectionReason, deleteCreatorRejectionReason,
} from "../lib/creatorRejectionReasons";

const router: IRouter = Router();

// ── DEAL reasons ("RejectionReason" table) ──────────────────────────────────
// Used when declining a deal request. Admin side gated by deal-management.

router.get("/admin/rejection-reasons", async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT * FROM "RejectionReason" WHERE "isActive"=true ORDER BY "forRole", "displayOrder", "createdAt"`,
  );
  res.json(r.rows);
});

router.get("/creator/rejection-reasons", requireCreator, async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT id, reason, solution, "displayOrder" FROM "RejectionReason" WHERE "isActive"=true AND "forRole" IN ('CREATOR','BOTH') ORDER BY "displayOrder", "createdAt"`,
  );
  res.json({ reasons: r.rows });
});

router.get("/brand/rejection-reasons", requireBrand, async (_req: Request, res: Response): Promise<void> => {
  const r = await pool.query(
    `SELECT id, reason, solution, "displayOrder" FROM "RejectionReason" WHERE "isActive"=true AND "forRole" IN ('BRAND','BOTH') ORDER BY "displayOrder", "createdAt"`,
  );
  res.json({ reasons: r.rows });
});

router.post("/admin/rejection-reasons", async (req: Request, res: Response): Promise<void> => {
  const { reason, solution, forRole = "CREATOR" } = req.body as { reason?: string; solution?: string; forRole?: string };
  if (!reason?.trim()) { res.status(400).json({ error: "Reason is required" }); return; }
  if (!solution?.trim()) { res.status(400).json({ error: "Solution is required" }); return; }
  if (!["CREATOR", "BRAND", "BOTH"].includes(forRole)) { res.status(400).json({ error: "forRole must be CREATOR, BRAND, or BOTH" }); return; }
  const maxR = await pool.query(`SELECT COALESCE(MAX("displayOrder"),0) as m FROM "RejectionReason"`);
  const nextOrder = parseInt(maxR.rows[0].m) + 1;
  const r = await pool.query(
    `INSERT INTO "RejectionReason" (id, reason, solution, "forRole", "displayOrder", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, $2, $3, $4, NOW()) RETURNING *`,
    [reason.trim(), solution.trim(), forRole, nextOrder],
  );
  res.json(r.rows[0]);
});

router.patch("/admin/rejection-reasons/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { reason, solution, forRole } = req.body as { reason?: string; solution?: string; forRole?: string };
  if (!reason?.trim()) { res.status(400).json({ error: "Reason is required" }); return; }
  if (!solution?.trim()) { res.status(400).json({ error: "Solution is required" }); return; }
  if (forRole && !["CREATOR", "BRAND", "BOTH"].includes(forRole)) { res.status(400).json({ error: "forRole must be CREATOR, BRAND, or BOTH" }); return; }
  const sets = [`reason=$1`, `solution=$2`, `"updatedAt"=NOW()`];
  const vals: unknown[] = [reason.trim(), solution.trim()];
  if (forRole) { vals.push(forRole); sets.push(`"forRole"=$${vals.length}`); }
  vals.push(id);
  const r = await pool.query(
    `UPDATE "RejectionReason" SET ${sets.join(", ")} WHERE id=$${vals.length}`,
    vals,
  );
  if (r.rowCount === 0) { res.status(404).json({ error: "Rejection reason not found" }); return; }
  res.json({ ok: true });
});

router.delete("/admin/rejection-reasons/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const r = await pool.query(`UPDATE "RejectionReason" SET "isActive"=false, "updatedAt"=NOW() WHERE id=$1`, [id]);
  if (r.rowCount === 0) { res.status(404).json({ error: "Rejection reason not found" }); return; }
  res.json({ ok: true });
});

// ── CREATOR PROFILE reasons (own PlatformConfig store) ──────────────────────
// Used when rejecting a creator's profile. Gated by creator-onboarding.
// Independent of the deal reasons above — see lib/creatorRejectionReasons.ts.
router.get("/admin/creator-rejection-reasons", async (_req: Request, res: Response): Promise<void> => {
  res.json(await listCreatorRejectionReasons());
});

router.post("/admin/creator-rejection-reasons", async (req: Request, res: Response): Promise<void> => {
  const { reason, solution } = req.body as { reason?: string; solution?: string };
  if (!reason?.trim()) { res.status(400).json({ error: "Reason is required" }); return; }
  if (!solution?.trim()) { res.status(400).json({ error: "Solution is required" }); return; }
  res.json(await addCreatorRejectionReason(reason.trim(), solution.trim()));
});

router.patch("/admin/creator-rejection-reasons/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const { reason, solution } = req.body as { reason?: string; solution?: string };
  if (!reason?.trim()) { res.status(400).json({ error: "Reason is required" }); return; }
  if (!solution?.trim()) { res.status(400).json({ error: "Solution is required" }); return; }
  const found = await updateCreatorRejectionReason(id!, reason.trim(), solution.trim());
  if (!found) { res.status(404).json({ error: "Rejection reason not found" }); return; }
  res.json({ ok: true });
});

router.delete("/admin/creator-rejection-reasons/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  const found = await deleteCreatorRejectionReason(id!);
  if (!found) { res.status(404).json({ error: "Rejection reason not found" }); return; }
  res.json({ ok: true });
});

export default router;
