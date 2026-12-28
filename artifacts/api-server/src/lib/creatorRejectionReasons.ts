import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";

/**
 * Reasons an admin picks from when rejecting a CREATOR'S PROFILE.
 *
 * Stored as a JSON list under one PlatformConfig key, deliberately separate from
 * the "RejectionReason" table, which holds the reasons used to decline a DEAL.
 *
 * The first access copies the table's active rows across (same ids), because both
 * admin sections used to share that table. The copy depends on the key being
 * MISSING, never on the list being empty: an admin who deletes every reason must
 * not see the old ones come back.
 */
const CONFIG_KEY = "creator_profile_rejection_reasons";

export interface CreatorRejectionReason {
  id: string;
  reason: string;
  solution: string;
  order: number;
}

// Used only when there is nothing to copy (fresh environment).
const DEFAULT_REASONS: Array<Pick<CreatorRejectionReason, "reason" | "solution">> = [
  {
    reason: "Instagram profile could not be verified",
    solution: "Check that your Instagram handle is correct and your account is public, then reapply.",
  },
  {
    reason: "Profile information is incomplete",
    solution: "Complete all the required sections of your profile, then reapply.",
  },
  {
    reason: "Follower count does not match your Instagram account",
    solution: "Update your follower count to match your Instagram account, then reapply.",
  },
  {
    reason: "Profile photos are unclear or unsuitable",
    solution: "Upload clear, recent photos of yourself, then reapply.",
  },
];

type Queryable = Pick<PoolClient, "query">;

/** The stored list, or null when the key does not exist yet. */
async function readStore(db: Queryable): Promise<CreatorRejectionReason[] | null> {
  const r = await db.query(`SELECT value FROM "PlatformConfig" WHERE key=$1`, [CONFIG_KEY]);
  if (r.rows.length === 0) return null;
  // Malformed data throws rather than being treated as missing, so a bad value
  // is never silently replaced by the original copy.
  const list: unknown = JSON.parse(r.rows[0].value as string);
  if (!Array.isArray(list)) throw new Error(`PlatformConfig ${CONFIG_KEY} is not a list`);
  return (list as CreatorRejectionReason[]).sort((a, b) => a.order - b.order);
}

async function writeStore(db: Queryable, list: CreatorRejectionReason[]): Promise<void> {
  await db.query(
    `INSERT INTO "PlatformConfig" (id,key,value,description,"updatedAt")
     VALUES (gen_random_uuid(),$1,$2,$3,NOW())
     ON CONFLICT (key) DO UPDATE SET value=$2,"updatedAt"=NOW()`,
    [CONFIG_KEY, JSON.stringify(list), "Reasons and solutions used when rejecting a creator profile"]
  );
}

async function buildInitialList(db: Queryable): Promise<CreatorRejectionReason[]> {
  // Checked first: querying a missing table would abort the transaction.
  const table = await db.query(`SELECT to_regclass('"RejectionReason"') IS NOT NULL AS present`);
  if (table.rows[0].present) {
    const r = await db.query(
      `SELECT id, reason, solution FROM "RejectionReason"
       WHERE "isActive"=true ORDER BY "forRole", "displayOrder", "createdAt"`
    );
    if (r.rows.length > 0) {
      return r.rows.map((row, i) => ({
        id: String(row.id), reason: row.reason, solution: row.solution ?? "", order: i + 1,
      }));
    }
  }
  return DEFAULT_REASONS.map((d, i) => ({ id: randomUUID(), ...d, order: i + 1 }));
}

/**
 * Run `fn` on the current list while holding the store's lock, creating the store
 * first if needed. Return a new list from `fn` to save it, or null to leave it.
 */
async function withLockedStore(
  fn: (list: CreatorRejectionReason[]) => CreatorRejectionReason[] | null
): Promise<CreatorRejectionReason[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Transaction-scoped: released on COMMIT/ROLLBACK. Serializes the first copy
    // and every edit, so two admins saving together can't overwrite each other.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [CONFIG_KEY]);
    let list = await readStore(client);
    if (list === null) {
      list = await buildInitialList(client);
      await writeStore(client, list);
    }
    const next = fn(list);
    if (next) await writeStore(client, next);
    await client.query("COMMIT");
    return next ?? list;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listCreatorRejectionReasons(): Promise<CreatorRejectionReason[]> {
  return (await readStore(pool)) ?? (await withLockedStore(() => null));
}

export async function findCreatorRejectionReason(id: string): Promise<CreatorRejectionReason | null> {
  return (await listCreatorRejectionReasons()).find((r) => r.id === id) ?? null;
}

export async function addCreatorRejectionReason(reason: string, solution: string): Promise<CreatorRejectionReason> {
  const id = randomUUID();
  const saved = await withLockedStore((list) => [
    ...list,
    { id, reason, solution, order: Math.max(0, ...list.map((r) => r.order)) + 1 },
  ]);
  return saved.find((r) => r.id === id)!;
}

/** False when no reason has this id. */
export async function updateCreatorRejectionReason(id: string, reason: string, solution: string): Promise<boolean> {
  let found = false;
  await withLockedStore((list) => {
    found = list.some((r) => r.id === id);
    return found ? list.map((r) => (r.id === id ? { ...r, reason, solution } : r)) : null;
  });
  return found;
}

/** False when no reason has this id. */
export async function deleteCreatorRejectionReason(id: string): Promise<boolean> {
  let found = false;
  await withLockedStore((list) => {
    found = list.some((r) => r.id === id);
    return found ? list.filter((r) => r.id !== id) : null;
  });
  return found;
}
