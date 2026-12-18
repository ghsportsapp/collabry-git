import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { tryDeleteByStoredPath } from "../lib/storage";

/**
 * Brand-logo ticker — admin CRUD + reorder, and the public read.
 *
 * Logos are small images uploaded through the shared /uploads/image pipeline
 * (Linode public bucket); this table only holds the stored URL + ordering.
 * Deleting/replacing a logo purges the old object from storage so nothing
 * accumulates.
 *
 * Admin routes live under /admin/brand-logos — gated by adminGuard (section
 * "logo-ticker"). The public read (/brand-logos) is not under /admin so the
 * guard passes it through.
 */
const router: IRouter = Router();

/** Ensure the table exists (boot-time, idempotent — mirrors migration 024). */
export async function ensureBrandLogoTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "BrandLogo" (
      id          text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "imageUrl"  text        NOT NULL,
      position    integer     NOT NULL DEFAULT 0,
      "altText"   text,
      "isActive"  boolean     NOT NULL DEFAULT true,
      "createdAt" timestamptz NOT NULL DEFAULT NOW(),
      "updatedAt" timestamptz NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "idx_brandlogo_position" ON "BrandLogo" ("position")`);
}

const LOGO_COLS = `id, "imageUrl", position, "altText", "isActive", "createdAt", "updatedAt"`;

function serializeLogo(r: any) {
  return {
    id: r.id,
    imageUrl: r.imageUrl,
    position: r.position,
    altText: r.altText ?? null,
    isActive: !!r.isActive,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

// ── ADMIN: list every logo (active + inactive), admin order ──
router.get("/admin/brand-logos", async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT ${LOGO_COLS} FROM "BrandLogo" ORDER BY position ASC, "createdAt" ASC`,
    );
    res.json({ logos: r.rows.map(serializeLogo) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "Failed to load logos" });
  }
});

// ── ADMIN: create a logo (appended to the end) ──
router.post("/admin/brand-logos", async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as { imageUrl?: string; altText?: string | null; isActive?: boolean };
    const imageUrl = String(body.imageUrl ?? "").trim();
    if (!imageUrl) { res.status(400).json({ error: "imageUrl is required" }); return; }
    const altText = body.altText != null ? String(body.altText).slice(0, 200) : null;
    const isActive = body.isActive !== false;
    const posRow = await pool.query(`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM "BrandLogo"`);
    const nextPos = posRow.rows[0]?.next ?? 0;
    const ins = await pool.query(
      `INSERT INTO "BrandLogo" (id, "imageUrl", position, "altText", "isActive", "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, NOW(), NOW())
       RETURNING ${LOGO_COLS}`,
      [imageUrl, nextPos, altText, isActive],
    );
    res.json({ logo: serializeLogo(ins.rows[0]) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "Failed to create logo" });
  }
});

// ── ADMIN: update a logo (purges replaced image) ──
router.put("/admin/brand-logos/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  try {
    const existing = await pool.query(`SELECT "imageUrl" FROM "BrandLogo" WHERE id=$1`, [id]);
    if (existing.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const old = existing.rows[0] as { imageUrl: string | null };

    const body = (req.body ?? {}) as { imageUrl?: string; altText?: string | null; isActive?: boolean };
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.imageUrl !== undefined) {
      const next = String(body.imageUrl).trim();
      if (!next) { res.status(400).json({ error: "imageUrl cannot be empty" }); return; }
      if (old.imageUrl && old.imageUrl !== next) await tryDeleteByStoredPath(old.imageUrl);
      vals.push(next); sets.push(`"imageUrl"=$${vals.length}`);
    }
    if (body.altText !== undefined) {
      vals.push(body.altText != null ? String(body.altText).slice(0, 200) : null); sets.push(`"altText"=$${vals.length}`);
    }
    if (body.isActive !== undefined) {
      vals.push(!!body.isActive); sets.push(`"isActive"=$${vals.length}`);
    }
    if (sets.length === 0) { res.status(400).json({ error: "Nothing to update" }); return; }

    vals.push(id);
    const upd = await pool.query(
      `UPDATE "BrandLogo" SET ${sets.join(", ")}, "updatedAt"=NOW() WHERE id=$${vals.length}
       RETURNING ${LOGO_COLS}`,
      vals,
    );
    res.json({ logo: serializeLogo(upd.rows[0]) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "Failed to update logo" });
  }
});

// ── ADMIN: delete a logo (purges its image) ──
router.delete("/admin/brand-logos/:id", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params as Record<string, string>;
  try {
    const r = await pool.query(`SELECT "imageUrl" FROM "BrandLogo" WHERE id=$1`, [id]);
    if (r.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const row = r.rows[0] as { imageUrl: string | null };
    await pool.query(`DELETE FROM "BrandLogo" WHERE id=$1`, [id]);
    if (row.imageUrl) await tryDeleteByStoredPath(row.imageUrl);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "Failed to delete logo" });
  }
});

// ── ADMIN: reorder (rewrite positions in ONE transaction, dup-id guard) ──
router.post("/admin/brand-logos/reorder", async (req: Request, res: Response): Promise<void> => {
  const ids = (req.body?.ids ?? []) as unknown;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => typeof x === "string")) {
    res.status(400).json({ error: "ids must be a non-empty array of logo ids" });
    return;
  }
  const idList = ids as string[];
  // Duplicate-id guard: a duplicate would assign two rows the same slot.
  if (new Set(idList).size !== idList.length) {
    res.status(400).json({ error: "Duplicate ids in reorder request" });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Must cover exactly the current set of rows, so positions stay a clean 0..n-1.
    const all = await client.query(`SELECT id FROM "BrandLogo" FOR UPDATE`);
    const existing = new Set(all.rows.map((r: any) => r.id as string));
    if (existing.size !== idList.length || !idList.every((id) => existing.has(id))) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "ids must list every logo exactly once" });
      return;
    }
    for (let i = 0; i < idList.length; i++) {
      await client.query(`UPDATE "BrandLogo" SET position=$1, "updatedAt"=NOW() WHERE id=$2`, [i, idList[i]]);
    }
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (e: any) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: e?.message ?? "Failed to reorder" });
  } finally {
    client.release();
  }
});

// ── PUBLIC: active logos in admin order (shared by all 3 landing pages) ──
router.get("/brand-logos", async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT ${LOGO_COLS} FROM "BrandLogo" WHERE "isActive"=true ORDER BY position ASC, "createdAt" ASC`,
    );
    res.json({ logos: r.rows.map(serializeLogo) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "Failed to load logos" });
  }
});

export default router;
