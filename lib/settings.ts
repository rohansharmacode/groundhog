/** Key and value settings in Postgres. Used when the setup route runs on a host where env vars are fixed at build time. */
import { query } from "./db";

export async function getSetting(key: string): Promise<string | null> {
  const r = await query<{ value: string }>("SELECT value FROM settings WHERE key = $1", [key]);
  return r.rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [key, value]);
}

let hydratedAt = 0;

/**
 * Copy CREEM_WEBHOOK_SECRET, CREEM_API_KEY, GROUNDHOG_DEMO_KEY and CREEM_PRODUCT_* from the settings table to process.env, only where the env var is unset.
 * Cached for 60 s per server instance. A failure leaves env as it is.
 */
export async function hydrateEnvFromSettings(): Promise<void> {
  if (Date.now() - hydratedAt < 60_000) return;
  try {
    const r = await query<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key IN ('CREEM_WEBHOOK_SECRET', 'CREEM_API_KEY', 'GROUNDHOG_DEMO_KEY') OR key LIKE 'CREEM_PRODUCT_%'");
    for (const row of r.rows) if (!process.env[row.key]) process.env[row.key] = row.value;
    hydratedAt = Date.now();
  } catch {
    /* settings table may not exist yet */
  }
}
