import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// Parse the URL ourselves so we can fully control SSL config.
// Managed Postgres providers (Aiven/Akamai, Neon, Render, Supabase, etc.)
// serve TLS with their own internal CA. When `sslmode=require` is in the URL,
// pg's auto-merging causes it to verify the chain anyway — so we strip
// sslmode and pass ssl explicitly.
//
// To swap in strict CA verification later: download the provider's CA bundle
// and replace `{ rejectUnauthorized: false }` with `{ ca: readFileSync(...) }`.
function buildPoolConfig(url: string): pg.PoolConfig {
  const u = new URL(url);
  const sslMode = u.searchParams.get("sslmode");
  const wantsSsl =
    sslMode !== null && sslMode !== "disable" && sslMode !== "allow";
  u.searchParams.delete("sslmode");
  u.searchParams.delete("ssl");
  return {
    connectionString: u.toString(),
    ...(wantsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    // Resilience against managed-DB restarts (57P03 / dropped sockets):
    // bound how long we wait for a connection, reap idle clients so stale
    // sockets aren't reused mid-restart, and keep TCP alive to detect drops.
    max: Number(process.env.PG_POOL_MAX ?? 10),
    connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS ?? 10_000),
    idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS ?? 30_000),
    keepAlive: true,
  };
}

export const pool = new Pool(buildPoolConfig(process.env.DATABASE_URL));

// CRITICAL: a pg Pool is an EventEmitter. When the managed DB restarts, idle
// clients emit 'error'. With NO listener, Node rethrows it as an
// uncaughtException and the whole process dies (the root cause of the restart
// loop). This listener logs and swallows it — the dead client is removed from
// the pool automatically and the next query opens a fresh connection.
pool.on("error", (err) => {
  // Avoid importing the app logger here (keeps @workspace/db dependency-free);
  // the consumer app's process-level handlers also log. console.error is enough
  // to surface it and, crucially, to satisfy the EventEmitter 'error' listener.
  console.error("[db] idle pg client error (swallowed, pool will recover):", err);
});

export const db = drizzle(pool, { schema });

export * from "./schema";
