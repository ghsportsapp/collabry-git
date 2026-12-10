import { pool } from "@workspace/db";
import { safeTick, withDbRetry } from "../jobRunner";

async function notify(userId: string, userType: string, title: string, body: string, type = "INFO") {
  await pool.query(
    `INSERT INTO "Notification" (id,"userId","userType",type,title,body,"isRead","createdAt","expiresAt")
     VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,false,NOW(),NOW()+INTERVAL '90 days')`,
    [userId, userType, type, title, body]
  ).catch(() => {});
}

async function getConfirmHours(): Promise<number> {
  const r = await pool.query(`SELECT value FROM "PlatformConfig" WHERE key='campaign_confirmation_hours'`);
  const n = parseInt(r.rows[0]?.value ?? "72", 10);
  return isNaN(n) || n <= 0 ? 72 : n;
}

// Expire one SELECTED application past its confirmation window AND free the reserved
// slot, re-opening a capacity-full campaign to LIVE when it's still active. The
// campaign row is locked first (FOR UPDATE), then the application is expired only if
// it is still SELECTED — so a racing confirm/decline never double-frees the slot.
// Returns true when this call actually expired the row.
async function expirePaidSelection(appId: string, campaignId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const camp = await client.query(
      `SELECT "slotCount","slotsFilled",status,"expiresAt" FROM "Campaign" WHERE id=$1 FOR UPDATE`,
      [campaignId]
    );
    if (!camp.rows[0]) { await client.query("ROLLBACK"); return false; }
    const upd = await client.query(
      `UPDATE "CampaignApplication" SET status='EXPIRED',"expiredAt"=NOW()
       WHERE id=$1 AND status='SELECTED' AND "confirmationDeadline" < NOW() RETURNING id`,
      [appId]
    );
    if (upd.rowCount === 0) { await client.query("ROLLBACK"); return false; }
    const c = camp.rows[0];
    const newFilled = Math.max(0, Number(c.slotsFilled) - 1);
    const stillActive = c.expiresAt && new Date(c.expiresAt) > new Date();
    const newStatus = (c.status === "HIDDEN" && stillActive) ? "LIVE" : c.status;
    await client.query(`UPDATE "Campaign" SET "slotsFilled"=$1,status=$2 WHERE id=$3`, [newFilled, newStatus, campaignId]);
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("expirePaidSelection error:", e);
    return false;
  } finally {
    client.release();
  }
}

async function expireBarterSelection(appId: string, barterId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const camp = await client.query(
      `SELECT "slotCount","slotsFilled",status,"expiresAt" FROM "BarterCampaign" WHERE id=$1 FOR UPDATE`,
      [barterId]
    );
    if (!camp.rows[0]) { await client.query("ROLLBACK"); return false; }
    const upd = await client.query(
      `UPDATE "BarterApplication" SET status='EXPIRED',"expiredAt"=NOW()
       WHERE id=$1 AND status='SELECTED' AND "confirmationDeadline" < NOW() RETURNING id`,
      [appId]
    );
    if (upd.rowCount === 0) { await client.query("ROLLBACK"); return false; }
    const c = camp.rows[0];
    const newFilled = Math.max(0, Number(c.slotsFilled) - 1);
    const stillActive = c.expiresAt && new Date(c.expiresAt) > new Date();
    const newStatus = (c.status === "HIDDEN" && stillActive) ? "LIVE" : c.status;
    await client.query(`UPDATE "BarterCampaign" SET "slotsFilled"=$1,status=$2 WHERE id=$3`, [newFilled, newStatus, barterId]);
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("expireBarterSelection error:", e);
    return false;
  } finally {
    client.release();
  }
}

export async function runSelectionExpiry(): Promise<void> {
  try {
    const hours = await getConfirmHours();

    // Paid campaign selections past the confirmation window
    const paid = await withDbRetry(() => pool.query(
      `SELECT ca.id, ca."campaignId", ca."creatorId", c."brandId", c.name as "campName",
              cr."instagramHandle", cr."fullName"
       FROM "CampaignApplication" ca
       JOIN "Campaign" c ON c.id=ca."campaignId"
       JOIN "Creator" cr ON cr.id=ca."creatorId"
       WHERE ca.status='SELECTED' AND ca."confirmationDeadline" < NOW()`
    ));
    for (const row of paid.rows) {
      const freed = await expirePaidSelection(row.id as string, row.campaignId as string);
      if (!freed) continue;
      const handle = row.instagramHandle ?? row.fullName ?? "Creator";
      await notify(row.brandId as string, "BRAND", "Creator did not respond in time",
        `@${handle} did not confirm within ${hours} hours for "${row.campName}". The slot is open again — you can select another creator.`);
      await notify(row.creatorId as string, "CREATOR", "Selection expired",
        `Your ${hours}-hour window to confirm "${row.campName}" passed. The selection has expired.`);
    }

    // Barter selections past the confirmation window
    const barter = await withDbRetry(() => pool.query(
      `SELECT ba.id, ba."barterId", ba."creatorId", bc."brandId", bc.name as "campName",
              cr."instagramHandle", cr."fullName"
       FROM "BarterApplication" ba
       JOIN "BarterCampaign" bc ON bc.id=ba."barterId"
       JOIN "Creator" cr ON cr.id=ba."creatorId"
       WHERE ba.status='SELECTED' AND ba."confirmationDeadline" < NOW()`
    ));
    for (const row of barter.rows) {
      const freed = await expireBarterSelection(row.id as string, row.barterId as string);
      if (!freed) continue;
      const handle = row.instagramHandle ?? row.fullName ?? "Creator";
      await notify(row.brandId as string, "BRAND", "Creator did not respond in time",
        `@${handle} did not confirm within ${hours} hours for "${row.campName}". The slot is open again — you can select another creator.`);
      await notify(row.creatorId as string, "CREATOR", "Selection expired",
        `Your ${hours}-hour window to confirm "${row.campName}" passed.`);
    }
  } catch (e) {
    console.error("Selection expiry job error:", e);
  }
}

export function startSelectionExpiryJob(): void {
  // Every 15 minutes
  setInterval(() => safeTick("selectionExpiry", runSelectionExpiry), 15 * 60 * 1000);
  runSelectionExpiry().catch(console.error);
}
