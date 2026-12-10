import { logger } from "./logger";

/**
 * Wrap a background-job tick so a rejected run is logged and SWALLOWED — never
 * allowed to become an unhandled rejection that crashes the process. Use this
 * for every `setInterval(asyncFn, …)` (matching the shippingCron pattern):
 *
 *   setInterval(() => safeTick("dealExpiry", runDealExpiry), 60_000);
 */
export function safeTick(name: string, fn: () => Promise<void>): void {
  Promise.resolve()
    .then(fn)
    .catch((err) => logger.error({ err, job: name }, `Job tick failed: ${name}`));
}

/** Transient DB conditions that are safe to retry (DB restart / dropped socket). */
function isTransientDbError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null | undefined;
  if (!e) return false;
  // Postgres: admin shutdown in progress.
  if (e.code === "57P03") return true;
  // Socket-level drops surfaced by node / node-postgres.
  if (e.code === "ECONNREFUSED" || e.code === "ETIMEDOUT" || e.code === "ECONNRESET") return true;
  const msg = (e.message ?? "").toLowerCase();
  if (msg.includes("connection terminated")) return true;
  if (msg.includes("econnrefused") || msg.includes("etimedout")) return true;
  return false;
}

/**
 * Run a DB operation with a short exponential backoff, retrying ONLY on
 * transient connection errors (DB restart / dropped socket). Constraint
 * violations, syntax errors, and every other error propagate immediately —
 * retrying those would be wrong.
 */
export async function withDbRetry<T>(
  fn: () => Promise<T>,
  opts: { retries?: number; baseDelayMs?: number } = {},
): Promise<T> {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 500;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !isTransientDbError(err)) throw err;
      const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100);
      logger.warn({ err, attempt: attempt + 1, delay }, "Transient DB error — retrying");
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}
