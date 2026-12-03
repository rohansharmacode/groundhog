/**
 * pnpm demo:seed. Test mode only (test-api.creem.io). Safe to run again.
 * 1. Runs creem:bootstrap (products, demo customer, credit account, demo account row with a gh_ key).
 * 2. Tops the CREEM credit account up to SEED_CREDITS (default 3), with an idempotency key per step.
 * 3. Syncs accounts.balance_cached.
 * Needs DATABASE_URL. Secrets stay in ~/.creem/bootstrap.json (chmod 600). Never printed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CreemClient, parseCredits } from "../lib/creem";
import { getPool } from "../lib/db";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  execFileSync("pnpm", ["creem:bootstrap"], { stdio: "ignore" });
  const state = JSON.parse(readFileSync(join(homedir(), ".creem", "bootstrap.json"), "utf8")) as Record<string, string>;
  const acct = state.creem_credit_account_id;
  const id = process.env.DEMO_ACCOUNT_ID ?? "acc_demo";
  const target = Number.parseInt(process.env.SEED_CREDITS ?? "3", 10);
  const creem = new CreemClient();
  const bal = parseCredits(await creem.balance(acct));
  if (bal < target) await creem.credit(acct, String(target - bal), "demo seed", `seed:${acct}:${bal}->${target}`);
  const now = parseCredits(await creem.balance(acct));
  const pool = getPool();
  await pool.query("UPDATE accounts SET balance_cached = $2 WHERE id = $1", [id, now]);
  await pool.end();
  console.log(`seed-demo: account ${id} balance ${now}`);
}

main().catch((e: Error) => {
  console.error(`seed-demo: failed: ${e.message}`);
  process.exit(1);
});
