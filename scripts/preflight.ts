/**
 * pnpm demo:preflight. Prints PASS or FAIL per check. Exit code 1 if any check fails.
 * Uses test-api.creem.io only (lib/creem.ts refuses a key that is not creem_test_).
 * Never prints a secret value. Needs DATABASE_URL and the keys in the environment.
 * Note: the Keenable check makes one live search call. It costs about 0.004 USD.
 */
import { CreemClient, parseCredits } from "../lib/creem";
import { getPool } from "../lib/db";
import { keenableFromEnv } from "../lib/keenable";
import { loadQuestionSet } from "../lib/questions";
import { hydrateEnvFromSettings } from "../lib/settings";

const SET_ID = process.env.PREFLIGHT_SET_ID ?? "2026-09-01-mixed";
const REQUIRED = ["KEENABLE_API_KEY", "ANTHROPIC_API_KEY", "DATABASE_URL", "APP_URL", "GROUNDHOG_DEMO_KEY"];
// These can also come from the settings table or ~/.creem, so they are checked after the DB step.
const FROM_SETTINGS = ["CREEM_API_KEY", "CREEM_WEBHOOK_SECRET"];

let failed = 0;
function report(ok: boolean, name: string, detail = ""): void {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}
function msg(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 120);
}

async function main(): Promise<void> {
  for (const k of REQUIRED) report(Boolean(process.env[k]), `env ${k}`, process.env[k] ? "set" : "missing");

  let creditAccount: string | null = null;
  try {
    const pool = getPool();
    await pool.query("SELECT 1");
    report(true, "database reachable");
    await hydrateEnvFromSettings();
    const r = await pool.query("SELECT creem_credit_account_id FROM accounts WHERE creem_credit_account_id IS NOT NULL LIMIT 1");
    creditAccount = r.rows[0]?.creem_credit_account_id ?? null;
    await pool.end();
  } catch (e) {
    report(false, "database reachable", msg(e));
  }
  for (const k of FROM_SETTINGS) report(Boolean(process.env[k]), `env ${k}`, process.env[k] ? "set" : "missing (env or settings table)");

  try {
    const qs = await loadQuestionSet(SET_ID);
    report(qs.length === 20, `question set ${SET_ID} loads`, `${qs.length} questions, expected 20`);
  } catch (e) {
    report(false, `question set ${SET_ID} loads`, msg(e));
  }

  try {
    if (!creditAccount) throw new Error("no credit account in the accounts table (run pnpm demo:seed)");
    const bal = parseCredits(await new CreemClient().balance(creditAccount));
    report(true, "CREEM test balance readable", `balance ${bal}`);
  } catch (e) {
    report(false, "CREEM test balance readable", msg(e));
  }

  try {
    const out = await keenableFromEnv().searchLive({ query: "Federal Reserve interest rate decision", maxResults: 3 });
    report(out.results.length > 0, "Keenable search returns", `${out.results.length} results`);
  } catch (e) {
    report(false, "Keenable search returns", msg(e));
  }

  console.log(failed === 0 ? "preflight: all checks passed" : `preflight: ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
